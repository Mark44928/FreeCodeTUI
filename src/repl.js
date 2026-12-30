// Line-based REPL mode (`freecode-tui --repl`).
// Shares config, keys, model catalogs, streaming, workspace/coding tools and
// session storage with the full-screen TUI. Approvals reuse the same stdin line.
import readline from "node:readline";
import process from "node:process";
import path from "node:path";
import os from "node:os";
import * as core from "./core.js";
import * as chatApi from "./chat.js";
import * as store from "./store.js";
import * as catalog from "./catalog.js";
import * as githubMcp from "./github-mcp.js";
import * as wolframMcp from "./wolfram-mcp.js";
import * as customMcp from "./custom-mcp.js";
import { setApprovalHook } from "./approval.js";
import { isSafeCommand } from "./safe-command.js";
import { workspaceRoot, setWorkspaceRoot, workspaceContext, gitSummary } from "./workspace.js";
import { listFileChanges, rewindLastChange, clearFileHistory } from "./code-tools.js";

const REPL_HELP = `Commands:
  /help                  show this help
  /models [filter]       list available models
  /model <gate/id|n>     switch model (or a unique bare id)
  /effort <level|auto>   set reasoning effort
  /key [gateway [key]]   show key status or save a key ("-" clears)
  /new                   start a new session
  /chats                 list saved sessions
  /switch <n|id>         switch to a saved session
  /clear                 clear messages in the current session
  /tools                 list available tools
  /refresh               refresh model catalogs
  /pwd, /cd <path>       show or change the workspace root
  /status                git branch and working-tree summary
  /plan on|off           read-only plan mode
  /autoedit on|off       auto-approve file edits
  /yolo on|off           auto-approve all tool calls
  /changes, /rewind      list or undo agent file changes
  /exit, /quit           leave the REPL

Keys: Enter sends · Ctrl+C stops a reply (or exits) · Ctrl+D exits.
Tool calls that need approval ask on the next line (y/n).
`;

export function parseReplInput(line) {
  const raw = String(line ?? "").trim();
  if (!raw) return { type: "empty" };
  if (raw.startsWith("/")) {
    const m = raw.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!m) return { type: "empty" };
    return { type: "command", name: m[1].toLowerCase(), args: (m[2] || "").trim() };
  }
  return { type: "prompt", text: raw };
}

export function matchesToolPattern(name, patterns) {
  for (const p of patterns) {
    const pat = String(p || "").trim();
    if (!pat) continue;
    if (pat === name || pat === "*") return true;
    if (pat.startsWith("*") && pat.endsWith("*")) {
      if (name.includes(pat.slice(1, -1))) return true;
    } else if (pat.startsWith("*")) {
      if (name.endsWith(pat.slice(1))) return true;
    } else if (pat.endsWith("*")) {
      if (name.startsWith(pat.slice(0, -1))) return true;
    }
  }
  return false;
}

function parseToggle(arg, current) {
  const a = String(arg || "").trim().toLowerCase();
  if (!a) return !current;
  if (a === "on" || a === "true" || a === "1" || a === "yes") return true;
  if (a === "off" || a === "false" || a === "0" || a === "no") return false;
  return null;
}

function fmtCtx(ctx) {
  if (!ctx) return "";
  if (ctx >= 1000000) return (ctx / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  return Math.round(ctx / 1024) + "k";
}

function argsSummary(args) {
  try {
    const s = JSON.stringify(args || {});
    return s.length > 2 ? " " + s.slice(0, 100) : "";
  } catch {
    return "";
  }
}

function expandHome(p) {
  const s = String(p || "").trim();
  if (s === "~") return os.homedir();
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return s;
}

export class ReplSession {
  constructor(opts = {}) {
    this.cfg = opts.cfg || store.loadConfig();
    this.keys = opts.keys || store.effectiveKeys(this.cfg);
    this.loader = opts.loader || catalog.loadModels;
    this.streamChat = opts.streamChat || chatApi.streamChat;
    this.write = opts.write || ((s) => process.stdout.write(String(s)));
    this.writeErr = opts.writeErr || ((s) => process.stderr.write(String(s)));
    this.confirmFn = opts.confirm || null;
    this.models = Array.isArray(opts.models) ? opts.models.slice() : [];
    this.perGate = opts.perGate || {};
    this.gateway = opts.gateway || this.cfg.settings.gateway || "";
    this.model = opts.model || this.cfg.settings.model || "";
    this.effort = opts.effort !== undefined ? opts.effort : this.cfg.settings.effort || "";
    this.chats = Array.isArray(opts.chats) ? opts.chats : [];
    this.activeId = opts.activeId || "";
    this.chat = null;
    this.streaming = false;
    this.abort = null;
    this.exited = false;
    this.pendingAsk = null;
    this._askOpen = false;
    this._lastModels = [];
    this._lastChats = [];
    this.configureMcp();
    const ghToken = this.cfg.github?.token || store.envGithubToken();
    if (ghToken) githubMcp.ghSetToken(ghToken);
    githubMcp.ghSetReadonly(this.cfg.github?.readonly !== false);
  }

  configureMcp() {
    try {
      customMcp.configurePaths(
        path.join(store.configDir(), "mcp.json"),
        path.join(workspaceRoot(), ".freecode", "mcp.json")
      );
    } catch {
      /* custom MCP paths are optional */
    }
  }

  print(s = "") {
    this.write(String(s) + "\n");
  }

  ask(question) {
    if (typeof this.confirmFn === "function") return Promise.resolve(this.confirmFn(question));
    if (!this._askOpen) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.pendingAsk = resolve;
      this.write(question);
    });
  }

  provideAnswer(line) {
    if (!this.pendingAsk) return false;
    const resolve = this.pendingAsk;
    this.pendingAsk = null;
    const a = String(line || "").trim().toLowerCase();
    resolve(a === "y" || a === "yes");
    return true;
  }

  cancelAsk() {
    if (!this.pendingAsk) return false;
    const resolve = this.pendingAsk;
    this.pendingAsk = null;
    resolve(false);
    return true;
  }

  visibleModels() {
    return catalog.visibleModels(this.models, { showPaid: this.cfg.settings.showPaid === true });
  }

  currentModelMeta() {
    return this.models.find((m) => m.id === this.model && m.gate === this.gateway) || null;
  }

  saveChats() {
    try {
      store.saveChats(this.chats, this.activeId);
    } catch {
      /* disk errors never break the REPL */
    }
  }

  saveSettings() {
    this.cfg.settings.gateway = this.gateway;
    this.cfg.settings.model = this.model;
    this.cfg.settings.effort = this.effort;
    try {
      store.saveConfig(this.cfg);
    } catch {
      /* keep in-memory settings */
    }
  }

  pickDefaultModel() {
    const visible = this.visibleModels();
    if (visible.some((m) => m.gate === this.gateway && m.id === this.model)) return;
    const usable = visible.filter((m) => {
      const gw = core.GATEWAYS[m.gate];
      return gw && !core.needsKey(gw, this.keys[gw.id]);
    });
    const best = catalog.pickBest(usable.length ? usable : visible, this.gateway);
    if (best) {
      this.gateway = best.gate;
      this.model = best.id;
    }
  }

  async refreshModels({ force = false, announce = true } = {}) {
    try {
      const perGate = await this.loader({
        keys: this.keys,
        custom: { base: this.cfg.custom.base, models: this.cfg.custom.models },
        force,
      });
      this.perGate = perGate || {};
      this.models = catalog.flattenModels(this.perGate);
      this.pickDefaultModel();
      return true;
    } catch (err) {
      if (announce) this.print(`Could not load models: ${(err && err.message) || err}`);
      return false;
    }
  }

  async init() {
    if (!this.models.length) await this.refreshModels({ announce: false });
    else this.pickDefaultModel();
    if (!this.chats.length) {
      const loaded = store.loadChats();
      this.chats = loaded.chats;
      if (!this.activeId) this.activeId = loaded.activeId;
    }
    // Reuse a leftover empty session so repeated `--repl` launches don't pile
    // up blank sessions; send() saves once there is real content.
    let chat = this.chats.find((c) => !c.secret && !(c.messages || []).length);
    if (!chat) {
      chat = store.newChat(false, this.model);
      this.chats.unshift(chat);
    }
    this.activeId = chat.id;
    this.chat = chat;
    this.saveChats();
  }

  ensureChat() {
    let chat = this.chats.find((c) => c.id === this.activeId);
    if (!chat) {
      chat = store.newChat(false, this.model);
      this.chats.unshift(chat);
      this.activeId = chat.id;
    }
    this.chat = chat;
    return chat;
  }

  systemPrompt(chat) {
    const modeLayers = [];
    if (this.cfg.settings.plan) {
      modeLayers.push(
        "PLAN MODE is ON: inspect the workspace with read/search/list/git tools and propose a concrete implementation plan. Do not edit files or run shell commands; write/edit/run_command tools are unavailable until plan mode is turned off."
      );
    }
    if (this.cfg.settings.autoEdits) modeLayers.push("AUTO-EDIT is ON: edit_file and write_file apply without asking; run_command still needs approval.");
    if (this.cfg.settings.yolo) modeLayers.push("YOLO MODE is ON: all tool calls are auto-approved.");
    return core.composeSystem([
      core.ponytailPrompt(this.cfg.settings.ponytail),
      core.personaPrompt(this.cfg.settings.persona),
      this.cfg.settings.customInstructions,
      chat.custom || "",
      chat.summary ? "Compacted conversation summary:\n" + chat.summary : "",
      workspaceContext(),
      ...modeLayers,
    ]);
  }

  activeTools(ghTools = [], wfTools = [], cmTools = []) {
    return [...core.TOOLS, ...ghTools, ...wfTools, ...cmTools].filter(
      (t) => !(this.cfg.settings.plan && core.PLAN_BLOCKED_TOOLS.has(t.function.name))
    );
  }

  async collectTools() {
    let ghTools = [];
    let wfTools = [];
    let cmTools = [];
    try {
      ghTools = await githubMcp.ghTools();
    } catch {
      /* MCP tools are optional */
    }
    try {
      wfTools = await wolframMcp.wfTools();
    } catch {
      /* MCP tools are optional */
    }
    try {
      cmTools = await customMcp.cmTools();
    } catch {
      /* MCP tools are optional */
    }
    return this.activeTools(ghTools, wfTools, cmTools);
  }

  approveTool(request) {
    if (this.cfg.settings.yolo === true) return Promise.resolve(true);
    const isEdit = request.kind === "edit" || request.kind === "write";
    if (isEdit && this.cfg.settings.plan === true) return Promise.resolve(false);
    if (isEdit && this.cfg.settings.autoEdits === true) return Promise.resolve(true);
    if (request.kind === "command" && this.cfg.settings.plan === true) return Promise.resolve(false);
    if (request.kind === "command" && this.cfg.settings.safeCommands !== false && isSafeCommand(request.command)) {
      return Promise.resolve(true);
    }
    const name = request.tool || request.name || "";
    if (this.cfg.settings.denyTools && matchesToolPattern(name, this.cfg.settings.denyTools)) {
      return Promise.resolve(false);
    }
    if (this.cfg.settings.allowTools && this.cfg.settings.allowTools.length && !matchesToolPattern(name, this.cfg.settings.allowTools)) {
      return Promise.resolve(false);
    }
    let detail = "";
    if (request.kind === "command") {
      detail = `\n  $ ${request.command}\n  in ${request.cwd || workspaceRoot()}`;
    } else if (request.kind === "edit" || request.kind === "write") {
      detail = `\n  ${request.kind === "write" ? "Write" : "Edit"} ${request.path || "file"}`;
    }
    return this.ask(`\nAllow ${request.kind || "tool"}?${detail}\nContinue? [y/N] `).then((ok) => ok === true);
  }

  async send(text) {
    const content = String(text || "").trim();
    if (!content) return;
    if (this.streaming) {
      this.print("Still streaming — press Ctrl+C to stop, then try again.");
      return;
    }
    const chat = this.ensureChat();
    const gw = core.GATEWAYS[this.gateway];
    const meta = this.currentModelMeta();
    if (!gw || !this.model || !meta) {
      this.print("No model selected. Run /models, then /model <n|gate/id>.");
      return;
    }
    if (core.needsKey(gw, this.keys[gw.id])) {
      this.print(`${gw.name} needs a key. Set one with /key ${gw.id} <key>.`);
      return;
    }
    if (["New session", "Temporary session", "New chat", "Secret chat"].includes(chat.title)) {
      chat.title = content.slice(0, 48) || "Attachment";
    }
    chat.messages.push({ role: "user", content, ts: Date.now() });
    chat.model = this.model;
    chat.updated = Date.now();
    const assistant = {
      role: "assistant",
      content: "",
      reasoning: "",
      reasoningBlocks: [],
      currentReasoning: "",
      reasoningMs: 0,
      ts: Date.now(),
      modelLabel: `${this.gateway}/${this.model}`,
      toolCalls: [],
    };
    chat.messages.push(assistant);
    this.saveChats();
    this.streaming = true;
    this.abort = new AbortController();
    let streamed = false;
    this.write("\nassistant> ");
    try {
      let tools = [];
      try {
        tools = await this.collectTools();
      } catch {
        tools = this.activeTools();
      }
      const reqMessages = [
        { role: "system", content: this.systemPrompt(chat) },
        ...chatApi.buildMessages(
          chat.messages.filter((m) => m !== assistant && !m.failed),
          []
        ),
      ];
      const thinkT0 = Date.now();
      const out = await this.streamChat({
        gateway: gw,
        model: this.model,
        modelMeta: meta,
        apiKey: this.keys[gw.id] || "",
        messages: reqMessages,
        tools,
        effort: this.effort || undefined,
        maxTokens: this.cfg.settings.maxTokens,
        generation: this.cfg.settings.generation,
        signal: this.abort.signal,
        onReasoning: (chunk) => {
          assistant.currentReasoning += chunk;
          if (!assistant.reasoningMs) assistant.reasoningMs = Date.now() - thinkT0;
        },
        onRoundEnd: (block) => {
          if (block && block.trim()) assistant.reasoningBlocks.push({ text: block, ms: Date.now() - thinkT0 });
          assistant.currentReasoning = "";
          assistant.reasoningMs = 0;
        },
        onToken: (tok) => {
          assistant.content += tok;
          this.write(tok);
          streamed = true;
        },
        onTool: (name, args) => {
          this.write(`\n  · ${name}${argsSummary(args)}\n`);
        },
      });
      if (out) {
        assistant.content = out.text || assistant.content;
        if (out.reasoning && String(out.reasoning).trim()) {
          assistant.reasoningBlocks.push({ text: out.reasoning, ms: out.reasoningMs || 0 });
        }
        assistant.currentReasoning = "";
        if (Array.isArray(out.sources) && out.sources.length) assistant.sources = out.sources;
        if (out.model && out.model !== this.model) chat.servedBy = out.model;
        if (!streamed && assistant.content) this.write(assistant.content);
      }
      const body = assistant.content || "";
      if (!body.endsWith("\n")) this.write("\n");
      if (Array.isArray(assistant.sources) && assistant.sources.length) {
        this.print("Sources:");
        assistant.sources.slice(0, 8).forEach((s, i) => {
          this.print(`  [${s.n || i + 1}] ${s.title || s.url || "Source"} — ${s.url || ""}`);
        });
      }
      chat.updated = Date.now();
      this.saveChats();
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (assistant.content || assistant.currentReasoning || assistant.reasoningBlocks.length) {
          assistant.stopped = true;
        } else {
          const i = chat.messages.indexOf(assistant);
          if (i >= 0) chat.messages.splice(i, 1);
        }
        this.write("\n[stopped]\n");
      } else {
        const msg = err instanceof chatApi.ChatError ? err.message : String((err && err.message) || err);
        if (assistant.content || assistant.currentReasoning || assistant.reasoningBlocks.length) {
          assistant.interrupted = true;
        } else {
          assistant.failed = true;
          assistant.failMsg = msg;
          assistant.failKind = (err && err.kind) || "http";
        }
        this.write(`\nError: ${msg}\n`);
      }
      chat.updated = Date.now();
      this.saveChats();
    } finally {
      this.streaming = false;
      this.abort = null;
    }
  }

  async handleLine(line) {
    const parsed = parseReplInput(line);
    if (parsed.type === "empty") return !this.exited;
    if (parsed.type === "prompt") {
      await this.send(parsed.text);
      return !this.exited;
    }
    return await this.handleCommand(parsed.name, parsed.args);
  }

  async handleCommand(name, args = "") {
    const arg = String(args || "").trim();
    const words = arg.split(/\s+/).filter(Boolean);
    switch (name) {
      case "help":
      case "?":
        this.print(REPL_HELP.trimEnd());
        return true;
      case "exit":
      case "quit":
      case "q":
        this.exited = true;
        this.print("Bye.");
        return false;
      case "new": {
        const chat = store.newChat(false, this.model);
        this.chats.unshift(chat);
        this.activeId = chat.id;
        this.chat = chat;
        this.saveChats();
        this.print(`Started a new session (${chat.id}).`);
        return true;
      }
      case "chats": {
        const list = this.chats
          .filter((c) => !c.secret)
          .sort((a, b) => (b.updated || 0) - (a.updated || 0));
        this._lastChats = list;
        if (!list.length) {
          this.print("No saved sessions yet.");
          return true;
        }
        list.slice(0, 30).forEach((c, i) => {
          const mark = c.id === this.activeId ? "*" : " ";
          this.print(` ${mark} ${String(i + 1).padStart(2)}. ${c.title || "Untitled"} (${(c.messages || []).length} msgs) [${c.id}]`);
        });
        this.print("Use /switch <n|id> to open one.");
        return true;
      }
      case "switch": {
        if (!arg) {
          this.print("Usage: /switch <n|id> (see /chats)");
          return true;
        }
        let target = this._lastChats[Number(arg) - 1];
        if (!target && /^\d+$/.test(arg)) {
          const sorted = this.chats.filter((c) => !c.secret).sort((a, b) => (b.updated || 0) - (a.updated || 0));
          target = sorted[Number(arg) - 1];
        }
        if (!target) target = this.chats.find((c) => c.id === arg && !c.secret);
        if (!target) {
          this.print(`No saved session matches "${arg}". Run /chats.`);
          return true;
        }
        this.activeId = target.id;
        this.chat = target;
        this.saveChats();
        this.print(`Switched to ${target.title || target.id} (${(target.messages || []).length} msgs).`);
        return true;
      }
      case "clear": {
        const chat = this.ensureChat();
        chat.messages = [];
        chat.title = "New session";
        chat.updated = Date.now();
        this.saveChats();
        this.print("Cleared the current session.");
        return true;
      }
      case "models": {
        const q = arg.toLowerCase();
        const rows = this.visibleModels().filter(
          (m) => !q || `${m.gate}/${m.id} ${m.label || ""}`.toLowerCase().includes(q)
        );
        this._lastModels = rows;
        if (!rows.length) {
          this.print(q ? `No models match "${arg}".` : "No models loaded. Run /refresh.");
          return true;
        }
        rows.slice(0, 60).forEach((m, i) => {
          const tags = [m.free ? "free" : "", m.ctx ? fmtCtx(m.ctx) : "", ...(m.caps || [])].filter(Boolean);
          this.print(`  ${String(i + 1).padStart(2)}. ${m.gate}/${m.id}${tags.length ? "  [" + tags.join(", ") + "]" : ""}`);
        });
        if (rows.length > 60) this.print(`  … ${rows.length - 60} more — filter with /models <text>`);
        this.print("Use /model <n|gate/id> to switch.");
        return true;
      }
      case "model": {
        if (!arg) {
          this.print(this.model ? `Model: ${this.gateway}/${this.model}${this.effort ? ` · effort ${this.effort}` : ""}` : "No model selected.");
          return true;
        }
        let picked = null;
        if (/^\d+$/.test(arg)) {
          picked = this._lastModels[Number(arg) - 1] || null;
        } else if (arg.includes("/")) {
          const slash = arg.indexOf("/");
          const gate = arg.slice(0, slash);
          const id = arg.slice(slash + 1);
          picked = this.visibleModels().find((m) => m.gate === gate && m.id === id) || null;
        } else {
          const matches = this.visibleModels().filter((m) => m.id === arg || m.id.endsWith("/" + arg));
          if (matches.length === 1) picked = matches[0];
          else if (matches.length > 1) {
            this.print(`"${arg}" matches ${matches.length} models — use gate/id or /models.`);
            return true;
          }
        }
        if (!picked) {
          this.print(`Model not found: ${arg}. Run /models first.`);
          return true;
        }
        this.gateway = picked.gate;
        this.model = picked.id;
        const meta = this.currentModelMeta();
        if (meta && meta.reasoningOptions && meta.reasoningOptions.length && this.effort && !meta.reasoningOptions.includes(this.effort)) {
          this.effort = "";
        }
        const chat = this.currentChatForUpdate();
        if (chat) chat.model = this.model;
        this.saveSettings();
        this.print(`Model: ${this.gateway}/${this.model}`);
        return true;
      }
      case "effort": {
        const meta = this.currentModelMeta();
        const opts =
          meta && meta.reasoningOptions && meta.reasoningOptions.length
            ? meta.reasoningOptions
            : core.FALLBACK_EFFORTS;
        if (!arg || arg === "auto" || arg === "default") {
          this.effort = "";
          this.saveSettings();
          this.print("Reasoning effort: auto");
          return true;
        }
        const val = arg.toLowerCase();
        if (!opts.includes(val)) {
          this.print(`Unknown effort "${arg}". Choose: auto, ${opts.join(", ")}`);
          return true;
        }
        this.effort = val;
        this.saveSettings();
        this.print(`Reasoning effort: ${val}`);
        return true;
      }
      case "key": {
        if (!words.length) {
          for (const id of core.GATEWAY_ORDER) {
            const gw = core.GATEWAYS[id];
            if (!gw) continue;
            const saved = !!(this.keys[id] || "").trim();
            const state = saved ? "key saved" : gw.keyed ? "key needed" : "keyless";
            this.print(`  ${id.padEnd(12)} ${gw.name} — ${state}`);
          }
          return true;
        }
        const id = words[0].toLowerCase();
        const gw = core.GATEWAYS[id];
        if (!gw) {
          this.print(`Unknown gateway "${words[0]}". Run /key to list gateways.`);
          return true;
        }
        if (words.length === 1) {
          this.print(gw.keyed ? `Usage: /key ${id} <key>  (use "-" to clear)` : `${gw.name} is keyless — no key needed.`);
          return true;
        }
        const key = arg.slice(arg.indexOf(words[0]) + words[0].length).trim();
        const clearing = key === "-" || key.toLowerCase() === "clear";
        if (clearing) delete this.cfg.keys[id];
        else this.cfg.keys[id] = key;
        try {
          store.saveConfig(this.cfg);
        } catch {
          /* keep in-memory */
        }
        this.keys = store.effectiveKeys(this.cfg);
        this.print(clearing ? `${gw.name} key cleared.` : `${gw.name} key saved. Run /refresh to reload its models.`);
        return true;
      }
      case "tools": {
        const names = this.activeTools().map((t) => t.function && t.function.name).filter(Boolean);
        this.print(`Tools (${names.length}): ${names.join(", ")}`);
        this.print("GitHub/Wolfram/custom MCP tools are added automatically when configured.");
        return true;
      }
      case "refresh": {
        this.print("Refreshing model catalogs…");
        const ok = await this.refreshModels({ force: true });
        this.print(ok ? `Loaded ${this.visibleModels().length} models. Current: ${this.model ? `${this.gateway}/${this.model}` : "none"}` : "Refresh failed — keeping the previous catalog.");
        return true;
      }
      case "pwd":
      case "cwd":
        this.print(`Workspace: ${workspaceRoot()}`);
        return true;
      case "cd": {
        if (!arg) {
          this.print(`Workspace: ${workspaceRoot()} · usage: /cd <path>`);
          return true;
        }
        const dir = arg.replace(/^["'](.*)["']$/, "$1");
        const target = expandHome(dir);
        const full = path.isAbsolute(target) ? target : path.resolve(workspaceRoot(), target);
        const r = setWorkspaceRoot(full);
        if (r.error) this.print(r.error);
        else {
          clearFileHistory();
          this.configureMcp();
          this.print(`Workspace: ${r.root}`);
        }
        return true;
      }
      case "status": {
        const git = gitSummary();
        if (!git) {
          this.print("Not a git repository.");
          return true;
        }
        const bits = [`${git.branch}${git.ahead ? ` ↑${git.ahead}` : ""}${git.behind ? ` ↓${git.behind}` : ""}`];
        if (git.dirty) bits.push(`${git.changedCount} changed: ` + git.changes.slice(0, 8).map((c) => c.path).join(", "));
        else bits.push("clean");
        this.print(bits.join(" · "));
        return true;
      }
      case "plan":
      case "autoedit":
        return this.toggleSetting(name === "plan" ? "plan" : "autoEdits", arg);
      case "yolo":
        return this.toggleSetting("yolo", arg);
      case "changes": {
        const changes = listFileChanges();
        if (!changes.length) {
          this.print("No agent file changes this session.");
          return true;
        }
        changes.forEach((c) => this.print(`  ${c.index}. ${c.kind} ${c.path} (${c.bytes} bytes)`));
        return true;
      }
      case "rewind": {
        const r = rewindLastChange();
        this.print(r.error || (r.removed ? `Removed ${r.path}.` : `Restored ${r.path}.`));
        return true;
      }
      default:
        this.print(`Unknown command /${name}. Type /help for commands.`);
        return true;
    }
  }

  toggleSetting(key, arg) {
    const current = this.cfg.settings[key] === true;
    const next = parseToggle(arg, current);
    if (next === null) {
      this.print(`Usage: /${key === "autoEdits" ? "autoedit" : key} on|off`);
      return true;
    }
    this.cfg.settings[key] = next;
    try {
      store.saveConfig(this.cfg);
    } catch {
      /* keep in-memory */
    }
    this.print(`${key === "autoEdits" ? "Auto-edit" : key} mode: ${next ? "on" : "off"}`);
    return true;
  }

  currentChatForUpdate() {
    return this.chats.find((c) => c.id === this.activeId) || null;
  }
}

export async function runRepl(opts = {}) {
  const stdin = opts.stdin || process.stdin;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const session = new ReplSession({
    ...opts,
    write: (s) => stdout.write(String(s)),
    writeErr: (s) => stderr.write(String(s)),
  });
  session._askOpen = true;
  setApprovalHook((request) => session.approveTool(request));

  session.write("FreeCode TUI REPL\n");
  if (!session.models.length) session.write("Loading model catalogs…\n");
  await session.init();
  session.write(`Workspace: ${workspaceRoot()}\n`);
  session.write(
    session.model
      ? `Model: ${session.gateway}/${session.model}\n`
      : "No model selected yet — run /models and /model.\n"
  );
  session.write("Type /help for commands. Ctrl+C stops a reply; /exit quits.\n\n");

  const rl = readline.createInterface({
    input: stdin,
    output: stdout,
    terminal: interactive,
    prompt: "you> ",
  });

  let inputClosed = false;
  let busy = false;
  const queue = [];
  let lastSigint = 0;
  let sigintTimer = null;

  return await new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(sigintTimer);
      setApprovalHook(null);
      session.cancelAsk();
    };
    const finish = () => {
      if (!inputClosed || busy || queue.length) return;
      cleanup();
      resolve();
    };
    const prompt = () => {
      if (interactive && !inputClosed && !session.exited && !session.pendingAsk && !session.streaming) {
        try {
          rl.prompt();
        } catch {
          /* terminal closed */
        }
      }
    };
    const drain = async () => {
      if (busy) return;
      busy = true;
      while (queue.length && !session.exited) {
        const line = queue.shift();
        await session.handleLine(line);
        prompt();
      }
      busy = false;
      if (session.exited && !inputClosed) {
        inputClosed = true;
        rl.close();
      }
      finish();
    };

    rl.on("line", (line) => {
      if (session.provideAnswer(line)) {
        prompt();
        return;
      }
      queue.push(line);
      drain();
    });
    rl.on("close", () => {
      inputClosed = true;
      session.cancelAsk();
      finish();
    });
    rl.on("SIGINT", () => {
      if (session.pendingAsk) {
        session.cancelAsk();
        session.write("Cancelled.\n");
        prompt();
        return;
      }
      if (session.streaming && session.abort) {
        try {
          session.abort.abort();
        } catch {
          /* ignore */
        }
        session.write("\nStopping…\n");
        return;
      }
      const now = Date.now();
      if (now - lastSigint < 1200) {
        session.exited = true;
        if (!inputClosed) {
          inputClosed = true;
          rl.close();
        }
        finish();
        return;
      }
      lastSigint = now;
      session.write("\nPress Ctrl+C again to exit, or /exit.\n");
      clearTimeout(sigintTimer);
      sigintTimer = setTimeout(() => {
        lastSigint = 0;
      }, 1300);
      sigintTimer.unref?.();
      prompt();
    });

    prompt();
  });
}
