// FreeCode TUI — FreeChat's coding sibling. Layout: header / scrollable
// transcript / composer + status bar, with overlays for pickers, settings and
// dialogs. Reuses FreeChat TUI's gateways, tools, MCP, themes and chat storage,
// plus a workspace-aware coding harness (read/search/edit/write/git/run).

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import {
  ProcessTerminal,
  TuiAltScreen,
  VStack,
  HStack,
  ScrollView,
  Container,
  Editor,
  Text,
  SettingsList,
  matchesKey,
  CombinedAutocompleteProvider,
} from "@earendil-works/pi-tui";
import * as core from "./core.js";
import * as chatApi from "./chat.js";
import * as githubMcp from "./github-mcp.js";
import * as wolframMcp from "./wolfram-mcp.js";
import * as customMcp from "./custom-mcp.js";
import { setApprovalHook } from "./approval.js";
import {
  workspaceRoot,
  setWorkspaceRoot,
  gitSummary,
  workspaceContext,
  detectTestCommand,
  initAgentsTemplate,
  workspaceSummary,
  splitForCompaction,
  readMemory,
  readSkillFile,
  appendMemory,
  clearMemory,
  resolveInWorkspace,
} from "./workspace.js";
import { listFileChanges, rewindLastChange, clearFileHistory } from "./code-tools.js";
import { TerminalSession, tmuxAvailable } from "./terminal.js";
import { isSafeCommand } from "./safe-command.js";
import * as store from "./store.js";
import * as catalog from "./catalog.js";
import * as timed from "./timed-themes.js";
import { SUGGESTION_POOL, rollSuggestions } from "./suggestions.js";
import {
  T,
  THEME_NAMES,
  applyTheme,
  editorTheme,
  settingsListTheme,
  setIcons,
  setPowerline,
  setPowerlineStyle,
  setPowerlineCap,
} from "./theme.js";
import { POWERLINE_STYLE_NAMES, POWERLINE_CAP_NAMES } from "./powerline.js";
import {
  MessageView,
  LineView,
  SearchPicker,
  InputDialog,
  ConfirmDialog,
  FireBurn,
  EditorDialog,
  HelpDialog,
  Panel,
  ChatSidebar,
  WelcomeView,
  InfoDialog,
  TerminalPane,
  TimedThemeEditor,
  MessagePeek,
} from "./components.js";

const FAILOVER_KINDS = new Set([
  "auth", "rate", "server", "timeout", "network", "empty", "tools", "model", "http", "context",
]);
const MAX_FILE = 50 * 1024 * 1024;
const MAX_TEXT = 2 * 1024 * 1024;
// "FreeCodeTUI" in figlet's small font, shown in the exit farewell.
const EXIT_ART = [
  " ___             ___         _    _____ _   _ ___ ",
  "| __| _ ___ ___ / __|___  __| |__|_   _| | | |_ _|",
  "| _| '_/ -_) -_) (__/ _ \\/ _` / -_)| | | |_| || | ",
  "|_||_| \\___\\___|\\___\\___/\\__,_\\___||_|  \\___/|___|",
];
const GOODBYE_MESSAGES = [
  "See ya later.",
  "You look great.",
  "Have a gorgeous time.",
  "Get some rest.",
  "Come back soon.",
  "You worked handsomely.",
  "Time for a snack.",
  "Who’s hungry?",
  "That was fun.",
  "Take care of yourself.",
  "Remember to hydrate.",
  "Nice work.",
  "You’re a sensation.",
  "It’s tea time.",
  "May your builds stay green.",
  "Go touch some grass.",
  "The repo will still be here when you get back.",
  "See you at breakfast?",
];
const pickGoodbye = () => {
  const hour = new Date().getHours();
  if (hour >= 21 || hour < 5) return "Good night coding! rest well.";
  return GOODBYE_MESSAGES[Math.floor(Math.random() * GOODBYE_MESSAGES.length)];
};
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const IMAGE_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

// Sub-agent tool: delegates a self-contained read-only side task (exploring
// files, reviewing a diff, researching) to a fresh context. It returns only a
// summary. Mutating tools stay in the main agent so parallel sub-agents cannot
// edit the same files (Exa / Claude Code guidance).
const SUBAGENT_TOOL = {
  type: "function",
  function: {
    name: "subagent",
    description:
      "Delegate a self-contained read-only side task (exploring files, reviewing code, multi-source research) to an isolated sub-agent with fresh context. It returns only a concise summary, keeping bulky exploration out of the main conversation. Put every detail it needs in the task.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "Complete, self-contained instructions for the sub-agent." },
      },
      required: ["task"],
    },
  },
};
const SUBAGENT_READONLY_TOOLS = new Set([
  "read_file",
  "list_files",
  "search_code",
  "git_status",
  "git_diff",
  "web_search",
  "fetch_url",
]);

const SLASH_COMMANDS = [
  { name: "new", description: "Start a new coding session" },
  { name: "temp", description: "Start a temporary (unsaved) session" },
  { name: "chats", description: "Open the sessions picker (Ctrl+L)" },
  { name: "models", description: "Pick a model (Ctrl+K)" },
  { name: "settings", description: "Open settings (Ctrl+S)" },
  { name: "key", description: "Set an API key: /key <gateway> <key>" },
  { name: "attach", description: "Attach a file: /attach <path>" },
  { name: "detach", description: "Drop staged attachments" },
  { name: "effort", description: "Set reasoning effort: /effort <level|auto>" },
  { name: "persona", description: "Set the system-prompt persona: /persona <id>" },
  { name: "ponytail", description: "Lazy senior dev mode: /ponytail off|lite|full|ultra" },
  { name: "export", description: "Export this session: /export md|json|txt [path]" },
  { name: "import", description: "Import a session export: /import <path>" },
  { name: "fork", description: "Duplicate this session" },
  { name: "rename", description: "Rename this session: /rename <title>" },
  { name: "pin", description: "Pin or unpin this session" },
  { name: "retry", description: "Regenerate the last reply" },
  { name: "edit", description: "Edit and resend the last message" },
  { name: "del", description: "Delete the last turn" },
  { name: "undo", description: "Restore the last deleted messages or session" },
  { name: "clear", description: "Clear this session's messages" },
  { name: "reasoning", description: "Toggle reasoning display" },
  { name: "icons", description: "Toggle Nerd Font icons: /icons on|off" },
  { name: "powerline", description: "Toggle Powerline glyphs / style: /powerline on|off|style" },
  { name: "yolo", description: "Auto-approve all tool calls: /yolo on|off" },
  { name: "safe", description: "Auto-run read-only commands: /safe on|off" },
  { name: "plan", description: "Toggle read-only plan mode: /plan on|off" },
  { name: "autoedit", description: "Auto-approve file edits: /autoedit on|off" },
  { name: "auto-route", description: "Toggle auto-route to a replacement model: /auto-route on|off (alias /auto)" },
  { name: "pwd", description: "Show the workspace root" },
  { name: "cd", description: "Change workspace root: /cd <path>" },
  { name: "status", description: "Show git branch and working tree summary" },
  { name: "diff", description: "Show the current git diff" },
  { name: "init", description: "Create or edit AGENTS.md" },
  { name: "test", description: "Detect and run the project's tests" },
  { name: "review", description: "Review the current diff (optional focus area)" },
  { name: "security-review", description: "Review the current diff for security issues" },
  { name: "doctor", description: "Diagnose workspace, git, model and tools" },
  { name: "find", description: "Find messages in this session (Ctrl+F)" },
  { name: "copy", description: "Copy a message: /copy [last|user|N]" },
  { name: "prompts", description: "Prompt library: /prompts | /prompt save <name> | /prompt rm <name> | /prompt <name>" },
  { name: "stats", description: "Show session and chat stats" },
  { name: "context", description: "Show context usage, tools and mode" },
  { name: "rewind", description: "Undo the last file edit/write made by the agent" },
  { name: "changes", description: "List file edits/writes made this session" },
  { name: "term", description: "Open a PTY terminal: /term [command], `/term kill`" },
  { name: "remember", description: "Save a persistent memory note: /remember <text>" },
  { name: "memory", description: "Show or clear project memory" },
  { name: "compact", description: "Summarize older turns to save context" },
  { name: "commit", description: "Commit staged changes: /commit [message]" },
  { name: "theme", description: "Switch theme: /theme <name>" },
  { name: "refresh", description: "Refresh model catalogs" },
  { name: "help", description: "Show keys and commands" },
  { name: "quit", description: "Quit FreeCode TUI" },
];

// selectMessageForCopy — resolve "/copy" arguments against a session's
// messages. "" / "last" picks the latest assistant reply (falling back to the
// last message), "user" the latest user turn, and a number counts from the
// end (1 = newest message).
export function selectMessageForCopy(messages, arg = "") {
  const list = (Array.isArray(messages) ? messages : []).filter(
    (m) => m && m.role !== "system" && (String(m.content || "").trim() || m.failed)
  );
  if (!list.length) return null;
  const a = String(arg || "").trim().toLowerCase();
  if (!a || a === "last" || a === "reply" || a === "assistant") {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === "assistant" && String(list[i].content || "").trim()) return list[i];
    }
    return a === "reply" || a === "assistant" ? null : list[list.length - 1];
  }
  if (a === "user") {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === "user" && String(list[i].content || "").trim()) return list[i];
    }
    return null;
  }
  if (/^\d+$/.test(a)) {
    const n = Number(a);
    if (n >= 1 && n <= list.length) return list[list.length - n];
  }
  return null;
}

// copyTextToClipboard — try the platform clipboard helpers in order.
export function copyTextToClipboard(text) {
  const s = String(text ?? "");
  if (!s) return false;
  const candidates = [
    ["termux-clipboard-set", []],
    ["pbcopy", []],
    ["wl-copy", []],
    ["xclip", ["-selection", "clipboard"]],
    ["xsel", ["--clipboard", "--input"]],
  ];
  for (const [cmd, args] of candidates) {
    try {
      const r = spawnSync(cmd, args, { input: s, timeout: 3000, stdio: ["pipe", "ignore", "ignore"] });
      if (!r.error && r.status === 0) return true;
    } catch {
      /* try the next helper */
    }
  }
  return false;
}

function fmtClock(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function fmtK(n) {
  if (!n) return "0";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(n);
}

function approvalPreview(request) {
  if (request.kind === "command") return `$ ${request.command}\n\nIn ${request.cwd}`;
  const line = (s) => {
    const t = String(s);
    return t.length > 180 ? t.slice(0, 180) + "…" : t;
  };
  const rows = [];
  if (request.kind === "edit") {
    rows.push(`--- a/${request.path}`, `+++ b/${request.path}`);
    const oldLines = String(request.old_string).split("\n");
    const newLines = String(request.new_string).split("\n");
    for (const l of oldLines.slice(0, 12)) rows.push("- " + line(l));
    if (oldLines.length > 12) rows.push(`- … ${oldLines.length - 12} more lines`);
    for (const l of newLines.slice(0, 12)) rows.push("+ " + line(l));
    if (newLines.length > 12) rows.push(`+ … ${newLines.length - 12} more lines`);
    if (request.occurrences > 1) rows.push(`(${request.occurrences} replacements)`);
    return rows.join("\n");
  }
  rows.push(`${request.exists ? "Overwrite" : "Create"} ${request.path}`);
  const newLines = String(request.newText || "").split("\n");
  for (const l of newLines.slice(0, 20)) rows.push("+ " + line(l));
  if (newLines.length > 20) rows.push(`+ … ${newLines.length - 20} more lines`);
  return rows.join("\n");
}

function clipDetail(s, max = 90) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max) + "…" : t;
}

function toolCallDetail(name, args = {}) {
  if (name === "run_command") return clipDetail(args.command);
  if (name === "read_file" || name === "edit_file" || name === "write_file") return clipDetail(args.path);
  if (name === "list_files") return clipDetail(args.path || ".");
  if (name === "search_code") return clipDetail(args.query);
  if (name === "git_diff" || name === "git_status") return clipDetail(args.path || "");
  if (name === "web_search") return clipDetail(args.query);
  if (name === "fetch_url") return clipDetail(args.url);
  if (name === "get_weather" || name === "get_air_quality") return clipDetail(args.city);
  return "";
}

function startToolCall(assistant, name, args) {
  if (!Array.isArray(assistant.toolCalls)) assistant.toolCalls = [];
  const call = {
    name,
    detail: toolCallDetail(name, args),
    status: "running",
    started: Date.now(),
    ms: 0,
    summary: "",
  };
  assistant.toolCalls.push(call);
  return call;
}

function finishToolCall(assistant, name, args, result) {
  if (!Array.isArray(assistant.toolCalls)) assistant.toolCalls = [];
  let call = null;
  for (let i = assistant.toolCalls.length - 1; i >= 0; i--) {
    const c = assistant.toolCalls[i];
    if (c.name === name && c.status === "running") {
      call = c;
      break;
    }
  }
  if (!call) call = startToolCall(assistant, name, args);
  const failed = result && (result.error || (typeof result.exit_code === "number" && result.exit_code !== 0));
  call.status = failed ? "error" : "done";
  call.ms = Math.max(0, Date.now() - (call.started || Date.now()));
  const summary = (result && result.error) || chatApi.summariseTool(name, args, result) || "";
  call.summary = clipDetail(summary, 160);
  if (name === "todo_write" && Array.isArray(result.todos)) assistant.plan = result.todos;
}

// A miniature context-usage bar mirroring the web's .ctx-track/.ctx-fill:
// accent fill at ok, warn colour when high-ish, error colour near full, on a
// dim empty track.
function ctxBar(ratio, level, width = 12) {
  const r = Math.max(0, Math.min(1, Number(ratio) || 0));
  const filled = Math.round(r * width);
  const color = level === "warn" ? T.warn : level === "high" || level === "full" ? T.err : T.accent;
  return color("█".repeat(filled)) + T.muted("░".repeat(width - filled));
}

function expandHome(p) {
  const s = String(p || "").trim();
  if (s === "~") return os.homedir();
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return s;
}

function slugify(title) {
  return (
    String(title || "chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "chat"
  );
}

function maskToken(t) {
  const s = String(t || "");
  if (!s) return "not set";
  return s.length <= 8 ? "set" : `set (…${s.slice(-4)})`;
}

function short(s) {
  const t = String(s || "").trim().replace(/\s+/g, " ");
  return t.length > 40 ? t.slice(0, 39) + "…" : t;
}

// Glob-style tool name matching for allow/deny rules. Supports leading "*"
// suffix/prefix wildcards (e.g. "run_command", "read_*", "*_file"). Exact match
// takes priority; otherwise "*" matches any sequence of chars.
export function matchesToolPattern(name, patterns) {
  for (const p of patterns) {
    const pat = String(p || "").trim();
    if (!pat) continue;
    if (pat === name) return true;
    if (pat === "*") return true;
    if (pat.startsWith("*") && pat.endsWith("*")) {
      const mid = pat.slice(1, -1);
      if (name.includes(mid)) return true;
    } else if (pat.startsWith("*")) {
      const suf = pat.slice(1);
      if (name.endsWith(suf)) return true;
    } else if (pat.endsWith("*")) {
      const pre = pat.slice(0, -1);
      if (name.startsWith(pre)) return true;
    }
  }
  return false;
}

export class App {
  constructor({ terminal = new ProcessTerminal() } = {}) {
    this.cfg = store.loadConfig();
    customMcp.configurePaths(
      path.join(store.configDir(), "mcp.json"),
      path.join(workspaceRoot(), ".freecode", "mcp.json")
    );
    this.keys = store.effectiveKeys(this.cfg);
    this.chats = [];
    this.activeId = "";
    this.drafts = store.loadDrafts();
    this.models = [];
    this.perGate = {};
    this.index = null;
    this.gateway = this.cfg.settings.gateway || "";
    this.model = this.cfg.settings.model || "";
    this.effort = this.cfg.settings.effort || "";
    this.streaming = false;
    this.abort = null;
    this.streams = new Map();
    this.pendingFiles = [];
    this.status = "";
    this.statusKind = "info";
    this.statusTimer = 0;
    this.deletedChat = null;
    this.lastDeleted = null;
    this.overlayHandle = null;
    this.draftTimer = 0;
    this.views = new Map();

    const loaded = store.loadChats();
    this.chats = loaded.chats;
    // First-ever launch (no saved chats) is the only time we show onboarding;
    // later launches open a plain blank composer like the web does.
    this.freshInstall = loaded.chats.length === 0;
    // Starter prompts are rolled once per empty chat and kept stable while it
    // stays empty (mirrors the web's per-chat suggestion set).
    this.suggestionChatId = null;
    this.suggestions = [];
    // Session stats, shown in the exit summary (Codex/Gemini style).
    this.sessionStart = Date.now();
    this.sessionTurns = 0;
    this.streamStart = 0;
    this.workTimer = null;
    this.terminalSession = null;
    this.terminalTimer = null;
    // A crash or terminal close must not leave the tmux session running.
    process.on("exit", () => {
      try {
        if (this.terminalSession) this.terminalSession.kill();
      } catch {
        /* ignore */
      }
    });
    // Match web FreeChat: open on a blank composer, never restore the last
    // chat. Reuse an empty chat that survived a previous session; otherwise a
    // fresh one is created just below.
    const blank = this.chats.find((c) => !c.messages || !c.messages.length);
    this.activeId = blank ? blank.id : "";

    applyTheme(this.cfg.settings.theme);
    // Timed themes: apply the schedule now (before first paint) and start a
    // low-frequency ticker so the theme keeps following the clock. The ticker
    // is unref'd so a headless test process can still exit.
    this._timedLastKey = "";
    this._applyTimedBoot();
    this._startTimedTicker();
    setIcons(this.cfg.settings.icons !== false);
    setPowerline(this.cfg.settings.powerline !== false);
    this.cfg.settings.powerlineStyle = setPowerlineStyle(this.cfg.settings.powerlineStyle || "angled");
    this.cfg.settings.powerlineCap = setPowerlineCap(this.cfg.settings.powerlineCap || "match");
    const ghToken = this.cfg.github.token || store.envGithubToken();
    if (ghToken) githubMcp.ghSetToken(ghToken);
    githubMcp.ghSetReadonly(this.cfg.github.readonly !== false);
    setApprovalHook((request) => this.approveTool(request));

    this.terminal = terminal;
    this.tui = new TuiAltScreen(terminal, { mouse: true });
    this.transcript = new Container();
    this.header = new LineView(() => this.headerLine());
    this.statusBar = new LineView(() => this.statusLine());
    this.scrollView = new ScrollView(this.transcript, {
      follow: "end",
      primary: true,
      scrollbar: "auto",
      overscroll: "chain",
    });
    this.editor = new Editor(this.tui, editorTheme());
    this.editor.onSubmit = (text) => this.onSubmit(text);
    this.editor.onChange = (text) => this.onEditorChange(text);
    try {
      this.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(SLASH_COMMANDS, process.cwd()));
    } catch {
      /* autocomplete is optional */
    }
    const bottom = new VStack([this.editor, this.statusBar]);
    this.bottom = bottom;
    this.sidebarOpen = false;
    this.sidebar = new ChatSidebar({
      matchFn: (c, q) => !!core.chatSearch(c, q),
      hasDraft: (id) => !!this.drafts[id],
      onOpen: (id) => {
        this.switchChat(id);
        this.closeSidebar();
      },
      onNew: () => {
        this.newChat(false);
        this.closeSidebar();
      },
      onSettings: () => {
        this.closeSidebar();
        this.openSettings();
      },
      onClose: () => this.closeSidebar(),
    });
    if (!this.chats.some((c) => c.id === this.activeId)) {
      this.ensureChat();
      this.saveChats();
    }

    this.buildLayout();
    this.tui.addInputListener((data) => this.onGlobalKey(data));
  }

  // The main column (header / transcript / composer). Rebuilt on sidebar
  // toggle so the same component instances keep their state.
  mainColumn() {
    return new VStack([
      { component: this.header, basis: 1, shrink: 0, minSize: 1 },
      { component: this.scrollView, basis: 0, grow: 1, minSize: 1 },
      { component: this.bottom, basis: "auto", shrink: 0, minSize: 1 },
    ]);
  }

  sidebarWidth() {
    const cols = (this.terminal && this.terminal.columns) || 100;
    return Math.min(34, Math.max(22, Math.floor(cols * 0.28)));
  }

  buildLayout() {
    if (typeof this.tui.setLayoutRoot !== "function") return;
    if (this.sidebarOpen) {
      const w = this.sidebarWidth();
      this.tui.setLayoutRoot(
        new HStack([
          { component: this.sidebar, basis: w, shrink: 0, minSize: 0, maxSize: w },
          { component: this.mainColumn(), grow: 1, minSize: 1 },
        ])
      );
    } else {
      this.tui.setLayoutRoot(this.mainColumn());
    }
  }

  syncSidebar() {
    if (!this.sidebarOpen) return;
    this.sidebar.setItems(this.chats.filter((c) => !c.secret));
    this.sidebar.setHeight((this.terminal && this.terminal.rows) || 24);
  }

  toggleSidebar() {
    this.sidebarOpen = !this.sidebarOpen;
    this.buildLayout();
    if (this.sidebarOpen) {
      this.sidebar.setItems(this.chats.filter((c) => !c.secret));
      this.sidebar.setHeight((this.terminal && this.terminal.rows) || 24);
      this.tui.setFocus(this.sidebar);
    } else {
      this.tui.setFocus(this.editor);
    }
    this.refreshAll();
  }

  closeSidebar() {
    if (!this.sidebarOpen) return;
    this.sidebarOpen = false;
    this.buildLayout();
    this.tui.setFocus(this.editor);
    this.refreshAll();
  }

  // ── state helpers ───────────────────────────────────────────────────────

  currentChat(create = false) {
    let c = this.chats.find((x) => x.id === this.activeId);
    if (!c && create) c = this.ensureChat();
    return c || null;
  }

  ensureChat() {
    const c = store.newChat(false, this.model);
    this.chats.unshift(c);
    this.activeId = c.id;
    return c;
  }

  // quit() exits before send()'s completion paths run, so persisted chats must
  // not keep a half-finished stream bubble.
  interruptStreamingMessages() {
    for (const c of this.chats) {
      for (const m of c.messages || []) {
        if (!m || !m.streaming) continue;
        delete m.streaming;
        m.interrupted = true;
        for (const call of m.toolCalls || []) {
          if (call && call.status === "running") {
            call.status = "error";
            call.ms = Math.max(0, Date.now() - (call.started || Date.now()));
            if (!call.summary) call.summary = "Interrupted by quit.";
          }
        }
      }
    }
  }

  saveChats() {
    try {
      store.saveChats(this.chats, this.activeId);
    } catch {
      /* disk errors never break the session */
    }
  }

  saveSettings() {
    this.cfg.settings.gateway = this.gateway;
    this.cfg.settings.model = this.model;
    this.cfg.settings.effort = this.effort;
    try {
      store.saveConfig(this.cfg);
    } catch {
      /* ignore */
    }
  }

  setStatus(message, kind = "info", ms = 0) {
    clearTimeout(this.statusTimer);
    this.status = String(message || "");
    this.statusKind = kind;
    if (ms > 0) {
      this.statusTimer = setTimeout(() => {
        this.status = "";
        this.refreshAll();
      }, ms);
    }
    this.refreshAll();
  }

  notify(message, kind = "info", ms = 4000) {
    this.setStatus(message, kind, ms);
  }

  currentModelMeta() {
    return this.models.find((m) => m.id === this.model && m.gate === this.gateway) || null;
  }

  // The list the picker, auto-pick and failover use: free models only where
  // a gateway exposes a free flag, full catalog for key-access gateways with
  // no free rows (NVIDIA NIM, SambaNova, custom). "Show paid models" lifts it.
  visibleModels() {
    return catalog.visibleModels(this.models, { showPaid: this.cfg.settings.showPaid === true });
  }

  // Models the user can actually send to right now: keyless gateways, or keyed
  // gateways where a key is already set (config or env). The auto-pick prefers
  // these so a fresh start never lands on a gateway that would just ask for a
  // key before the first message.
  usableModels() {
    return this.visibleModels().filter((m) => {
      const gw = core.GATEWAYS[m.gate];
      return !!gw && !core.needsKey(gw, this.keys[m.gate]);
    });
  }

  // What the model picker offers. "Hide keyed providers without a key" (default
  // on) omits keyed gateways that have no key set, so the list only holds models
  // you can send to right now; turn it off to also browse the bring-your-own-key
  // catalogs (NVIDIA NIM, SambaNova, custom).
  pickerModels() {
    return this.cfg.settings.hideKeyedNoKey === false ? this.visibleModels() : this.usableModels();
  }

  effortValues() {
    const meta = this.currentModelMeta();
    const opts = meta && meta.reasoningOptions && meta.reasoningOptions.length
      ? meta.reasoningOptions
      : core.FALLBACK_EFFORTS;
    return opts;
  }

  // ── rendering ───────────────────────────────────────────────────────────

  headerLine() {
    const chat = this.chats.find((c) => c.id === this.activeId);
    const title = chat ? chat.title : "New session";
    const segments = [
      { tone: "accent", text: T.iconGap("robot") + "FreeCode TUI" },
      {
        tone: chat && chat.secret ? "warn" : "surface",
        text:
          (chat && chat.pinned ? T.iconGap("star") : "") +
          title +
          (chat && chat.secret ? " · temporary" : ""),
      },
    ];
    const git = gitSummary();
    if (git) segments.push({ tone: "card", text: T.iconGap("branch") + git.branch + (git.dirty ? "*" : "") });
    const modelBit = this.model
      ? `${this.gateway}/${this.model}`
      : this.models.length
        ? "no model"
        : "loading models…";
    segments.push({
      tone: this.model ? "ok" : this.models.length ? "warn" : "muted",
      text: (this.model ? "●" : "○") + " " + modelBit,
    });
    if (this.effort) segments.push({ tone: "card", text: T.iconGap("bolt") + this.effort });
    const meta = this.currentModelMeta();
    if (meta && meta.ctx) segments.push({ tone: "muted", text: T.iconGap("db") + fmtK(meta.ctx) });
    return T.powerlineBar(segments);
  }

  statusLine() {
    const chat = this.chats.find((c) => c.id === this.activeId);
    const used = chat ? core.estimateTokens(chat.messages) : 0;
    const meta = this.currentModelMeta();
    const ctx = (meta && meta.ctx) || 0;
    const segments = [];
    const modes = [];
    if (this.cfg.settings.plan) modes.push("PLAN");
    if (this.cfg.settings.autoEdits) modes.push("AUTOEDIT");
    if (this.cfg.settings.yolo) modes.push("YOLO");
    if (modes.length) {
      segments.push({
        tone: this.cfg.settings.yolo ? "err" : this.cfg.settings.plan ? "warn" : "card",
        text: modes.join("+"),
      });
    }
    if (ctx) {
      const stt = core.contextState(used, ctx);
      segments.push({
        tone: "surface",
        text: ctxBar(stt.ratio, stt.level) + " ~" + fmtK(used) + " / " + fmtK(ctx),
      });
    } else if (used) {
      segments.push({ tone: "surface", text: "~" + fmtK(used) + " tokens" });
    }
    if (this.pendingFiles.length) {
      segments.push({
        tone: "accent",
        text: T.iconGap("attach") + "attached: " + this.pendingFiles.map((f) => f.name).join(", "),
      });
    }
    if (this.streaming) {
      const elapsed = this.streamStart ? Math.max(1, Math.round((Date.now() - this.streamStart) / 1000)) : 0;
      const activity = this.status || "working…";
      segments.push({ tone: "accent", text: T.iconGap("bolt") + activity + ` · ${elapsed}s · Esc stops` });
    } else if (this.status) {
      const icon = this.statusKind === "error" ? "err" : this.statusKind === "warn" ? "warn" : "info";
      const tone = this.statusKind === "error" ? "err" : this.statusKind === "warn" ? "warn" : "accent";
      segments.push({ tone, text: T.iconGap(icon) + this.status });
    } else if (!this.pendingFiles.length) {
      segments.push({
        tone: "muted",
        text: T.iconGap("terminal") + "Ctrl+P commands · /test · /review · /diff · /help",
      });
    }
    return T.powerlineBar(segments);
  }

  refreshAll() {
    this.header.invalidate();
    this.statusBar.invalidate();
    if (this.welcomeView) this.welcomeView.invalidate();
    this.syncSidebar();
    this.tui.requestRender();
  }

  maxListRows() {
    const rows = (this.terminal && this.terminal.rows) || 24;
    return Math.max(4, Math.min(16, rows - 8));
  }

  rebuildTranscript() {
    this.transcript.clear();
    this.views.clear();
    const chat = this.currentChat(false);
    if (!chat) {
      this.tui.requestRender();
      return;
    }
    for (const m of chat.messages) this.appendMessageView(m, chat);
    this.welcomeView = null;
    if (!chat.messages.length) {
      this.welcomeView = new WelcomeView({
        getModelLabel: () => (this.model ? `${this.gateway}/${this.model}` : ""),
        getSuggestions: () => this.currentSuggestions(chat),
        getWorkspace: () => workspaceSummary(),
        fresh: this.freshInstall,
        showBanner: this.cfg.settings.showBanner !== false,
      });
      this.transcript.addChild(this.welcomeView);
    }
    this.tui.requestRender();
  }

  // Rolled starter prompts, stable for one empty chat and re-rolled for the
  // next. GitHub prompts only appear when a token is configured.
  currentSuggestions(chat) {
    if (!chat) return [];
    if (this.suggestionChatId !== chat.id || !this.suggestions.length) {
      this.suggestions = rollSuggestions({ github: !!this.cfg.github.token });
      this.suggestionChatId = chat.id;
    }
    return this.suggestions;
  }

  appendMessageView(msg, chat) {
    const view = new MessageView(msg, {
      modelLabel: msg.modelLabel || (chat && chat.model ? "" : ""),
      showReasoning: this.cfg.settings.showReasoning,
    });
    this.views.set(msg, view);
    this.transcript.addChild(view);
    return view;
  }

  removeView(msg) {
    const view = this.views.get(msg);
    if (!view) return;
    this.views.delete(msg);
    this.transcript.removeChild(view);
  }

  invalidateAll() {
    for (const v of this.views.values()) v.invalidate();
    if (this.editor.invalidate) this.editor.invalidate();
    this.header.invalidate();
    this.statusBar.invalidate();
    this.tui.requestRender();
  }

  // ── overlays ────────────────────────────────────────────────────────────

  showOverlay(component, options) {
    if (this.overlayHandle) {
      this.overlayHandle.hide();
      this.overlayHandle = null;
    }
    const panel = new Panel(component);
    this.overlayHandle = this.tui.showOverlay(panel, {
      width: "100%",
      maxHeight: "100%",
      margin: 0,
      ...(options || {}),
    });
    this.refreshAll();
    return this.overlayHandle;
  }

  closeOverlay() {
    this.stopTerminalTimer();
    if (this.overlayHandle) {
      this.overlayHandle.hide();
      this.overlayHandle = null;
    } else {
      this.tui.hideOverlay();
    }
    this.tui.setFocus(this.editor);
    this.refreshAll();
  }

  stopTerminalTimer() {
    if (this.terminalTimer) {
      clearInterval(this.terminalTimer);
      this.terminalTimer = null;
    }
  }

  startWorkTimer() {
    this.stopWorkTimer();
    this.workTimer = setInterval(() => {
      if (!this.streaming) {
        this.stopWorkTimer();
        return;
      }
      this.refreshAll();
    }, 500);
  }

  stopWorkTimer() {
    if (this.workTimer) {
      clearInterval(this.workTimer);
      this.workTimer = null;
    }
  }

  openTerminal(command = "") {
    if (this.tui.hasOverlay()) return;
    if (this.terminalSession && this.terminalSession.alive()) {
      this.showTerminalPane();
      return;
    }
    if (this.terminalSession) {
      try {
        this.terminalSession.kill();
      } catch {
        /* already gone */
      }
      this.terminalSession = null;
    }
    const rows = Math.max(8, ((this.terminal && this.terminal.rows) || 24) - 4);
    const cols = (this.terminal && this.terminal.columns) || 100;
    try {
      this.terminalSession = new TerminalSession({ cwd: workspaceRoot(), command, cols, rows });
    } catch (err) {
      this.notify(String((err && err.message) || err), "error", 8000);
      return;
    }
    this.showTerminalPane();
  }

  showTerminalPane() {
    const rows = Math.max(8, ((this.terminal && this.terminal.rows) || 24) - 4);
    this.showOverlay(
      new TerminalPane({
        session: this.terminalSession,
        rows,
        onClose: () => this.closeOverlay(),
      })
    );
    this.stopTerminalTimer();
    this.terminalTimer = setInterval(() => {
      if (!this.terminalSession || !this.tui.hasOverlay()) {
        this.stopTerminalTimer();
        return;
      }
      this.tui.requestRender();
    }, 200);
  }

  killTerminal() {
    if (this.terminalSession) {
      try {
        this.terminalSession.kill();
      } catch {
        /* already gone */
      }
      this.terminalSession = null;
    }
    this.stopTerminalTimer();
    if (this.tui.hasOverlay()) this.closeOverlay();
    this.notify("Terminal session closed.", "info", 2000);
  }

  activeTools(ghTools = [], wfTools = [], cmTools = []) {
    return [SUBAGENT_TOOL, ...core.TOOLS, ...ghTools, ...wfTools, ...cmTools].filter(
      (t) => !(this.cfg.settings.plan && core.PLAN_BLOCKED_TOOLS.has(t.function.name))
    );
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
    // Granular allow/deny rules (deny wins over allow).
    const name = request.tool || request.name || "";
    if (this.cfg.settings.denyTools && matchesToolPattern(name, this.cfg.settings.denyTools)) {
      return Promise.resolve(false);
    }
    if (this.cfg.settings.allowTools && this.cfg.settings.allowTools.length && !matchesToolPattern(name, this.cfg.settings.allowTools)) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      let handle = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._approvalFinish === finish) this._approvalFinish = null;
        // Only close this dialog if it is still the top overlay; a later
        // overlay opened in the meantime must not be stomped.
        if (this.overlayHandle === handle) this.closeOverlay();
        resolve(ok);
      };
      timer = setTimeout(() => finish(false), 30000);
      const title =
        request.kind === "command" ? "Run command?" : request.kind === "edit" ? "Apply edit?" : "Write file?";
      handle = this.showOverlay(
        new ConfirmDialog({
          title,
          body: approvalPreview(request),
          onYes: () => finish(true),
          onNo: () => finish(false),
        })
      );
      this._approvalFinish = finish;
    });
  }

  // ── model catalog ───────────────────────────────────────────────────────

  async loadModels(force = false) {
    if (!this.models.length) this.notify("Loading model catalogs…", "info", 0);
    try {
      const perGate = await catalog.loadModels({
        keys: this.keys,
        custom: { base: this.cfg.custom.base, models: this.cfg.custom.models },
        force,
        onUpdate: (pg, idx) => {
          if (idx) this.index = idx;
          this.perGate = pg;
          this.applyModels();
        },
      });
      this.perGate = perGate;
      this.applyModels();
      if (this.status === "Loading model catalogs…") this.setStatus("", "info", 0);
    } catch (err) {
      this.notify(`Could not load models (${err && err.message ? err.message : err}).`, "error", 8000);
    }
  }

  applyModels() {
    this.models = catalog.flattenModels(this.perGate);
    for (const gw of Object.values(core.GATEWAYS)) {
      gw._rosterIds = (this.perGate[gw.id] || []).map((m) => m.id);
    }
    const visible = this.visibleModels();
    const ok = visible.some((m) => m.id === this.model && m.gate === this.gateway);
    // Only auto-pick a replacement when the user has no saved model preference
    // AND auto-routing is enabled. Otherwise we may overwrite their choice
    // before custom-gateway models (which load later) become visible.
    if (!ok && visible.length && !this.cfg.settings.model && this.cfg.settings.autoRouteModel !== false) {
      // Prefer a model that works immediately (keyless, or a key is present);
      // only fall back to the full visible list when nothing is usable yet.
      const usable = this.usableModels();
      const best = catalog.pickBest(usable.length ? usable : visible, this.gateway);
      if (best) {
        this.gateway = best.gate;
        this.model = best.id;
      }
    }
    const meta = this.currentModelMeta();
    if (meta && this.effort && meta.reasoningOptions && meta.reasoningOptions.length && !meta.reasoningOptions.includes(this.effort)) {
      this.effort = "";
    }
    this.saveSettings();
    this.refreshAll();
  }

  selectModel(gate, id) {
    const gw = core.GATEWAYS[gate];
    if (!gw) return;
    this.gateway = gate;
    this.model = id;
    const meta = this.currentModelMeta();
    if (meta && meta.reasoningOptions && this.effort && !meta.reasoningOptions.includes(this.effort)) {
      this.effort = "";
    }
    const chat = this.currentChat(false);
    if (chat) chat.model = id;
    this.saveSettings();
    this.refreshAll();
    this.notify(`Model: ${gate}/${id}${meta && meta.free ? " (free)" : ""}`, "info", 2500);
  }

  // ── keys & settings ─────────────────────────────────────────────────────

  setKey(id, key) {
    const v = String(key || "").trim();
    if (v) this.cfg.keys[id] = v;
    else delete this.cfg.keys[id];
    try {
      store.saveConfig(this.cfg);
    } catch {
      /* ignore */
    }
    this.keys = store.effectiveKeys(this.cfg);
    const gw = core.GATEWAYS[id];
    if (gw && gw.id === "custom") {
      /* the custom endpoint key rides in keys.custom */
    }
    this.loadModels(false).catch(() => {});
  }

  promptKey(gw) {
    const dlg = new InputDialog({
      title: `${gw.name} API key${gw.keyUrl ? " — " + gw.keyUrl : ""}`,
      placeholder: "paste key (empty clears)",
      hint: "Enter save · Esc cancel" + (gw.optionalKey ? " · optional" : ""),
      onSubmit: (value) => {
        this.closeOverlay();
        this.setKey(gw.id, value);
        this.notify(value.trim() ? `${gw.name} key saved.` : `${gw.name} key cleared.`);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  openSettings() {
    if (this.tui.hasOverlay()) return;
    const chat = this.currentChat(false);
    const setKeysCount = Object.keys(this.keys).length;
    const items = [
      {
        id: "model",
        label: `${T.iconGap("cube", T.accent)}Model`,
        currentValue: this.model ? `${this.gateway}/${this.model}` : "(none)",
        description: "Pick the model used for replies.",
        submenu: (cur, done) =>
          this.modelPickerComponent((gate, id) => done(`${gate}/${id}`), {
            embedded: true,
            onCancel: () => done(),
          }),
      },
      {
        id: "theme",
        label: `${T.iconGap("paint", T.accent)}Theme`,
        currentValue: this.cfg.settings.theme,
        description: "Color palette — opens a live-preview picker.",
        submenu: (cur, done) =>
          this.themePickerComponent({
            onPick: (name) => done(name),
            onCancel: () => done(),
          }),
      },
      {
        id: "timedThemes",
        label: `${T.iconGap("clock", T.accent)}Timed themes`,
        currentValue:
          this.cfg.settings.timedThemes && this.cfg.settings.timedThemes.enabled
            ? `on · ${this.cfg.settings.timedThemes.bands.length} bands`
            : "off",
        description: "Schedule themes by time of day — dark at night, light in the morning.",
        submenu: (cur, done) => this.timedThemeEditor(done),
      },
      {
        id: "effort",
        label: `${T.iconGap("bolt", T.accent)}Reasoning effort`,
        currentValue: this.effort || "auto",
        values: ["auto", ...this.effortValues()],
        description: "Sent as reasoning_effort where the model supports it.",
      },
      {
        id: "showReasoning",
        label: `${T.iconGap("bulb", T.accent)}Show reasoning`,
        currentValue: this.cfg.settings.showReasoning ? "on" : "off",
        values: ["on", "off"],
        description: "Display the model's thinking trace in the transcript.",
      },
      {
        id: "showPaid",
        label: `${T.iconGap("dollar", T.accent)}Show paid models`,
        currentValue: this.cfg.settings.showPaid ? "on" : "off",
        values: ["off", "on"],
        description: "List every catalog row in the model picker instead of free models only.",
      },
      {
        id: "hideKeyedNoKey",
        label: `${T.iconGap("key", T.accent)}Hide keyed providers without a key`,
        currentValue: this.cfg.settings.hideKeyedNoKey === false ? "off" : "on",
        values: ["on", "off"],
        description: "Omit models from gateways that need an API key you haven't set, so the picker only lists models you can use now.",
      },
      {
        id: "showBanner",
        label: `${T.iconGap("wordmark", T.accent)}ASCII banner`,
        currentValue: this.cfg.settings.showBanner === false ? "off" : "on",
        values: ["on", "off"],
        description: "Show the figlet FreeCode banner on the welcome and new-session screens.",
      },
      {
        id: "icons",
        label: `${T.iconGap("terminal", T.accent)}Icons`,
        currentValue: this.cfg.settings.icons === false ? "off" : "on",
        values: ["on", "off"],
        description: "Nerd Font glyphs; turn off for fonts without them.",
      },
      {
        id: "powerline",
        label: `${T.iconGap("terminal", T.accent)}Powerline glyphs`,
        currentValue: this.cfg.settings.powerline === false ? "off" : "on",
        values: ["on", "off"],
        description: "Segment separators for the header and status bars; independent of Nerd Font icons.",
      },
      {
        id: "powerlineStyle",
        label: `${T.iconGap("terminal", T.accent)}Powerline style`,
        currentValue: this.cfg.settings.powerlineStyle || "angled",
        values: POWERLINE_STYLE_NAMES,
        description: "Separator shape: flat blocks, angled arrows, round, slant, slant-alt, flame, or pixel.",
      },
      {
        id: "powerlineCap",
        label: `${T.iconGap("terminal", T.accent)}Powerline cap`,
        currentValue: this.cfg.settings.powerlineCap || "match",
        values: POWERLINE_CAP_NAMES,
        description: "Right end cap shape; match follows the separator style, flat drops it.",
      },
      {
        id: "maxTokens",
        label: `${T.iconGap("db", T.accent)}Max output tokens`,
        currentValue: this.cfg.settings.maxTokens > 0 ? String(this.cfg.settings.maxTokens) : "auto",
        values: ["auto", "4096", "8192", "16384", "32768"],
        description: "Auto sends the model's own limit (no cap when unknown). Gemini always gets its native cap.",
      },
      {
        id: "generation",
        label: `${T.iconGap("tools", T.accent)}Generation parameters`,
        currentValue: this.generationSummary(),
        description: "Temperature, top P/K, penalties, stop, seed, response format.",
        submenu: (cur, done) => this.generationSettings(done),
      },
      {
        id: "ponytail",
        label: `${T.iconGap("tools", T.accent)}Ponytail mode`,
        currentValue: this.cfg.settings.ponytail || "full",
        values: core.PONYTAIL_LEVELS,
        description: "Lazy senior developer: smallest complete change, no unrequested features.",
      },
      {
        id: "persona",
        label: `${T.iconGap("user", T.accent)}Persona`,
        currentValue: this.cfg.settings.persona || "default",
        values: core.PERSONAS.map((p) => p.id),
        description: "A system-prompt persona layered ahead of your custom instructions.",
      },
      {
        id: "customGlobal",
        label: `${T.iconGap("pencil", T.accent)}Global custom instructions`,
        currentValue: short(this.cfg.settings.customInstructions) || "(none)",
        description: "Appended after the system rules; cannot override them.",
        submenu: (cur, done) =>
          new EditorDialog(this.tui, {
            title: "Global custom instructions",
            initial: this.cfg.settings.customInstructions,
            onSubmit: (text) => {
              this.cfg.settings.customInstructions = text.trim();
              store.saveConfig(this.cfg);
              done(short(this.cfg.settings.customInstructions) || "(none)");
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "customChat",
        label: `${T.iconGap("pencil", T.accent)}Chat custom instructions`,
        currentValue: short(chat && chat.custom) || "(none)",
        description: "Appended for this chat only.",
        submenu: (cur, done) =>
          new EditorDialog(this.tui, {
            title: "Chat custom instructions",
            initial: (chat && chat.custom) || "",
            onSubmit: (text) => {
              if (chat) {
                chat.custom = text.trim();
                this.saveChats();
              }
              done(short(chat && chat.custom) || "(none)");
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "keys",
        label: `${T.iconGap("key", T.accent)}API keys`,
        currentValue: `${setKeysCount} set`,
        description: "Stored in ~/.config/freecode-tui/config.json (0600); env vars also work.",
        submenu: (cur, done) => this.keysSettings(done),
      },
      {
        id: "customBase",
        label: `${T.iconGap("globe", T.accent)}Custom endpoint URL`,
        currentValue: this.cfg.custom.base || "(none)",
        description: "OpenAI-compatible base URL for the Custom gateway.",
        submenu: (cur, done) =>
          new InputDialog({
            title: "Custom endpoint base URL",
            placeholder: "http://127.0.0.1:11434/v1",
            initial: this.cfg.custom.base,
            onSubmit: (v) => {
              this.cfg.custom.base = v.trim().replace(/\/+$/, "");
              store.saveConfig(this.cfg);
              done(this.cfg.custom.base || "(none)");
              this.loadModels(true).catch(() => {});
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "customModels",
        label: `${T.iconGap("cube", T.accent)}Custom endpoint models`,
        currentValue: this.cfg.custom.models.length
          ? short(this.cfg.custom.models.join(", "))
          : "(discover from /models)",
        description: "Comma-separated ids when the endpoint has no /models listing.",
        submenu: (cur, done) =>
          new InputDialog({
            title: "Custom endpoint model ids (comma separated)",
            placeholder: "llama3.2, qwen3",
            initial: this.cfg.custom.models.join(", "),
            onSubmit: (v) => {
              this.cfg.custom.models = v.split(",").map((s) => s.trim()).filter(Boolean);
              store.saveConfig(this.cfg);
              done(short(this.cfg.custom.models.join(", ")) || "(discover from /models)");
              this.loadModels(true).catch(() => {});
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "githubToken",
        label: `${T.iconGap("github", T.accent)}GitHub MCP token`,
        currentValue: maskToken(this.cfg.github.token),
        description: "PAT for api.githubcopilot.com/mcp/ — sent only to GitHub, never to chats or exports.",
        submenu: (cur, done) =>
          new InputDialog({
            title: "GitHub MCP token",
            placeholder: "github_pat_… or ghp_…",
            onSubmit: (v) => {
              this.cfg.github.token = v.trim();
              githubMcp.ghSetToken(this.cfg.github.token);
              store.saveConfig(this.cfg);
              done(maskToken(this.cfg.github.token));
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "githubReadonly",
        label: `${T.iconGap("github", T.accent)}GitHub MCP read-only`,
        currentValue: this.cfg.github.readonly ? "on" : "off",
        values: ["on", "off"],
        description: "Keeps GitHub tools read-only (X-MCP-Readonly).",
      },
      {
        id: "plan",
        label: `${T.iconGap("pencil", T.accent)}Plan mode`,
        currentValue: this.cfg.settings.plan ? "on" : "off",
        values: ["off", "on"],
        description: "Read-only planning: hides edit_file, write_file and run_command and asks for a plan first.",
      },
      {
        id: "autoEdits",
        label: `${T.iconGap("pencil", T.accent)}Auto-approve edits`,
        currentValue: this.cfg.settings.autoEdits ? "on" : "off",
        values: ["off", "on"],
        description: "Apply edit_file/write_file without a confirmation dialog; run_command still asks.",
      },
      {
        id: "safeCommands",
        label: `${T.iconGap("check", T.ok)}Safe commands`,
        currentValue: this.cfg.settings.safeCommands === false ? "off" : "on",
        values: ["on", "off"],
        description: "Auto-run read-only commands: ls, cat, git status/diff/log, grep/rg, version checks.",
      },
      {
        id: "autoCompact",
        label: `${T.iconGap("refresh", T.accent)}Auto-compact`,
        currentValue: this.cfg.settings.autoCompact === false ? "off" : "on",
        values: ["on", "off"],
        description: "Summarize older turns automatically when context gets full.",
      },
      {
        id: "yolo",
        label: `${T.iconGap("warn", T.warn)}YOLO mode`,
        currentValue: this.cfg.settings.yolo ? "on" : "off",
        values: ["off", "on"],
        description: "Auto-approve every tool call (commands, edits, writes) without confirmation. Dangerous.",
      },
      {
        id: "refresh",
        label: `${T.iconGap("refresh", T.accent)}Refresh model catalogs`,
        currentValue: "press Enter",
        values: ["now"],
        description: "Refetch every gateway's /models and the models.dev index.",
      },
    ];
    const settings = new SettingsList(
      items,
      this.maxListRows(),
      settingsListTheme(),
      (id, value) => this.onSettingChanged(id, value),
      () => this.closeOverlay()
    );
    this._settingsList = settings;
    this.showOverlay(settings);
  }

  keysSettings(parentDone) {
    const items = [];
    for (const id of core.GATEWAY_ORDER) {
      const gw = core.GATEWAYS[id];
      if (!gw || !gw.keyed) continue;
      items.push({
        id: gw.id,
        label: `${T.iconGap(gw.id === "nvidia" ? "cube" : gw.id === "custom" ? "globe" : "key", T.accent)}${gw.name}`,
        currentValue: maskToken(this.keys[gw.id]),
        description: (gw.note || "") + (gw.keyUrl ? " — " + gw.keyUrl : ""),
        submenu: (cur, done) =>
          new InputDialog({
            title: `${gw.name} API key` + (gw.keyUrl ? " — " + gw.keyUrl : ""),
            placeholder: "paste key · empty clears",
            onSubmit: (v) => {
              this.setKey(gw.id, v);
              done(maskToken(this.keys[gw.id]));
            },
            onCancel: () => done(),
          }),
      });
    }
    const list = new SettingsList(
      items,
      this.maxListRows(),
      settingsListTheme(),
      () => {},
      () => parentDone(),
      { enableSearch: true }
    );
    return list;
  }

  generationSummary() {
    const g = this.cfg.settings.generation || {};
    const set = (v) => v !== null && v !== undefined;
    let n = 0;
    for (const k of ["temperature", "topP", "topK", "frequencyPenalty", "presencePenalty", "repeatPenalty", "seed"]) {
      if (set(g[k])) n++;
    }
    if (String(g.stop || "").trim()) n++;
    if (g.responseFormat === "json") n++;
    return n ? `${n} set` : "default";
  }

  // Nested settings list for the opt-in sampling parameters. Every change runs
  // the list's onChange, which also refreshes the parent "Generation parameters"
  // summary, so the hint stays live while the submenu is open.
  generationSettings(parentDone) {
    const g = this.cfg.settings.generation;
    const save = () => store.saveConfig(this.cfg);
    const showNum = (v) => (v === null || v === undefined ? "default" : String(v));
    const numItem = (id, label, desc, placeholder) => ({
      id,
      label,
      currentValue: showNum(g[id]),
      description: desc,
      submenu: (cur, done) =>
        new InputDialog({
          title: label,
          placeholder,
          initial: g[id] === null || g[id] === undefined ? "" : String(g[id]),
          hint: "Enter save · empty = default · Esc cancel",
          onSubmit: (v) => {
            const t = v.trim();
            const n = t === "" ? null : Number(t);
            g[id] = n !== null && Number.isFinite(n) ? n : null;
            save();
            done(showNum(g[id]));
          },
          onCancel: () => done(),
        }),
    });
    const items = [
      numItem("temperature", "Temperature", "Sampling temperature, 0–2. Higher = more random.", "e.g. 0.7"),
      numItem("topP", "Top P", "Nucleus sampling, 0–1.", "e.g. 0.9"),
      numItem("topK", "Top K", "Sample from the top K tokens (local servers).", "e.g. 40"),
      numItem("frequencyPenalty", "Frequency penalty", "−2 to 2. Penalizes tokens by how often they appeared.", "e.g. 0.5"),
      numItem("presencePenalty", "Presence penalty", "−2 to 2. Penalizes tokens already present.", "e.g. 0.5"),
      numItem("repeatPenalty", "Repeat penalty", "1 = off; ~1.05–1.15 reduces repetition (local servers).", "e.g. 1.1"),
      numItem("seed", "Seed", "Integer seed for reproducible output.", "e.g. 42"),
      {
        id: "stop",
        label: "Stop sequences",
        currentValue: String(g.stop || "").trim() || "default",
        description: "Comma-separated; generation halts at the first (max 4).",
        submenu: (cur, done) =>
          new InputDialog({
            title: "Stop sequences (comma-separated)",
            placeholder: "e.g. ###, END",
            initial: String(g.stop || ""),
            hint: "Enter save · empty = default · Esc cancel",
            onSubmit: (v) => {
              g.stop = v.trim();
              save();
              done(g.stop || "default");
            },
            onCancel: () => done(),
          }),
      },
      {
        id: "responseFormat",
        label: "Response format",
        currentValue: g.responseFormat === "json" ? "json" : "text",
        values: ["text", "json"],
        description: "json asks the model to return a JSON object (opt-in).",
      },
    ];
    const list = new SettingsList(
      items,
      this.maxListRows(),
      settingsListTheme(),
      (id, value) => {
        if (id === "responseFormat") {
          g.responseFormat = value === "json" ? "json" : "text";
          save();
        }
        if (this._settingsList) {
          this._settingsList.updateValue("generation", this.generationSummary());
          this.tui.requestRender();
        }
      },
      () => parentDone(),
      { enableSearch: true }
    );
    return list;
  }

  onSettingChanged(id, value) {
    switch (id) {
      case "theme":
        if (THEME_NAMES.includes(value)) {
          applyTheme(value);
          this.cfg.settings.theme = value;
          store.saveConfig(this.cfg);
          this.invalidateAll();
        }
        break;
      case "effort":
        this.effort = value === "auto" ? "" : value;
        this.cfg.settings.effort = this.effort;
        store.saveConfig(this.cfg);
        break;
      case "showReasoning":
        this.cfg.settings.showReasoning = value === "on";
        store.saveConfig(this.cfg);
        for (const v of this.views.values()) v.setShowReasoning(this.cfg.settings.showReasoning);
        break;
      case "showPaid":
        this.cfg.settings.showPaid = value === "on";
        store.saveConfig(this.cfg);
        this.applyModels();
        break;
      case "hideKeyedNoKey":
        this.cfg.settings.hideKeyedNoKey = value !== "off";
        store.saveConfig(this.cfg);
        break;
      case "showBanner":
        this.cfg.settings.showBanner = value === "on";
        store.saveConfig(this.cfg);
        if (this.welcomeView) this.welcomeView.setShowBanner(this.cfg.settings.showBanner);
        break;
      case "icons":
        this.cfg.settings.icons = value !== "off";
        setIcons(this.cfg.settings.icons);
        store.saveConfig(this.cfg);
        this.invalidateAll();
        break;
      case "powerline":
        this.cfg.settings.powerline = value !== "off";
        setPowerline(this.cfg.settings.powerline);
        store.saveConfig(this.cfg);
        this.invalidateAll();
        break;
      case "powerlineStyle":
        this.applyPowerlineStyle(value);
        break;
      case "powerlineCap":
        this.applyPowerlineCap(value);
        break;
      case "yolo":
        this.applyYolo(value === "on");
        break;
      case "plan":
        this.applyPlan(value === "on");
        break;
      case "autoEdits":
        this.applyAutoEdits(value === "on");
        break;
      case "safeCommands":
        this.applySafe(value === "on");
        break;
      case "autoCompact":
        this.applyAutoCompact(value === "on");
        break;
      case "maxTokens":
        this.cfg.settings.maxTokens = value === "auto" ? 0 : Number(value) || 0;
        store.saveConfig(this.cfg);
        break;
      case "ponytail":
        this.cfg.settings.ponytail = core.PONYTAIL_LEVELS.includes(value) ? value : "full";
        store.saveConfig(this.cfg);
        break;
      case "persona":
        this.cfg.settings.persona = value;
        store.saveConfig(this.cfg);
        break;
      case "githubReadonly":
        this.cfg.github.readonly = value === "on";
        githubMcp.ghSetReadonly(this.cfg.github.readonly);
        store.saveConfig(this.cfg);
        break;
      case "refresh":
        this.loadModels(true).catch(() => {});
        break;
      default:
        break;
    }
    this.refreshAll();
  }

  // ── pickers ─────────────────────────────────────────────────────────────

  modelPickerComponent(onPicked, { embedded = false, onCancel = null } = {}) {
    const rows = this.pickerModels();
    if (!rows.length) {
      return new Text("Models are still loading — try again in a moment, or /refresh.", 1, 1);
    }
    const showPaid = this.cfg.settings.showPaid === true;
    // A gateway only gets a "$" marker when it actually mixes free and paid
    // rows. Exclusive bring-your-own-key gateways (NVIDIA NIM, SambaNova,
    // Custom) have no free flag at all, so their models show a key, not "$" —
    // a "$" there read as "paid" on models that are free to call with a key.
    const gateHasFree = {};
    for (const m of this.models) if (m.free) gateHasFree[m.gate] = true;
    const priceIcon = (m) =>
      m.free
        ? T.iconGap("star", T.ok)
        : m.gate === "custom"
          ? T.iconGap("globe", T.accent) // custom OpenAI-compatible endpoint, key optional
          : gateHasFree[m.gate]
            ? T.iconGap("dollar", T.muted)
            : T.iconGap("key", T.accent);
    const getItems = (q) => {
      const needle = q.trim().toLowerCase();
      let out = rows;
      if (needle) {
        const terms = needle.split(/\s+/).filter(Boolean);
        out = rows.filter((m) => {
          const hay = `${m.gate}/${m.id} ${m.free ? "free" : ""} ${(m.caps || []).join(" ")}`.toLowerCase();
          return terms.every((t) => hay.includes(t));
        });
      }
      return out.slice(0, 500).map((m) => ({
        value: `${m.gate}\u0000${m.id}`,
        label: `${priceIcon(m)}${m.gate}/${m.id}`,
        description: [
          m.free ? "free" : "",
          m.ctx ? fmtK(m.ctx) + " ctx" : "",
          (m.caps || []).join(","),
        ]
          .filter(Boolean)
          .join(" · "),
      }));
    };
    return new SearchPicker({
      title: showPaid
        ? "Models — all models (paid included) · type to filter"
        : "Models — free models · type to filter (Settings → Show paid models lists all)",
      hint: "↑↓ choose · Enter select · Esc cancel",
      getItems,
      maxVisible: this.maxListRows(),
      layout: { minPrimaryColumnWidth: 30, maxPrimaryColumnWidth: 60 },
      onSelect: (item) => {
        const [gate, id] = String(item.value).split("\u0000");
        if (!embedded) this.closeOverlay();
        this.selectModel(gate, id);
        onPicked?.(gate, id);
      },
      onCancel: () => {
        if (!embedded) this.closeOverlay();
        onCancel?.();
      },
    });
  }

  openModelPicker() {
    if (this.tui.hasOverlay()) return;
    if (!this.pickerModels().length) {
      if (!this.models.length) {
        this.notify("Models are still loading — try again in a moment or /refresh.", "warn");
      } else {
        this.notify("No free models are listed right now — /refresh, or enable Settings → Show paid models.", "warn", 6000);
      }
      return;
    }
    const picker = this.modelPickerComponent();
    this.showOverlay(picker);
  }

  openFindInChat() {
    if (this.tui.hasOverlay()) return;
    const chat = this.currentChat(false);
    const msgs = (chat && chat.messages) || [];
    const searchable = msgs.filter((m) => String(m.content || "").trim());
    if (!searchable.length) {
      this.notify("Nothing to search in this session yet.", "info", 2000);
      return;
    }
    const picker = new SearchPicker({
      title: "Find in this session — type to filter",
      hint: "↑↓ choose · Enter view · Esc cancel",
      getItems: (q) => {
        const needle = q.trim().toLowerCase();
        const out = [];
        for (const m of searchable) {
          const text = String(m.content || "");
          const low = text.toLowerCase();
          const pos = needle ? low.indexOf(needle) : 0;
          if (needle && pos < 0) continue;
          const start = Math.max(0, pos - 20);
          const snip = text.slice(start, start + 70).replace(/\s+/g, " ").trim();
          const who = m.role === "user" ? T.iconGap("user", T.user) + "You" : T.iconGap("robot", T.assistant) + "FreeCode";
          out.push({
            value: String(msgs.indexOf(m)),
            label: who + T.muted(" · " + fmtClock(m.ts)),
            description: snip || "(empty)",
          });
        }
        return out.slice(-300);
      },
      maxVisible: this.maxListRows(),
      layout: { minPrimaryColumnWidth: 24, maxPrimaryColumnWidth: 40 },
      onSelect: (item) => {
        const msg = msgs[Number(item.value)];
        this.closeOverlay();
        if (msg) this.showOverlay(new MessagePeek(msg, () => this.closeOverlay()));
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  copyMessage(arg = "") {
    const chat = this.currentChat(false);
    const msg = selectMessageForCopy(chat ? chat.messages : [], arg);
    if (!msg) {
      this.notify("Nothing to copy — /copy [last|user|N].", "warn", 3500);
      return;
    }
    const text = String(msg.content || "").trim();
    if (!text) {
      this.notify("That message has no text to copy.", "warn", 2500);
      return;
    }
    if (copyTextToClipboard(text)) {
      this.notify(`Copied ${msg.role === "user" ? "your message" : "the reply"} (${text.length} chars).`, "ok", 2500);
    } else {
      this.notify("No clipboard helper found (termux-clipboard-set / pbcopy / wl-copy / xclip).", "err", 5000);
    }
  }

  openChatsPicker() {
    if (this.tui.hasOverlay()) return;
    const sorted = () =>
      [...this.chats].sort(
        (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updated || 0) - (a.updated || 0)
      );
    const getItems = (q) => {
      const needle = q.trim();
      const out = [];
      for (const c of sorted()) {
        let hit = null;
        if (needle) {
          hit = core.chatSearch(c, needle);
          if (!hit) continue;
        }
        const draft = this.drafts[c.id] ? " · draft" : "";
        out.push({
          value: c.id,
          label: `${c.pinned ? T.iconGap("star", T.warn) : T.iconGap("comments", T.accent)}${c.title}${c.secret ? " (temporary)" : ""}`,
          description: `${(c.messages || []).length} msgs${draft}${hit ? ` · ${hit.hits} hits: ${short(hit.snippet)}` : ""}`,
        });
      }
      return out.slice(0, 300);
    };
    const picker = new SearchPicker({
      title: "Sessions — type to search titles and messages",
      hint: "↑↓ choose · Enter open · Esc cancel",
      getItems,
      maxVisible: this.maxListRows(),
      layout: { minPrimaryColumnWidth: 28, maxPrimaryColumnWidth: 48 },
      onSelect: (item) => {
        this.closeOverlay();
        this.switchChat(item.value);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  openEffortPicker() {
    if (this.tui.hasOverlay()) return;
    const values = ["auto", ...this.effortValues()];
    const picker = new SearchPicker({
      title: "Reasoning effort",
      hint: "↑↓ choose · Enter select · Esc cancel",
      getItems: (q) => {
        const needle = q.trim().toLowerCase();
        return values
          .filter((v) => !needle || v.includes(needle))
          .map((v) => ({
            value: v,
            label: v,
            description: v === "auto" ? "Model default" : "",
          }));
      },
      maxVisible: this.maxListRows(),
      onSelect: (item) => {
        this.effort = item.value === "auto" ? "" : item.value;
        this.cfg.settings.effort = this.effort;
        store.saveConfig(this.cfg);
        this.closeOverlay();
        this.notify(`Reasoning effort: ${item.value}`);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  openSuggestions() {
    if (this.tui.hasOverlay()) return;
    const github = !!this.cfg.github.token;
    const pool = SUGGESTION_POOL.filter((s) => s.cat !== "github" || github);
    const picker = new SearchPicker({
      title: "Starter prompts",
      hint: "↑↓ choose · Enter fill composer · Esc cancel",
      getItems: (q) => {
        const needle = q.trim().toLowerCase();
        return pool
          .map((s, i) => ({ s, i }))
          .filter(({ s }) => !needle || `${s.label} ${s.prompt} ${s.cat}`.toLowerCase().includes(needle))
          .map(({ s, i }) => ({ value: String(i), label: s.label, description: s.cat }));
      },
      maxVisible: this.maxListRows(),
      layout: { minPrimaryColumnWidth: 28, maxPrimaryColumnWidth: 52 },
      onSelect: (item) => {
        this.closeOverlay();
        const s = pool[Number(item.value)];
        if (!s) return;
        this.editor.setText(s.prompt);
        this.tui.setFocus(this.editor);
        this.send(s.prompt).catch(() => {});
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  openPalette() {
    if (this.tui.hasOverlay()) return;
    const acts = this.paletteActions();
    const picker = new SearchPicker({
      title: "Command palette",
      hint: "↑↓ choose · Enter run · Esc cancel",
      getItems: (q) => {
        const needle = q.trim().toLowerCase();
        return acts
          .map((a, i) => ({ a, i }))
          .filter(({ a }) => !needle || (`${a.label} ${a.description}`).toLowerCase().includes(needle))
          .map(({ a, i }) => ({
            value: String(i),
            label: `${T.iconGap(a.icon, T.accent)}${a.label}`,
            description: a.description,
          }));
      },
      maxVisible: this.maxListRows(),
      layout: { minPrimaryColumnWidth: 24, maxPrimaryColumnWidth: 44 },
      onSelect: (item) => {
        this.closeOverlay();
        const act = acts[Number(item.value)];
        if (act) act.run();
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  paletteActions() {
    const acts = [
      ["plus", "New session", "Start a fresh coding session", () => this.newChat(false)],
      ["comments", "New temporary session", "Never saved to disk", () => this.newChat(true)],
      ["pencil", "Toggle plan mode", "Read-only planning; disables edits and shell tools", () => this.applyPlan(!this.cfg.settings.plan)],
      ["check", "Toggle safe commands", "Auto-run read-only commands without confirmation", () => this.applySafe(this.cfg.settings.safeCommands === false)],
      ["route", "Toggle auto-route to model", "Auto-pick a model when the saved one is unavailable", () => this.applyAutoRouteModel(!this.cfg.settings.autoRouteModel)],
      ["pencil", "Toggle auto-approve edits", "Apply file edits without confirmation", () => this.applyAutoEdits(!this.cfg.settings.autoEdits)],
      ["terminal", "Run tests", "Detect and run the project's test command", () => this.runCommand("/test")],
      ["search", "Review current diff", "Ask the model for a prioritized code review", () => this.runCommand("/review")],
      ["warn", "Security review", "Ask the model to audit the diff for vulnerabilities", () => this.runCommand("/security-review")],
      ["pencil", "Initialize AGENTS.md", "Create or edit project instructions", () => this.runCommand("/init")],
      ["branch", "Git status", "Branch, upstream and working-tree changes", () => this.runCommand("/status")],
      ["search", "View git diff", "Open the current diff", () => this.runCommand("/diff")],
      ["pencil", "File changes", "List the agent's file edits this run", () => this.runCommand("/changes")],
      ["undo", "Rewind last file edit", "Undo the last agent edit/write", () => this.runCommand("/rewind")],
      ["terminal", "Open PTY terminal", "Interactive shell in this workspace (/term)", () => this.openTerminal()],
      ["info", "Doctor", "Diagnose workspace, git, model and tools", () => this.runCommand("/doctor")],
      ["info", "Context usage", "Show context, tools and permission modes", () => this.runCommand("/context")],
      ["cube", "Models…", "Pick a model (Ctrl+K)", () => this.openModelPicker()],
      ["bulb", "Starter prompts…", "Pick a ready-made coding task (Ctrl+O)", () => this.openSuggestions()],
      ["comments", "Sessions…", "Search and open saved sessions (Ctrl+L)", () => this.openChatsPicker()],
      ["search", "Find in this session…", "Search the messages in the open session (Ctrl+F)", () => this.openFindInChat()],
      ["copy", "Copy last reply", "Put the latest assistant reply on the clipboard", () => this.copyMessage("")],
      ["copy", "Copy last message", "Copy the newest message in this session", () => this.copyMessage("1")],
      ["cog", "Settings…", "Keys, theme, instructions, GitHub MCP (Ctrl+S)", () => this.openSettings()],
      ["attach", "Attach file…", "Stage an image, text file or PDF for the next message", () => this.promptAttach()],
      ["trash", "Detach files", "Drop staged attachments", () => {
        this.pendingFiles = [];
        this.notify("Attachments cleared.");
      }],
      ["bolt", "Reasoning effort…", "Auto or a model-specific level (Ctrl+E)", () => this.openEffortPicker()],
      ["terminal", "Show workspace root", workspaceRoot(), () => this.runCommand("/pwd")],
      ["bulb", "Toggle reasoning display", "Show or hide the thinking trace", () => this.toggleReasoning()],
      ["paint", "Choose theme…", `Current: ${this.cfg.settings.theme} — live preview`, () => this.openThemePicker()],
      ["refresh", "Regenerate last reply", "Re-run the last user message (Ctrl+R)", () => this.regenerateLast()],
      ["pencil", "Edit last message", "Put the last user message back in the composer", () => this.editLast()],
      ["trash", "Delete last turn", "Remove the last user turn and its reply", () => this.deleteLast()],
      ["pencil", "Rename session…", "Set this session's title", () => this.promptRename()],
      ["star", "Pin / unpin session", "Pinned sessions sort first", () => this.togglePin()],
      ["copy", "Duplicate session", "Fork a copy of this session", () => this.forkChat()],
      ["bulb", "Prompt library…", "Reuse saved prompts (/prompts)", () => this.openPromptPicker()],
      ["copy", "Save composer as prompt…", "Reuse the current composer text later", () => this.promptSaveName()],
      ["trash", "Delete session…", "Remove this session (undo from the palette)", () => this.confirmDeleteChat()],
      ["trash", "Clear all saved sessions…", "Delete every saved session (temporary ones stay)", () => this.confirmClearAllChats()],
      ["download", "Export session as Markdown", "Write a .md file", () => this.exportChat("md")],
      ["download", "Export session as JSON", "Write a .json file", () => this.exportChat("json")],
      ["download", "Export session as text", "Write a .txt file", () => this.exportChat("txt")],
      ["upload", "Import session JSON…", "Load a FreeChat/FreeCode export", () => this.promptImport()],
      ["refresh", "Refresh model catalogs", "Refetch /models and models.dev", () => this.loadModels(true)],
    ];
    if (this.lastDeleted) {
      acts.push(["undo", "Undo last delete", "Restore the last deleted messages", () => this.undoLastDelete()]);
    }
    if (this.deletedChat) {
      acts.push([
        "undo",
        "Undo delete chat",
        `Restore "${this.deletedChat.chat.title}"`,
        () => this.undoDeleteChat(),
      ]);
    }
    acts.push(["info", "Help", "Keys and slash commands", () => this.openHelp()]);
    acts.push(["power", "Quit", "Exit FreeCode TUI", () => this.quit()]);
    return acts.map(([icon, label, description, run]) => ({ icon, label, description, run }));
  }

  openHelp() {
    if (this.tui.hasOverlay()) return;
    const dlg = new HelpDialog(() => this.closeOverlay());
    this.showOverlay(dlg);
  }

  // ── global keys ─────────────────────────────────────────────────────────

  onGlobalKey(data) {
    if (matchesKey(data, "ctrl+c")) {
      // With an overlay open (settings, pickers, dialogs), Ctrl+C closes it
      // instead of aborting the running model or quitting the app.
      if (this.tui.hasOverlay()) {
        // A pending tool approval must settle immediately instead of waiting
        // for its 30s timeout and then closing whatever overlay is open now.
        if (typeof this._approvalFinish === "function") this._approvalFinish(false);
        else this.closeOverlay();
        return { consume: true };
      }
      if (this.streaming) {
        this.stopStream();
      } else {
        this.quit();
      }
      return { consume: true };
    }
    if (this.tui.hasOverlay()) return undefined;
    if (matchesKey(data, "ctrl+d")) {
      if (!this.editor.getText().trim()) {
        this.quit();
        return { consume: true };
      }
      return undefined;
    }
    if (matchesKey(data, "ctrl+k")) {
      this.openModelPicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+l")) {
      this.openChatsPicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+f")) {
      this.openFindInChat();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+p")) {
      this.openPalette();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+s")) {
      this.openSettings();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+e")) {
      this.openEffortPicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+o")) {
      this.openSuggestions();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+t")) {
      this.openThemePicker();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+r")) {
      this.regenerateLast();
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+b")) {
      this.toggleSidebar();
      return { consume: true };
    }
    if (matchesKey(data, "escape") && this.streaming) {
      this.stopStream();
      return { consume: true };
    }
    return undefined;
  }

  quit() {
    this.flushDrafts();
    clearTimeout(this.statusTimer);
    clearTimeout(this.draftTimer);
    this.stopWorkTimer();
    this.stopTerminalTimer();
    if (this.terminalSession) {
      try {
        this.terminalSession.kill();
      } catch {
        /* already gone */
      }
      this.terminalSession = null;
    }
    // Never persist a half-finished stream: the completion paths never run
    // because quit() exits the process.
    this.interruptStreamingMessages();
    try {
      this.saveChats();
    } catch {
      /* ignore */
    }
    const saved = this.chats.filter((c) => !c.secret).length;
    try {
      // preserveScreen restores the pre-TUI screen instead of re-printing the
      // last frame (header/status bar) into the scrollback on exit.
      this.tui.stop({ preserveScreen: true });
    } catch {
      /* ignore */
    }
    // A short farewell on the restored screen, like the AI CLIs.
    const chats = saved ? `${saved} chat${saved === 1 ? "" : "s"} saved` : "no chats to save";
    const mins = Math.max(1, Math.round((Date.now() - this.sessionStart) / 60000));
    const session = this.sessionTurns ? `${this.sessionTurns} message${this.sessionTurns === 1 ? "" : "s"} in ${mins}m` : `${mins}m`;
    const art = EXIT_ART.map((l) => T.accent(l)).join("\n");
    process.stdout.write(`\n${art}\n\n${pickGoodbye()}  ${session} · ${chats} — reopen and press Ctrl+L to continue.\n`);
    process.exit(0);
  }

  // ── drafts ──────────────────────────────────────────────────────────────

  onEditorChange(text) {
    const chat = this.currentChat(false);
    if (!chat) return;
    if (text && text.trim()) this.drafts[chat.id] = text;
    else delete this.drafts[chat.id];
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => {
      try {
        store.saveDrafts(this.drafts, this.chats);
      } catch {
        /* ignore */
      }
    }, 500);
  }

  flushDrafts() {
    clearTimeout(this.draftTimer);
    try {
      store.saveDrafts(this.drafts, this.chats);
    } catch {
      /* ignore */
    }
  }

  // ── chats ───────────────────────────────────────────────────────────────

  syncStreamState() {
    const live = this.streams.get(this.activeId) || null;
    this.streaming = !!live;
    this.streamStart = live ? live.start : 0;
    this.abort = live ? live.abort : null;
  }

  newChat(secret = false) {
    const c = store.newChat(secret, this.model);
    this.chats.unshift(c);
    this.activeId = c.id;
    this.syncStreamState();
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText("");
    this.refreshAll();
    this.notify(secret ? "Temporary session — never saved to disk." : "New session.", "info", 1800);
  }

  switchChat(id) {
    const c = this.chats.find((x) => x.id === id);
    if (!c) return;
    this.flushDrafts();
    this.activeId = id;
    this.syncStreamState();
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText(this.drafts[id] || "");
    this.refreshAll();
    this.notify(`Opened: ${c.title}`, "info", 1500);
  }

  renameChat(title) {
    const chat = this.currentChat(false);
    if (!chat) return;
    const next = String(title || "").trim().slice(0, 80);
    if (!next) return;
    chat.title = next;
    chat.updated = Date.now();
    this.saveChats();
    this.refreshAll();
    this.notify("Chat renamed.", "info", 1500);
  }

  togglePin() {
    const chat = this.currentChat(false);
    if (!chat) return;
    chat.pinned = !chat.pinned;
    this.saveChats();
    this.notify(chat.pinned ? "Chat pinned." : "Chat unpinned.", "info", 1500);
  }

  forkChat() {
    const chat = this.currentChat(false);
    if (!chat) return;
    if (this.streaming) {
      this.notify("Still streaming — Esc stops the reply.", "warn");
      return;
    }
    const now = Date.now();
    const fork = core.forkChat(
      chat,
      chat.messages.length - 1,
      "c" + now.toString(36),
      now,
      this.model || chat.model || ""
    );
    this.chats.unshift(fork);
    this.activeId = fork.id;
    this.syncStreamState();
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText(this.drafts[fork.id] || "");
    this.refreshAll();
    this.notify("Duplicated chat.", "info", 1800);
  }

  confirmDeleteChat() {
    const chat = this.currentChat(false);
    if (!chat) return;
    const dlg = new ConfirmDialog({
      title: `Delete chat "${chat.title}"?`,
      body: `${(chat.messages || []).length} message(s) will be removed. Undo is available from the palette.`,
      onYes: () => {
        this.closeOverlay();
        this.deleteChat(chat);
      },
      onNo: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  deleteChat(chat) {
    if (this.streaming) {
      this.notify("Still streaming — stop the reply first.", "warn");
      return;
    }
    const idx = this.chats.indexOf(chat);
    if (idx < 0) return;
    this.chats.splice(idx, 1);
    delete this.drafts[chat.id];
    this.deletedChat = { chat, index: idx };
    const next = this.chats.find((c) => !c.secret) || this.chats[0];
    if (next) {
      this.activeId = next.id;
    } else {
      this.activeId = "";
      this.ensureChat();
    }
    this.saveChats();
    this.flushDrafts();
    this.rebuildTranscript();
    this.editor.setText(this.drafts[this.activeId] || "");
    this.refreshAll();
    this.notify(`Deleted "${chat.title}". Undo from the palette.`, "warn", 5000);
  }

  confirmClearAllChats() {
    const saved = this.chats.filter((c) => !c.secret);
    if (!saved.length) {
      this.notify("No saved chats to clear.", "info", 2000);
      return;
    }
    const dlg = new ConfirmDialog({
      title: "Clear all saved chats?",
      body: `${saved.length} saved session${saved.length === 1 ? "" : "s"} will be permanently deleted. Temporary sessions in this run stay. This cannot be undone.`,
      onYes: () => {
        this.closeOverlay();
        this.fireClearAllChats();
      },
      onNo: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  // Play the burn-down over the saved chat titles, then actually clear.
  fireClearAllChats() {
    const saved = this.chats.filter((c) => !c.secret);
    if (!saved.length) {
      this.clearAllChats();
      return;
    }
    if (this.streaming) {
      this.notify("Still streaming — stop the reply first.", "warn");
      return;
    }
    const titles = saved.map((c) => c.title || "Chat");
    const ms = 1600 + Math.min(titles.length * 60, 600);
    const burn = new FireBurn(this.tui, {
      titles,
      ms,
      onDone: () => {
        this.closeOverlay();
        this.clearAllChats();
      },
    });
    this.showOverlay(burn.container);
  }

  clearAllChats() {
    if (this.streaming) {
      this.notify("Still streaming — stop the reply first.", "warn");
      return;
    }
    const kept = this.chats.filter((c) => c.secret);
    this.chats = kept;
    // Drafts of the deleted chats go with them; secret chats keep theirs.
    for (const id of Object.keys(this.drafts)) {
      if (!kept.some((c) => c.id === id)) delete this.drafts[id];
    }
    this.deletedChat = null;
    this.lastDeleted = null;
    if (kept.length) {
      this.activeId = kept[0].id;
    } else {
      this.activeId = "";
      this.ensureChat();
    }
    this.saveChats();
    this.flushDrafts();
    this.rebuildTranscript();
    this.editor.setText(this.drafts[this.activeId] || "");
    this.refreshAll();
    this.notify("All saved sessions cleared. Temporary sessions untouched.", "info", 3000);
  }

  undoDeleteChat() {
    if (!this.deletedChat) return;
    const { chat, index } = this.deletedChat;
    this.chats.splice(Math.min(index, this.chats.length), 0, chat);
    this.deletedChat = null;
    this.activeId = chat.id;
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText(this.drafts[chat.id] || "");
    this.refreshAll();
    this.notify(`Restored "${chat.title}".`, "ok", 2500);
  }

  undoLastDelete() {
    if (!this.lastDeleted) return;
    const { chat, index, messages } = this.lastDeleted;
    this.lastDeleted = null;
    if (this.chats.includes(chat)) {
      // Insert at the recorded position instead of truncating: messages added
      // after the delete must survive an undo.
      chat.messages = chat.messages || [];
      chat.messages.splice(Math.min(index, chat.messages.length), 0, ...messages);
      this.saveChats();
      if (chat.id === this.activeId) this.rebuildTranscript();
      this.refreshAll();
      this.notify("Restored deleted messages.", "ok", 2500);
    }
  }

  undoCommand() {
    if (this.lastDeleted) this.undoLastDelete();
    else if (this.deletedChat) this.undoDeleteChat();
    else this.notify("Nothing to undo.", "info", 1500);
  }

  // ── attachments ─────────────────────────────────────────────────────────

  attachFile(p) {
    const file = expandHome(p);
    if (!file) {
      this.notify("Usage: /attach <path>", "warn");
      return;
    }
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      this.notify(`No such file: ${file}`, "error");
      return;
    }
    if (!stat.isFile()) {
      this.notify(`${file} is not a file.`, "error");
      return;
    }
    if (stat.size > MAX_FILE) {
      this.notify(`File is too large (max ${Math.round(MAX_FILE / 1048576)} MB).`, "error");
      return;
    }
    const name = path.basename(file);
    const ext = path.extname(file).toLowerCase();
    try {
      if (IMAGE_EXT.has(ext)) {
        const mime = IMAGE_MIME[ext];
        const dataUrl = `data:${mime};base64,` + fs.readFileSync(file).toString("base64");
        this.pendingFiles.push({ name, kind: "image", dataUrl, thumbDataUrl: dataUrl });
        this.notify(`Attached image: ${name}`);
      } else if (ext === ".pdf") {
        const r = spawnSync("pdftotext", [file, "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        if (r.error) {
          this.notify("pdftotext is not available — install poppler to attach PDFs.", "error");
          return;
        }
        if (r.status !== 0) {
          const err = String(r.stderr || "").trim().slice(0, 160) || "pdftotext failed";
          this.notify(`Could not read PDF: ${err}`, "error");
          return;
        }
        const text = String(r.stdout || "").trim();
        if (!text) {
          this.notify("No text layer in this PDF — scanned PDFs need OCR.", "warn");
          return;
        }
        this.pendingFiles.push({ name, kind: "text", text: text.slice(0, MAX_TEXT) });
        this.notify(`Attached PDF text (${text.length} chars): ${name}`);
      } else {
        const buf = fs.readFileSync(file);
        if (buf.subarray(0, 1024).includes(0)) {
          this.notify(`${name} looks binary — attach images, text files or PDFs.`, "error");
          return;
        }
        const text = buf.toString("utf8").slice(0, MAX_TEXT);
        this.pendingFiles.push({ name, kind: "text", text });
        this.notify(`Attached text (${text.length} chars): ${name}`);
      }
    } catch (err) {
      this.notify(`Could not attach ${name}: ${err && err.message ? err.message : err}`, "error");
      return;
    }
    this.refreshAll();
  }

  promptAttach() {
    const dlg = new InputDialog({
      title: "Attach a file (image, text, or PDF)",
      placeholder: "/path/to/file or ~/file",
      hint: "Enter attach · Esc cancel",
      onSubmit: (v) => {
        this.closeOverlay();
        this.attachFile(v);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  // ── commands ────────────────────────────────────────────────────────────

  async onSubmit(text) {
    if (this.streaming && !String(text || "").startsWith("/")) {
      this.notify("Still streaming — Esc stops the reply.", "warn");
      return;
    }
    const value = String(text || "").trim();
    if (value) this.editor.addToHistory?.(value);
    if (value.startsWith("!")) {
      this.openTerminal(value.slice(1).trim());
      this.editor.setText("");
      const chat = this.currentChat(false);
      if (chat) {
        delete this.drafts[chat.id];
        this.flushDrafts();
      }
      this.refreshAll();
      return;
    }
    if (value.startsWith("/")) {
      const handled = await this.runCommand(value);
      if (handled) {
        this.editor.setText("");
        const chat = this.currentChat(false);
        if (chat) {
          delete this.drafts[chat.id];
          this.flushDrafts();
        }
        this.refreshAll();
        return;
      }
    }
    await this.send(value);
  }

  async runCommand(line) {
    const m = String(line).match(/^\/(\S+)\s*([\s\S]*)$/);
    if (!m) return false;
    const cmd = m[1].toLowerCase();
    const rest = m[2].trim();
    switch (cmd) {
      case "new":
        this.newChat(false);
        return true;
      case "temp":
        this.newChat(true);
        return true;
      case "chats":
        this.openChatsPicker();
        return true;
      case "models":
        this.openModelPicker();
        return true;
      case "settings":
        this.openSettings();
        return true;
      case "ponytail": {
        const arg = rest.toLowerCase();
        if (!arg) {
          this.notify(`Ponytail: ${this.cfg.settings.ponytail || "full"} · ${core.PONYTAIL_LEVELS.join(", ")}`, "info", 5000);
          return true;
        }
        if (!core.PONYTAIL_LEVELS.includes(arg)) {
          this.notify(`Unknown Ponytail level "${rest}". Options: ${core.PONYTAIL_LEVELS.join(", ")}`, "warn", 5000);
          return true;
        }
        this.cfg.settings.ponytail = arg;
        store.saveConfig(this.cfg);
        this.notify(`Ponytail: ${arg}`, "ok", 2000);
        return true;
      }
      case "persona": {
        const arg = rest.toLowerCase();
        if (!arg) {
          this.notify(`Persona: ${this.cfg.settings.persona || "default"} · ${core.PERSONAS.map((p) => p.id).join(", ")}`, "info", 6000);
          return true;
        }
        const hit = core.PERSONAS.find((p) => p.id === arg || p.label.toLowerCase() === arg);
        if (!hit) {
          this.notify(`Unknown persona "${rest}". Options: ${core.PERSONAS.map((p) => p.id).join(", ")}`, "warn", 5000);
          return true;
        }
        this.cfg.settings.persona = hit.id;
        store.saveConfig(this.cfg);
        this.notify(`Persona: ${hit.label}`, "ok", 2000);
        return true;
      }
      case "stats": {
        const mins = Math.max(1, Math.round((Date.now() - this.sessionStart) / 60000));
        const chat = this.currentChat(false);
        const total = chat ? chat.messages.length : 0;
        const turns = this.sessionTurns;
        this.notify(`Session: ${turns} message${turns === 1 ? "" : "s"} in ${mins}m · ${total} in this chat · ${this.gateway}/${this.model}`, "info", 6000);
        return true;
      }
      case "ideas":
      case "suggest":
        this.openSuggestions();
        return true;
      case "help":
        this.openHelp();
        return true;
      case "quit":
        this.quit();
        return true;
      case "key": {
        const km = rest.match(/^(\S+)(?:\s+([\s\S]+))?$/);
        if (!km) {
          this.notify(`Usage: /key <gateway> <key> — gateways: ${core.GATEWAY_ORDER.join(", ")}`, "warn", 8000);
          return true;
        }
        const gw = core.GATEWAYS[km[1].toLowerCase()];
        if (!gw) {
          this.notify(`Unknown gateway "${km[1]}". Gateways: ${core.GATEWAY_ORDER.join(", ")}`, "error", 8000);
          return true;
        }
        if (km[2] !== undefined) {
          this.setKey(gw.id, km[2]);
          this.notify(`${gw.name} key ${km[2].trim() ? "saved" : "cleared"}.`, "ok", 2500);
        } else {
          this.promptKey(gw);
        }
        return true;
      }
      case "attach":
        this.attachFile(rest.replace(/^["'](.*)["']$/, "$1"));
        return true;
      case "detach":
        this.pendingFiles = [];
        this.notify("Attachments cleared.", "info", 1800);
        return true;
      case "effort": {
        if (!rest) {
          this.openEffortPicker();
          return true;
        }
        const v = rest.toLowerCase();
        if (v === "auto" || v === "default") {
          this.effort = "";
        } else if (["none", "off", "on", "minimal", "low", "medium", "high", "xhigh", "max"].includes(v)) {
          this.effort = v;
        } else {
          this.notify(`Unknown effort "${rest}". Use auto or: ${["none", "minimal", "low", "medium", "high", "xhigh", "max"].join(", ")}`, "error", 5000);
          return true;
        }
        this.cfg.settings.effort = this.effort;
        store.saveConfig(this.cfg);
        this.notify(`Reasoning effort: ${this.effort || "auto"}`, "ok", 2000);
        return true;
      }
      case "export": {
        const parts = rest.split(/\s+/);
        const fmt = (parts[0] || "").toLowerCase();
        if (!["md", "json", "txt"].includes(fmt)) {
          this.notify("Usage: /export md|json|txt [path]", "warn");
          return true;
        }
        const target = rest.slice(parts[0].length).trim();
        this.exportChat(fmt, target);
        return true;
      }
      case "import":
        if (!rest) {
          this.notify("Usage: /import <path-to-json>", "warn");
          return true;
        }
        this.importChatFile(rest.replace(/^["'](.*)["']$/, "$1"));
        return true;
      case "fork":
        this.forkChat();
        return true;
      case "rename":
        if (!rest) {
          this.promptRename();
        } else {
          this.renameChat(rest);
        }
        return true;
      case "pin":
        this.togglePin();
        return true;
      case "prompt":
      case "prompts":
        this.promptCommand(rest);
        return true;
      case "retry":
        this.regenerateLast();
        return true;
      case "edit":
        this.editLast();
        return true;
      case "del":
        this.deleteLast();
        return true;
      case "undo":
        this.undoCommand();
        return true;
      case "clearall":
      case "wipe":
        this.confirmClearAllChats();
        return true;
      case "clear": {
        const chat = this.currentChat(false);
        if (chat) {
          this.lastDeleted = { chat, index: 0, messages: chat.messages.slice(), cleared: true };
          chat.messages = [];
          this.saveChats();
          this.rebuildTranscript();
          this.editor.setText("");
          this.notify("Chat cleared. Use /undo to restore.", "warn", 4000);
        }
        return true;
      }
      case "find":
        this.openFindInChat();
        return true;
      case "copy":
        this.copyMessage(rest);
        return true;
      case "reasoning":
        this.toggleReasoning();
        return true;
      case "icons": {
        const v = rest.toLowerCase();
        if (!rest) this.applyIcons(this.cfg.settings.icons === false);
        else if (v === "on" || v === "off") this.applyIcons(v === "on");
        else this.notify("Usage: /icons on|off", "warn");
        return true;
      }
      case "powerline": {
        const v = rest.toLowerCase();
        if (!rest) this.applyPowerline(this.cfg.settings.powerline === false);
        else if (v === "on" || v === "off") this.applyPowerline(v === "on");
        else if (v.startsWith("cap ")) {
          if (!this.applyPowerlineCap(v.slice(4).trim())) {
            this.notify("Usage: /powerline cap " + POWERLINE_CAP_NAMES.join("|"), "warn", 6000);
          }
        } else if (!this.applyPowerlineStyle(v)) {
          this.notify("Usage: /powerline on|off|cap <style>|" + POWERLINE_STYLE_NAMES.join("|"), "warn", 6000);
        }
        return true;
      }
      case "yolo": {
        const v = rest.toLowerCase();
        if (!rest) this.applyYolo(!this.cfg.settings.yolo);
        else if (v === "on" || v === "off") this.applyYolo(v === "on");
        else this.notify("Usage: /yolo on|off", "warn");
        return true;
      }
      case "safe": {
        const v = rest.toLowerCase();
        if (!rest) this.applySafe(this.cfg.settings.safeCommands === false);
        else if (v === "on" || v === "off") this.applySafe(v === "on");
        else this.notify("Usage: /safe on|off", "warn");
        return true;
      }
      case "auto-route":
      case "auto": {
        const v = rest.toLowerCase();
        if (!rest) this.applyAutoRouteModel(!this.cfg.settings.autoRouteModel);
        else if (v === "on" || v === "off") this.applyAutoRouteModel(v === "on");
        else this.notify("Usage: /auto-route on|off", "warn");
        return true;
      }
      case "allow-tool": {
        const pat = rest.trim();
        if (!pat) {
          this.notify("Allow tools: " + (this.cfg.settings.allowTools || []).join(", ") || "(none)", "info", 4000);
          return true;
        }
        this.applyAllowTool(pat);
        return true;
      }
      case "deny-tool": {
        const pat = rest.trim();
        if (!pat) {
          this.notify("Deny tools: " + (this.cfg.settings.denyTools || []).join(", ") || "(none)", "info", 4000);
          return true;
        }
        this.applyDenyTool(pat);
        return true;
      }
      case "plan": {
        const v = rest.toLowerCase();
        if (!rest) this.applyPlan(!this.cfg.settings.plan);
        else if (v === "on" || v === "off") this.applyPlan(v === "on");
        else this.notify("Usage: /plan on|off", "warn");
        return true;
      }
      case "autoedit": {
        const v = rest.toLowerCase();
        if (!rest) this.applyAutoEdits(!this.cfg.settings.autoEdits);
        else if (v === "on" || v === "off") this.applyAutoEdits(v === "on");
        else this.notify("Usage: /autoedit on|off", "warn");
        return true;
      }
      case "pwd":
        this.notify(`Workspace: ${workspaceRoot()}`, "info", 6000);
        return true;
      case "cd": {
        if (!rest) {
          this.notify(`Workspace: ${workspaceRoot()} · usage: /cd <path>`, "info", 6000);
          return true;
        }
        const dir = rest.replace(/^["'](.*)["']$/, "$1");
        const target = dir.startsWith("~") ? path.join(os.homedir(), dir.slice(1)) : path.resolve(workspaceRoot(), dir);
        const r = setWorkspaceRoot(target);
        if (r.error) {
          this.notify(r.error, "error", 5000);
        } else {
          this.suggestionChatId = null;
          this.suggestions = [];
          clearFileHistory();
          this.invalidateAll();
          this.notify(`Workspace: ${r.root}`, "ok", 2500);
        }
        return true;
      }
      case "status": {
        const git = gitSummary();
        if (!git) {
          this.notify("Not a git repository.", "warn", 3000);
          return true;
        }
        const bits = [`${git.branch}${git.ahead ? ` ↑${git.ahead}` : ""}${git.behind ? ` ↓${git.behind}` : ""}`];
        if (git.dirty) bits.push(`${git.changedCount} changed: ` + git.changes.slice(0, 5).map((c) => c.path).join(", "));
        else bits.push("clean");
        this.notify(bits.join(" · "), "info", 7000);
        return true;
      }
      case "diff": {
        const res = await core.runTool("git_diff", {});
        if (res.error) this.notify(res.error, "warn", 4000);
        else this.showOverlay(new InfoDialog({ title: "git diff", body: res.diff || "(no diff)", onClose: () => this.closeOverlay() }));
        return true;
      }
      case "init": {
        const file = path.join(workspaceRoot(), "AGENTS.md");
        let initial = initAgentsTemplate();
        try {
          const existing = fs.readFileSync(file, "utf8");
          if (existing.trim()) initial = existing;
        } catch {
          /* no AGENTS.md yet */
        }
        this.showOverlay(
          new EditorDialog(this.tui, {
            title: "Initialize AGENTS.md",
            initial,
            onSubmit: (text) => {
              try {
                fs.writeFileSync(file, text.endsWith("\n") ? text : text + "\n", "utf8");
                this.closeOverlay();
                this.notify("Wrote AGENTS.md — it is injected into every turn.", "ok", 3500);
              } catch (err) {
                this.notify(`Could not write AGENTS.md: ${err.message}`, "error", 5000);
              }
            },
            onCancel: () => this.closeOverlay(),
          })
        );
        return true;
      }
      case "test": {
        if (this.cfg.settings.plan) {
          this.notify("Plan mode is read-only. Run /plan off before running tests.", "warn", 5000);
          return true;
        }
        const detected = detectTestCommand();
        const command = rest || (detected && detected.command);
        if (!command) {
          this.notify("No test command detected. Pass one: /test <command>", "warn", 5000);
          return true;
        }
        const res = await core.runTool("run_command", { command });
        if (res.error) {
          this.notify(res.error, "warn", 5000);
        } else {
          const body = [`$ ${command}`, `exit ${res.exit_code}`, "", res.stdout || "", res.stderr || ""].join("\n").trim();
          this.showOverlay(new InfoDialog({ title: "Tests", body, onClose: () => this.closeOverlay() }));
        }
        return true;
      }
      case "review": {
        const focus = rest ? ` Focus on: ${rest}.` : "";
        const prompt = `Review the current git diff and uncommitted changes for correctness bugs, edge cases, and risks.${focus} Do not edit yet; give a prioritized review with file:line references, then offer to fix.`;
        this.send(prompt).catch((err) => this.notify(String((err && err.message) || err), "error", 5000));
        return true;
      }
      case "security-review": {
        const prompt = `Review the current git diff and uncommitted changes for security vulnerabilities and risky behavior.${rest ? ` Focus on: ${rest}.` : ""} Do not edit yet; give a prioritized security review with file:line references.`;
        this.send(prompt).catch((err) => this.notify(String((err && err.message) || err), "error", 5000));
        return true;
      }
      case "mcp": {
        const parts = rest.split(/\s+/).filter(Boolean);
        const sub = (parts[0] || "").toLowerCase();
        if (sub === "add") {
          const json = rest.slice(parts[0].length).trim();
          if (!json) {
            this.notify('Usage: /mcp add {"mcpServers":{"name":{"command":"npx","args":[...]}}}', "warn", 6000);
            return true;
          }
          try {
            const n = customMcp.addServer(JSON.parse(json));
            this.notify(`Added ${n} MCP server${n === 1 ? "" : "s"} — run /mcp approve <name>.`, "ok", 5000);
          } catch (e) {
            this.notify(`MCP add failed: ${String((e && e.message) || e)}`, "error", 6000);
          }
          return true;
        }
        if (sub === "approve" || sub === "deny") {
          const name = parts[1];
          if (!name) {
            this.notify("Usage: /mcp approve <name>", "warn");
            return true;
          }
          customMcp.approveServer(name, sub === "approve");
          this.notify(`MCP server "${name}" ${sub === "approve" ? "approved" : "denied"}.`, "ok", 3000);
          return true;
        }
        this.showOverlay(
          new InfoDialog({
            title: "MCP servers",
            body: customMcp.listReport() + '\n\nAdd: /mcp add {"mcpServers":{"name":{"command":"npx","args":[…]}}}',
            onClose: () => this.closeOverlay(),
          })
        );
        return true;
      }
      case "doctor":
      case "checkup":
        this.showOverlay(new InfoDialog({ title: "FreeCode doctor", body: this.doctorReport(), onClose: () => this.closeOverlay() }));
        return true;
      case "stats": {
        const mins = Math.max(1, Math.round((Date.now() - this.sessionStart) / 60000));
        const chat = this.currentChat(false);
        const total = chat ? chat.messages.length : 0;
        const turns = this.sessionTurns;
        this.showOverlay(
          new InfoDialog({
            title: "Session stats",
            body: [
              `Session: ${turns} message${turns === 1 ? "" : "s"} in ${mins}m`,
              `This chat: ${total} messages`,
              `Model: ${this.model ? `${this.gateway}/${this.model}` : "none selected"}`,
              `Open file changes: ${listFileChanges().length}`,
            ].join("\n"),
            onClose: () => this.closeOverlay(),
          })
        );
        return true;
      }
      case "context":
        this.showOverlay(new InfoDialog({ title: "Context", body: this.contextReport(), onClose: () => this.closeOverlay() }));
        return true;
      case "term": {
        const arg = rest.toLowerCase();
        if (arg === "kill" || arg === "close") this.killTerminal();
        else this.openTerminal(rest);
        return true;
      }
      case "remember": {
        if (!rest) {
          this.notify("Usage: /remember <text>", "warn", 4000);
          return true;
        }
        const r = appendMemory(rest);
        if (r.error) this.notify(r.error, "warn", 4000);
        else this.notify(`Remembered in ${r.path}.`, "ok", 2500);
        return true;
      }
      case "memory": {
        const v = rest.toLowerCase();
        if (v === "clear" || v === "forget") {
          const r = clearMemory();
          this.notify(r.error ? r.error : "Project memory cleared.", r.error ? "error" : "ok", 3000);
          return true;
        }
        const text = readMemory();
        if (!text) this.notify("No project memory yet. Use /remember <text>.", "info", 4000);
        else this.showOverlay(new InfoDialog({ title: ".freecode/memory.md", body: text, onClose: () => this.closeOverlay() }));
        return true;
      }
      case "compact": {
        await this.compactChat(false, rest);
        return true;
      }
      case "commit": {
        if (!rest) {
          this.showOverlay(
            new InputDialog({
              title: "Commit message",
              initial: "",
              onSubmit: (v) => {
                this.closeOverlay();
                this.runCommand(`/commit ${v}`);
              },
              onCancel: () => this.closeOverlay(),
            })
          );
          return true;
        }
        const quote = "'" + String(rest).replace(/'/g, "'\\''") + "'";
        const staged = await core.runTool("run_command", { command: "git diff --cached --quiet" });
        if (staged.error || staged.exit_code === 0) {
          if (staged.error) this.notify(staged.error, "warn", 4000);
          else this.notify("Nothing staged. Stage changes first, or use run_command for git add.", "warn", 5000);
          return true;
        }
        const res = await core.runTool("run_command", { command: `git commit -m ${quote}` });
        if (res.error) this.notify(res.error, "warn", 4000);
        else this.showOverlay(new InfoDialog({ title: "git commit", body: (res.stdout + (res.stderr ? "\n" + res.stderr : "")).trim() || "(done)", onClose: () => this.closeOverlay() }));
        return true;
      }
      case "rewind": {
        const res = rewindLastChange();
        if (res.error) this.notify(res.error, "warn", 3000);
        else this.notify(`${res.removed ? "Removed" : "Restored"} ${res.path}.`, "ok", 2500);
        return true;
      }
      case "changes": {
        const rows = listFileChanges();
        if (!rows.length) {
          this.notify("No agent file edits this session.", "info", 2500);
          return true;
        }
        const body = rows.map((c) => `${c.index}. ${c.kind} ${c.path} (${c.bytes} bytes)`).join("\n");
        this.showOverlay(new InfoDialog({ title: "Agent file changes", body, onClose: () => this.closeOverlay() }));
        return true;
      }
      case "theme":
        if (!rest) this.openThemePicker();
        else if (THEME_NAMES.includes(rest)) this.setTheme(rest);
        else this.notify(`Themes: ${THEME_NAMES.join(", ")}`, "warn");
        return true;
      case "refresh":
        this.loadModels(true).catch(() => {});
        return true;
      default:
        return false;
    }
  }

  // ── prompt library ──────────────────────────────────────────────────────
  savedPrompts() {
    return Array.isArray(this.cfg.prompts) ? this.cfg.prompts : [];
  }
  findPrompt(name) {
    const q = String(name || "").trim().toLowerCase();
    if (!q) return null;
    return this.savedPrompts().find((p) => p.title.toLowerCase() === q) ||
      this.savedPrompts().find((p) => p.title.toLowerCase().startsWith(q)) || null;
  }
  promptCommand(rest) {
    const arg = String(rest || "").trim();
    if (!arg) {
      this.openPromptPicker();
      return;
    }
    const save = arg.match(/^save(?:\s+([\s\S]+))?$/i);
    if (save) {
      this.savePrompt(save[1] || "");
      return;
    }
    const rm = arg.match(/^(?:rm|del|delete)\s+([\s\S]+)$/i);
    if (rm) {
      this.deletePrompt(rm[1]);
      return;
    }
    const hit = this.findPrompt(arg);
    if (hit) {
      this.editor.setText(hit.text);
      this.notify(`Prompt loaded: ${hit.title}`, "ok", 1800);
      return;
    }
    this.notify(
      `No saved prompt "${arg}". /prompt save <name> saves the composer text; /prompts lists them.`,
      "warn",
      5000
    );
  }
  savePrompt(name) {
    const text = String(this.editor.getText() || "").trim();
    if (!text) {
      this.notify("Type the prompt in the composer first, then save it.", "warn", 3000);
      return false;
    }
    const prompts = this.savedPrompts().slice();
    const dup = prompts.find((p) => p.text === text);
    if (dup) {
      this.notify(`Already saved as "${dup.title}".`, "info", 2500);
      return false;
    }
    const title =
      String(name || "").replace(/\s+/g, " ").trim().slice(0, 80) ||
      text.replace(/\s+/g, " ").slice(0, 40);
    prompts.unshift({ title, text });
    this.cfg.prompts = prompts.slice(0, store.PROMPT_CAP || 50);
    store.saveConfig(this.cfg);
    this.notify(`Saved prompt: ${title}`, "ok", 2000);
    return true;
  }
  deletePrompt(name) {
    const hit = this.findPrompt(name);
    if (!hit) {
      this.notify(`No saved prompt "${name}".`, "warn", 2500);
      return false;
    }
    this.cfg.prompts = this.savedPrompts().filter((p) => p !== hit);
    store.saveConfig(this.cfg);
    this.notify(`Deleted prompt: ${hit.title}`, "ok", 2000);
    return true;
  }
  promptSaveName() {
    if (!String(this.editor.getText() || "").trim()) {
      this.notify("Type a prompt in the composer first.", "info", 2200);
      return;
    }
    if (this.tui.hasOverlay()) return;
    const dlg = new InputDialog({
      title: "Save prompt as",
      placeholder: "Prompt name",
      hint: "Enter save · Esc cancel",
      onSubmit: (v) => {
        this.closeOverlay();
        this.savePrompt(v);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }
  openPromptPicker() {
    if (this.tui.hasOverlay()) return;
    const prompts = this.savedPrompts();
    if (!prompts.length) {
      this.notify("No saved prompts yet. Type a prompt, then /prompt save <name>.", "info", 4000);
      return;
    }
    const picker = new SearchPicker({
      title: "Prompt library — type to filter",
      hint: "↑↓ choose · Enter load into composer · Esc cancel",
      getItems: (q) => {
        const needle = String(q || "").trim().toLowerCase();
        return prompts
          .map((p, i) => ({ p, i }))
          .filter(({ p }) => !needle || `${p.title}\n${p.text}`.toLowerCase().includes(needle))
          .map(({ p, i }) => ({
            value: String(i),
            label: p.title,
            description: p.text.replace(/\s+/g, " ").slice(0, 70),
          }));
      },
      maxVisible: this.maxListRows(),
      onSelect: (item) => {
        const p = prompts[Number(item.value)];
        this.closeOverlay();
        if (p) {
          this.editor.setText(p.text);
          this.notify(`Prompt loaded: ${p.title}`, "ok", 1800);
        }
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(picker);
  }

  promptRename() {
    const chat = this.currentChat(false);
    if (!chat) return;
    const dlg = new InputDialog({
      title: "Rename session",
      initial: chat.title,
      onSubmit: (v) => {
        this.closeOverlay();
        this.renameChat(v);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  promptImport() {
    const dlg = new InputDialog({
      title: "Import session JSON (FreeChat/FreeCode export)",
      placeholder: "/path/to/chats.json",
      hint: "Enter import · Esc cancel",
      onSubmit: (v) => {
        this.closeOverlay();
        this.importChatFile(v);
      },
      onCancel: () => this.closeOverlay(),
    });
    this.showOverlay(dlg);
  }

  exportChat(format, target) {
    const chat = this.currentChat(false);
    if (!chat) return;
    let content;
    let ext;
    if (format === "md") {
      content = core.exportMarkdown(chat);
      ext = ".md";
    } else if (format === "txt") {
      content = core.exportText(chat);
      ext = ".txt";
    } else {
      content = JSON.stringify(exportChatJson(chat), null, 2);
      ext = ".json";
    }
    const file = target ? path.resolve(expandHome(target)) : path.join(process.cwd(), slugify(chat.title) + ext);
    try {
      fs.writeFileSync(file, content);
      this.notify(`Exported to ${file}`, "ok", 8000);
    } catch (err) {
      this.notify(`Export failed: ${err && err.message ? err.message : err}`, "error", 6000);
    }
  }

  importChatFile(fileArg) {
    const file = expandHome(fileArg);
    if (!file) {
      this.notify("Usage: /import <path>", "warn");
      return;
    }
    let raw;
    try {
      raw = fs.readFileSync(path.resolve(file), "utf8");
    } catch (err) {
      this.notify(`Could not read ${file}: ${err && err.message ? err.message : err}`, "error");
      return;
    }
    const { chats, error } = core.parseChatImport(raw);
    if (error) {
      this.notify(`Import failed: ${error}`, "error", 6000);
      return;
    }
    if (!chats.length) {
      this.notify("No chats found in that file.", "error");
      return;
    }
    this.chats.unshift(...chats);
    this.activeId = chats[0].id;
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText("");
    this.refreshAll();
    this.notify(`Imported ${chats.length} chat(s).`, "ok", 4000);
  }

  // ── theme / reasoning toggles ───────────────────────────────────────────

  setTheme(name) {
    if (!THEME_NAMES.includes(name)) return;
    applyTheme(name);
    this.cfg.settings.theme = name;
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(`Theme: ${name}`, "info", 1800);
  }

  // ── timed themes ────────────────────────────────────────────────────────
  _isThemeName(t) {
    return THEME_NAMES.includes(t);
  }

  // Apply the schedule's theme for "now". force=true always applies (boot /
  // after a save); otherwise it applies only when the active band changed, so
  // a manual theme pick survives until the next time boundary.
  _applyTimedTheme(force = false) {
    const tt = this.cfg.settings.timedThemes;
    if (!tt || !tt.enabled) return;
    const now = new Date();
    const theme = timed.resolveTheme(tt.bands, now, (x) => this._isThemeName(x));
    const key = timed.activeBandKey(tt.bands, now);
    if (theme && (force || key !== this._timedLastKey)) {
      this._timedLastKey = key;
      applyTheme(theme);
      this.invalidateAll();
    }
  }

  // Boot-time apply: restyle before the first paint, so no invalidate needed.
  _applyTimedBoot() {
    const tt = this.cfg.settings.timedThemes;
    if (!tt || !tt.enabled) return;
    const now = new Date();
    const theme = timed.resolveTheme(tt.bands, now, (x) => this._isThemeName(x));
    if (theme) {
      this._timedLastKey = timed.activeBandKey(tt.bands, now);
      applyTheme(theme);
    }
  }

  _startTimedTicker() {
    if (this._timedTicker) return;
    // 60s is ample for an hour-granular schedule; unref so headless tests exit.
    const h = setInterval(() => this._applyTimedTheme(false), 60000);
    if (h && typeof h.unref === "function") h.unref();
    this._timedTicker = h;
  }

  // Settings → Timed themes: a live-preview schedule editor. Saving persists +
  // (re)applies the schedule; disabling reverts to the manual theme; cancelling
  // restores whatever was showing when the editor opened.
  timedThemeEditor(done) {
    const original = this.cfg.settings.theme;
    const tt = this.cfg.settings.timedThemes || { enabled: false, bands: [], clock: "24h" };
    return new TimedThemeEditor({
      bands: tt.bands,
      enabled: tt.enabled,
      clock: tt.clock,
      themeNames: THEME_NAMES,
      onPreview: (sched) => {
        const t = timed.resolveTheme(sched.bands, new Date(), (x) => this._isThemeName(x));
        if (t) {
          applyTheme(t);
          this.invalidateAll();
        }
      },
      onSave: (sched) => {
        this.cfg.settings.timedThemes = {
          enabled: !!sched.enabled,
          bands: timed.normalizeBands(sched.bands, (x) => this._isThemeName(x)),
          clock: timed.normalizeClock(sched.clock),
        };
        store.saveConfig(this.cfg);
        this._timedLastKey = "";
        if (this.cfg.settings.timedThemes.enabled) this._applyTimedTheme(true);
        else {
          applyTheme(original);
          this.invalidateAll();
        }
        done();
      },
      onCancel: () => {
        applyTheme(original);
        this.invalidateAll();
        done();
      },
    });
  }

  // A theme chooser with LIVE PREVIEW: arrowing through the list re-themes the
  // whole UI (and the picker itself) so you see each theme before committing.
  // Enter applies + saves; Esc reverts to the theme you started on. Used both
  // as a standalone overlay (Ctrl+T) and as the Settings → Theme submenu.
  themePickerComponent({ onPick, onCancel }) {
    const original = this.cfg.settings.theme;
    const items = THEME_NAMES.map((t) => ({
      value: t,
      label: t,
      description: t === original ? "current" : "",
    }));
    const picker = new SearchPicker({
      title: "Theme — live preview",
      hint: "↑↓ preview · Enter apply · Esc cancel",
      getItems: (q) => {
        const n = q.trim().toLowerCase();
        return n ? items.filter((i) => i.value.includes(n)) : items;
      },
      maxVisible: Math.min(THEME_NAMES.length, this.maxListRows()),
      onHighlight: (item) => {
        if (!item || !THEME_NAMES.includes(item.value)) return;
        applyTheme(item.value); // preview only; saved on Enter
        picker.invalidate();
        this.invalidateAll();
      },
      onSelect: (item) => onPick?.(item.value),
      onCancel: () => {
        applyTheme(original); // undo the preview
        picker.invalidate();
        this.invalidateAll();
        onCancel?.();
      },
    });
    picker.list.setSelectedIndex(Math.max(0, THEME_NAMES.indexOf(original)));
    return picker;
  }

  openThemePicker() {
    if (this.tui.hasOverlay()) return;
    this.showOverlay(
      this.themePickerComponent({
        onPick: (name) => {
          this.setTheme(name);
          this.closeOverlay();
        },
        onCancel: () => this.closeOverlay(),
      })
    );
  }

  toggleReasoning() {
    this.cfg.settings.showReasoning = !this.cfg.settings.showReasoning;
    store.saveConfig(this.cfg);
    for (const v of this.views.values()) v.setShowReasoning(this.cfg.settings.showReasoning);
    this.refreshAll();
    this.notify(`Reasoning display: ${this.cfg.settings.showReasoning ? "on" : "off"}`, "info", 1800);
  }

  applyIcons(on) {
    this.cfg.settings.icons = on !== false;
    setIcons(this.cfg.settings.icons);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(`Icons: ${this.cfg.settings.icons ? "on" : "off"}`, "info", 1800);
  }

  applyPowerline(on) {
    this.cfg.settings.powerline = on !== false;
    setPowerline(this.cfg.settings.powerline);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(`Powerline glyphs: ${this.cfg.settings.powerline ? "on" : "off"}`, "info", 1800);
  }

  applyPowerlineStyle(style) {
    const next = String(style || "").toLowerCase();
    if (!POWERLINE_STYLE_NAMES.includes(next)) return false;
    this.cfg.settings.powerlineStyle = next;
    this.cfg.settings.powerline = true;
    setPowerline(true);
    setPowerlineStyle(next);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(`Powerline style: ${next}`, "info", 1800);
    return true;
  }

  applyPowerlineCap(cap) {
    const next = String(cap || "").toLowerCase();
    if (!POWERLINE_CAP_NAMES.includes(next)) return false;
    this.cfg.settings.powerlineCap = next;
    this.cfg.settings.powerline = true;
    setPowerline(true);
    setPowerlineCap(next);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(`Powerline cap: ${next}`, "info", 1800);
    return true;
  }

  applyYolo(on) {
    this.cfg.settings.yolo = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.yolo ? "YOLO mode ON: all tool calls run without confirmation." : "YOLO mode off.",
      this.cfg.settings.yolo ? "warn" : "info",
      this.cfg.settings.yolo ? 5000 : 1800
    );
  }

  applyPlan(on) {
    this.cfg.settings.plan = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.plan ? "Plan mode ON: edits and shell commands are disabled." : "Plan mode off.",
      this.cfg.settings.plan ? "warn" : "info",
      this.cfg.settings.plan ? 4000 : 1800
    );
  }

  applyAutoEdits(on) {
    this.cfg.settings.autoEdits = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.autoEdits ? "Auto-approve edits ON: run_command still asks." : "Auto-approve edits off.",
      "info",
      3000
    );
  }

  applySafe(on) {
    this.cfg.settings.safeCommands = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.safeCommands ? "Safe commands ON: read-only commands auto-run." : "Safe commands off: every command asks.",
      "info",
      3000
    );
  }

  applyAutoRouteModel(on) {
    this.cfg.settings.autoRouteModel = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.autoRouteModel ? "Auto-route to model: ON (picks a model when saved one is unavailable)." : "Auto-route to model: OFF (keeps saved model).",
      "info",
      3000
    );
  }

  applyAllowTool(pat) {
    this.cfg.settings.allowTools = this.cfg.settings.allowTools || [];
    if (!this.cfg.settings.allowTools.includes(pat)) this.cfg.settings.allowTools.push(pat);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify("Allow tool rule added: " + pat, "info", 3000);
  }

  applyDenyTool(pat) {
    this.cfg.settings.denyTools = this.cfg.settings.denyTools || [];
    if (!this.cfg.settings.denyTools.includes(pat)) this.cfg.settings.denyTools.push(pat);
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify("Deny tool rule added: " + pat, "warn", 3000);
  }

  applyAutoCompact(on) {
    this.cfg.settings.autoCompact = on === true || on === "on";
    store.saveConfig(this.cfg);
    this.invalidateAll();
    this.notify(
      this.cfg.settings.autoCompact ? "Auto-compact ON: older turns summarize when context fills." : "Auto-compact off.",
      "info",
      3000
    );
  }

  collectFileMentions(text) {
    const out = new Set();
    const re = /(?:^|\s)@([^\s]+)/g;
    let m;
    while ((m = re.exec(String(text || "")))) {
      let p = m[1].replace(/[.,;:)\]}>]+$/, "");
      if (p) out.add(p);
    }
    return [...out];
  }

  async compactChat(silent = false, focus = "") {
    const chat = this.currentChat(false);
    if (!chat || chat.messages.length <= 4) {
      if (!silent) this.notify("Nothing to compact yet.", "info", 3000);
      return;
    }
    const { older, recent } = splitForCompaction(chat.messages, 6, 6000);
    if (!older.length) {
      if (!silent) this.notify("Nothing to compact yet.", "info", 3000);
      return;
    }
    const gw = core.GATEWAYS[this.gateway];
    const model = this.model;
    if (!gw || !model) {
      if (!silent) this.notify("Pick a model first.", "warn", 4000);
      return;
    }
    const describe = (m) => {
      const body = String(m.content || "").slice(0, 2400);
      const calls = Array.isArray(m.toolCalls) && m.toolCalls.length
        ? "\n[Tools: " + m.toolCalls.map((c) => c.name).join(", ") + "]"
        : "";
      return `${m.role === "user" ? "User" : m.role === "tool" ? "Tool result" : "Assistant"}: ${body}${calls}`;
    };
    const transcript = older.map(describe).join("\n\n");
    const focusLine = String(focus || "").trim().slice(0, 500);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 60000);
    let summary = "";
    try {
      await chatApi.streamChat({
        gateway: gw,
        model,
        modelMeta: this.currentModelMeta(),
        apiKey: this.keys[gw.id] || "",
        messages: [
          { role: "system", content: "You are a precise summarizer for a coding agent. Reply with the summary only." },
          {
            role: "user",
            content:
              "Merge the existing summary (if any) with the older conversation below into one concise handoff for later coding work. Preserve: user goals and constraints, decisions, files created/edited (with paths), commands and tests run with their results, errors and fixes, unresolved tasks and next steps. Keep it factual and under 4000 characters." +
              (chat.summary ? `\n\nExisting summary:\n${chat.summary}` : "") +
              (focusLine ? `\n\nExtra focus requested by the user (weight this most): ${focusLine}` : "") +
              `\n\nOlder conversation to fold in:\n${transcript}`,
          },
        ],
        tools: [],
        useTools: false,
        maxTokens: 1600,
        generation: this.cfg.settings.generation,
        signal: abort.signal,
        onToken: (tok) => {
          summary += tok;
        },
      });
    } catch (err) {
      if (!silent) this.notify(`Compact failed: ${String((err && err.message) || err)}`, "error", 6000);
      return;
    } finally {
      clearTimeout(timer);
    }
    const text = String(summary || "").trim().slice(0, 4000);
    if (!text) {
      if (!silent) this.notify("Compact returned an empty summary.", "warn", 4000);
      return;
    }
    // Recompute after the await: a /compact can overlap a later send, and the
    // pre-await split would drop messages that arrived while summarizing.
    const fresh = splitForCompaction(chat.messages, 6, 6000);
    if (!fresh.older.length) {
      if (!silent) this.notify("Nothing to compact yet.", "info", 3000);
      return;
    }
    chat.summary = text;
    chat.messages = fresh.recent;
    chat.updated = Date.now();
    this.saveChats();
    this.rebuildTranscript();
    if (silent) this.notify("Auto-compacted conversation.", "info", 2500);
    else this.notify(`Compacted ${older.length} messages into ${text.length} chars of summary.`, "ok", 4000);
  }

  doctorReport() {
    const git = gitSummary();
    const test = detectTestCommand();
    let agents = "missing (/init to create)";
    try {
      if (fs.readFileSync(path.join(workspaceRoot(), "AGENTS.md"), "utf8").trim()) agents = "found";
    } catch {
      /* stays missing */
    }
    let gh = "unknown";
    try {
      const st = githubMcp.ghStatus();
      gh = st && st.state ? st.state : "unknown";
    } catch {
      /* optional */
    }
    const out = [
      `Node: ${process.version}`,
      `Workspace: ${workspaceRoot()}`,
      `AGENTS.md: ${agents}`,
      `Git: ${git ? `${git.branch}${git.dirty ? `, ${git.changedCount} changed` : ", clean"}` : "not a git repository"}`,
      `Test command: ${test ? `${test.command} (${test.source})` : "not detected"}`,
      `Model: ${this.model ? `${this.gateway}/${this.model}` : "none selected"}`,
      `GitHub MCP: ${gh}`,
      `PTY terminal: ${tmuxAvailable() ? "tmux ready" : "tmux missing (pkg install tmux)"}`,
      `Permissions: plan ${this.cfg.settings.plan ? "on" : "off"} · autoedit ${this.cfg.settings.autoEdits ? "on" : "off"} · yolo ${this.cfg.settings.yolo ? "on" : "off"} · safe commands ${this.cfg.settings.safeCommands === false ? "off" : "on"}`,
      "Shell effects are not tracked by /rewind; only agent edit_file/write_file changes are.",
    ];
    const skill = readSkillFile();
    if (skill) out.push(`SKILL.md: ${skill.name} (${skill.text.length} chars)`);
    return out.join("\n");
  }

  contextReport() {
    const chat = this.currentChat(false);
    const used = chat ? core.estimateTokens(chat.messages) : 0;
    const meta = this.currentModelMeta();
    const ctx = (meta && meta.ctx) || 0;
    const tools = this.activeTools().map((t) => t.function.name);
    const modes = [];
    if (this.cfg.settings.plan) modes.push("plan (read-only)");
    if (this.cfg.settings.autoEdits) modes.push("auto-approve edits");
    if (this.cfg.settings.yolo) modes.push("YOLO");
    return [
      `Model: ${this.model ? `${this.gateway}/${this.model}` : "none selected"}`,
      `Messages: ${chat ? chat.messages.length : 0}`,
      `Estimated context: ${fmtK(used)} / ${ctx ? fmtK(ctx) : "?"}${ctx ? ` (${Math.round((used / ctx) * 100)}%)` : ""}`,
      `Tools (${tools.length}): ${tools.join(", ")}`,
      `Permissions: ${modes.length ? modes.join(", ") : "ask before every mutation"}`,
      `Safe commands: ${this.cfg.settings.safeCommands === false ? "off" : "on (read-only commands auto-run)"}`,
      `Open file changes: ${listFileChanges().length}`,
    ].join("\n");
  }

  // ── send pipeline ───────────────────────────────────────────────────────

  checkSendReady(files) {
    const gw = core.GATEWAYS[this.gateway];
    if (!gw) {
      this.notify("Pick a model first (Ctrl+K).", "error");
      return false;
    }
    if (core.needsKey(gw, this.keys[gw.id])) {
      this.notify(
        gw.keylessCatalog
          ? `${gw.name} models list without a key, but sending needs yours.`
          : `${gw.name} needs your API key first.`,
        "error",
        6000
      );
      this.promptKey(gw);
      return false;
    }
    const meta = this.currentModelMeta();
    if (!meta) {
      this.notify("No model available yet — wait for the catalog or /refresh.", "error");
      return false;
    }
    if ((files || []).some((f) => f.kind === "image") && !(meta.caps || []).includes("vision")) {
      this.notify(
        `"${meta.label || this.model}" can't see images — pick a vision model or /detach.`,
        "error",
        6000
      );
      return false;
    }
    return true;
  }

  failoverCandidates(filesWanted) {
    const wantVision = (filesWanted || []).some((f) => f.kind === "image");
    const eligible = (m) => {
      if (wantVision && !(m.caps || []).includes("vision")) return false;
      const gw = core.GATEWAYS[m.gate];
      if (!gw) return false;
      if (core.needsKey(gw, this.keys[gw.id])) return false;
      return true;
    };
    const score = (m) => catalog.scoreModel(m);
    const pool = this.visibleModels().filter(
      (m) => !(m.gate === this.gateway && m.id === this.model) && eligible(m)
    );
    const sameIdOther = pool.filter(
      (m) =>
        m.gate !== this.gateway &&
        (m.id === this.model || m.id.replace(/:free$/, "") === this.model.replace(/:free$/, ""))
    );
    const otherGw = pool.filter((m) => m.gate !== this.gateway && !sameIdOther.includes(m));
    const sameGw = pool.filter((m) => m.gate === this.gateway);
    const byScore = (a, b) => score(b) - score(a) || (b.ctx || 0) - (a.ctx || 0);
    otherGw.sort(byScore);
    sameGw.sort(byScore);
    const ordered = [...sameIdOther, ...otherGw, ...sameGw];
    if (this._failoverKind === "context") {
      const curCtx =
        (this.models.find((m) => m.id === this.model && m.gate === this.gateway) || {}).ctx || 0;
      ordered.sort(
        (a, b) => ((b.ctx || 0) > curCtx) - ((a.ctx || 0) > curCtx) || byScore(a, b)
      );
    }
    return ordered.slice(0, 3);
  }

  async send(text, presetFiles) {
    const chat = this.currentChat(true);
    if (this.streams.has(chat.id)) return;
    const content = String(text ?? "").trim();
    const mentioned = this.collectFileMentions(content);
    for (const rel of mentioned) {
      const r = resolveInWorkspace(rel);
      if (r.error) {
        this.notify(r.error, "warn", 3000);
        continue;
      }
      try {
        fs.statSync(r.path);
        this.attachFile(r.path);
      } catch {
        this.notify(`File not found: ${rel}`, "warn", 3000);
      }
    }
    const files = presetFiles ? presetFiles.slice() : this.pendingFiles.slice();
    if (!content && !files.length) return;
    const draftOwner = chat.id;

    if (!this.checkSendReady(files)) return;

    if (this.cfg.settings.autoCompact !== false && chat.messages.length > 6) {
      const meta = this.currentModelMeta();
      const ctx = (meta && meta.ctx) || 0;
      const used = core.estimateTokens(chat.messages);
      if (ctx && used / ctx > 0.85) await this.compactChat(true);
    }
    if (chat.title === "New session" || chat.title === "Temporary session" || chat.title === "New chat" || chat.title === "Secret chat") {
      chat.title = content.slice(0, 48) || "Attachment";
    }

    chat.messages.push({
      role: "user",
      content,
      attachments: files.map((f) => ({
        name: f.name,
        kind: f.kind,
        dataUrl: f.dataUrl,
        thumbDataUrl: f.thumbDataUrl,
        text: f.text,
      })),
      ts: Date.now(),
    });
    this.sessionTurns += 1;
    chat.model = this.model;
    chat.updated = Date.now();
    this.pendingFiles = [];
    this.editor.setText("");
    delete this.drafts[draftOwner];
    this.flushDrafts();
    this.saveChats();

    const assistant = {
      role: "assistant",
      content: "",
      reasoning: "",
      reasoningBlocks: [],
      currentReasoning: "",
      reasoningMs: 0,
      ts: Date.now(),
      modelLabel: `${this.gateway}/${this.model}`,
      streaming: true,
      toolCalls: [],
    };
    chat.messages.push(assistant);
    const abort = new AbortController();
    this.streams.set(chat.id, { abort, start: Date.now() });
    this.syncStreamState();
    this.rebuildTranscript();
    const view = this.views.get(assistant);
    const refreshView = () => {
      if (this.activeId !== chat.id) return;
      (this.views.get(assistant) || view)?.refresh();
    };
    this.startWorkTimer();
    this.scrollView.scrollToEnd?.();
    this.refreshAll();

    const thinkT0 = Date.now();
    let dirty = false;
    let dirtyTimer = 0;
    const flush = () => {
      dirty = false;
      refreshView();
      this.refreshAll();
    };
    const markDirty = () => {
      if (dirty) return;
      dirty = true;
      dirtyTimer = setTimeout(flush, 70);
    };

    const gateway = core.GATEWAYS[this.gateway];
    try {
      let ghTools = [];
      let wfTools = [];
      let cmTools = [];
      try {
        ghTools = await githubMcp.ghTools();
        const st = githubMcp.ghStatus();
        if (ghTools.length === 0 && st.state === "error") {
          this.notify("GitHub MCP: " + st.detail, "warn", 8000);
        }
      } catch {
        /* tools are optional */
      }
      try {
        wfTools = await wolframMcp.wfTools();
      } catch {
        /* tools are optional */
      }
      try {
        cmTools = await customMcp.cmTools();
      } catch {
        /* tools are optional */
      }
      const tools = this.activeTools(ghTools, wfTools, cmTools);
      const modeLayers = [];
      if (this.cfg.settings.plan) {
        modeLayers.push(
          "PLAN MODE is ON: inspect the workspace with read/search/list/git tools and propose a concrete implementation plan. Do not edit files or run shell commands; write/edit/run_command tools are unavailable until plan mode is turned off."
        );
      }
      if (this.cfg.settings.autoEdits) modeLayers.push("AUTO-EDIT is ON: edit_file and write_file apply without asking; run_command still needs approval.");
      if (this.cfg.settings.yolo) modeLayers.push("YOLO MODE is ON: all tool calls are auto-approved.");

      let modelId = this.model;
      let attemptGw = gateway;
      let attemptMeta = this.currentModelMeta();
      let failoverTried = 0;
      let out;
      for (;;) {
        const reqMessages = [
          {
            role: "system",
            content: core.composeSystem([
              core.ponytailPrompt(this.cfg.settings.ponytail),
              core.personaPrompt(this.cfg.settings.persona),
              this.cfg.settings.customInstructions,
              chat.custom || "",
              chat.summary ? "Compacted conversation summary:\n" + chat.summary : "",
              workspaceContext(),
              ...modeLayers,
            ]),
          },
          ...chatApi.buildMessages(
            chat.messages.filter((m) => m !== assistant && !m.failed),
            []
          ),
        ];
        assistant.modelLabel = `${attemptGw.id}/${modelId}`;
        const liveView = this.activeId === chat.id ? (this.views.get(assistant) || view) : null;
        liveView?.setModelLabel(assistant.modelLabel);
        liveView?.refresh();
        try {
          out = await chatApi.streamChat({
            gateway: attemptGw,
            model: modelId,
            modelMeta: attemptMeta,
            apiKey: this.keys[attemptGw.id] || "",
            messages: reqMessages,
            tools,
            toolRunner: (name, args) => this.runToolWithSubagents(name, args, {
              gateway: attemptGw,
              model: modelId,
              modelMeta: attemptMeta,
            }),
            effort: this.effort || undefined,
            maxTokens: this.cfg.settings.maxTokens,
            generation: this.cfg.settings.generation,
            signal: abort.signal,
            onReasoning: (chunk) => {
              assistant.currentReasoning += chunk;
              if (!assistant.reasoningMs) assistant.reasoningMs = Date.now() - thinkT0;
              markDirty();
            },
            onRoundEnd: (block) => {
              if (block && block.trim()) {
                assistant.reasoningBlocks.push({ text: block, ms: Date.now() - thinkT0 });
              }
              assistant.currentReasoning = "";
              assistant.reasoningMs = 0;
              markDirty();
            },
            onToken: (tok) => {
              assistant.content += tok;
              if (assistant.currentReasoning && !assistant.reasoningMs) {
                assistant.reasoningMs = Date.now() - thinkT0;
              }
              markDirty();
            },
            onTool: (name, args) => {
              const call = startToolCall(assistant, name, args);
              // Seal the reasoning that led to this tool call as a per-round
              // block attached to the call, so it renders above the tool rather
              // than accumulating into one block for the whole turn.
              if (assistant.currentReasoning && assistant.currentReasoning.trim()) {
                call.reasoning = assistant.currentReasoning;
                call.reasoningMs = assistant.reasoningMs || Math.max(1, Date.now() - thinkT0);
                assistant.currentReasoning = "";
                assistant.reasoningMs = 0;
              }
              let label = `Using ${name}…`;
              if (name === "run_command") label = `Run: ${String((args && args.command) || "").slice(0, 80)}…`;
              else if (name === "edit_file" || name === "write_file") label = `${name === "edit_file" ? "Edit" : "Write"}: ${String((args && args.path) || "").slice(0, 80)}…`;
              else if (name === "read_file") label = `Read: ${String((args && args.path) || "").slice(0, 80)}…`;
              this.setStatus(label, "info", 0);
              markDirty();
            },
            onToolResult: (name, args, result) => {
              finishToolCall(assistant, name, args, result);
              this.setStatus("", "info", 0);
              markDirty();
            },
          });
          break;
        } catch (err) {
          const kind = err && err.kind;
          this._failoverKind = kind;
          const canFailover =
            this.cfg.settings.autoRouteModel !== false &&
            !(err && err.name === "AbortError") &&
            FAILOVER_KINDS.has(kind) &&
            !abort.signal.aborted &&
            failoverTried < 2;
          if (!canFailover) throw err;
          const cands = this.failoverCandidates(files);
          const next = cands[failoverTried];
          failoverTried += 1;
          if (!next) throw err;
          attemptGw = core.GATEWAYS[next.gate];
          modelId = next.id;
          attemptMeta = next;
          assistant.content = "";
          assistant.currentReasoning = "";
          assistant.reasoningBlocks = [];
          assistant.reasoningMs = 0;
          refreshView();
          this.notify(
            `${gateway.name} failed (${kind || "error"}) — retrying on ${next.gate}/${next.id}`,
            "warn",
            4000
          );
          continue;
        }
      }

      if (out) {
        assistant.content = out.text || assistant.content;
        if (out.reasoning && out.reasoning.trim()) {
          assistant.reasoningBlocks.push({ text: out.reasoning, ms: out.reasoningMs || 0 });
        }
        assistant.currentReasoning = "";
        if (Array.isArray(out.sources) && out.sources.length) assistant.sources = out.sources;
        if (out.model && attemptGw.id === this.gateway && out.model !== modelId) {
          chat.servedBy = out.model;
        } else if (attemptGw.id !== this.gateway) {
          chat.servedBy = `${attemptGw.id}/${modelId}`;
        }
      }
      delete assistant.streaming;
      this.saveChats();
      this.notify("Reply complete.", "info", 1500);
    } catch (err) {
      delete assistant.streaming;
      if (err && err.name === "AbortError") {
        if (assistant.content || assistant.currentReasoning || (assistant.reasoningBlocks && assistant.reasoningBlocks.length)) {
          assistant.stopped = true;
        } else {
          const i = chat.messages.indexOf(assistant);
          if (i >= 0) chat.messages.splice(i, 1);
          this.removeView(assistant);
        }
        this.notify("Stopped.", "warn", 2000);
      } else {
        const msg = err instanceof chatApi.ChatError ? err.message : String((err && err.message) || err);
        if (assistant.content || assistant.currentReasoning || (assistant.reasoningBlocks && assistant.reasoningBlocks.length)) {
          assistant.interrupted = true;
        } else {
          assistant.failed = true;
          assistant.failMsg = msg;
          assistant.failKind = (err && err.kind) || "http";
        }
        this.saveChats();
        this.notify("Reply failed.", "error", 4000);
      }
      this.saveChats();
    } finally {
      clearTimeout(dirtyTimer);
      this.stopWorkTimer();
      this.streams.delete(chat.id);
      this.syncStreamState();
      refreshView();
      this.rebuildTranscript();
      this.scrollView.scrollToEnd?.();
      this.refreshAll();
      this.tui.setFocus(this.editor);
    }
  }

  // ── sub-agents ──────────────────────────────────────────────────────────
  subagentTools() {
    return core.TOOLS.filter((t) => SUBAGENT_READONLY_TOOLS.has(t.function.name));
  }
  async runToolWithSubagents(name, args, opts = {}) {
    if (name === "subagent") return this.runSubagent(args && args.task, opts);
    return core.runTool(name, args);
  }
  async runSubagent(task, opts = {}) {
    const prompt = String(task || "").trim();
    if (!prompt) return { error: "The subagent task is empty." };
    const gw = opts.gateway || core.GATEWAYS[this.gateway];
    const model = opts.model || this.model;
    if (!gw || !model) return { error: "No model is available for the sub-agent." };
    let text = "";
    try {
      const out = await chatApi.streamChat({
        gateway: gw,
        model,
        modelMeta: opts.modelMeta || this.currentModelMeta(),
        apiKey: this.keys[gw.id] || "",
        messages: [
          {
            role: "system",
            content:
              "You are a focused read-only sub-agent working for the main coding assistant. Explore the workspace with the provided read/search/git tools, never ask the user follow-up questions, and finish with a concise factual summary with file paths and line numbers where useful. Report only; do not suggest edits you did not verify.",
          },
          { role: "user", content: prompt },
        ],
        tools: this.subagentTools(),
        useTools: true,
        maxTokens: 1200,
        generation: this.cfg.settings.generation,
        signal: this.abort ? this.abort.signal : undefined,
        onToken: (tok) => {
          text += tok;
        },
      });
      const result = String((out && out.text) || text || "").trim();
      if (!result) return { error: "The sub-agent returned no text." };
      return { task: prompt.slice(0, 240), result: result.slice(0, 8000), agent: "explore" };
    } catch (err) {
      return { error: `Sub-agent failed: ${String((err && err.message) || err)}` };
    }
  }

  stopStream() {
    const live = this.streams.get(this.activeId);
    if (!live) return;
    try {
      live.abort.abort();
    } catch {
      /* ignore */
    }
    this.notify("Stopping…", "warn", 1200);
  }

  regenerateLast() {
    if (this.streaming) return;
    const chat = this.currentChat(false);
    if (!chat) return;
    // An aborted reply can leave the user turn as the last message; resend it
    // instead of treating the previous assistant turn as the regeneration target.
    const last = chat.messages[chat.messages.length - 1];
    if (last && last.role === "user") {
      if (!String(last.content || "").trim() && !(last.attachments || []).length) {
        this.notify("Nothing to regenerate from.", "info", 1500);
        return;
      }
      if (!this.checkSendReady(last.attachments || [])) return;
      chat.messages.pop();
      this.saveChats();
      this.rebuildTranscript();
      this.send(last.content, last.attachments || []);
      return;
    }
    const idx = chat.messages.map((m) => m.role).lastIndexOf("assistant");
    if (idx < 0) {
      this.notify("Nothing to regenerate yet.", "info", 1500);
      return;
    }
    const lastUser = chat.messages.slice(0, idx).filter((x) => x.role === "user").pop();
    if (
      !lastUser ||
      (!String(lastUser.content || "").trim() && !(lastUser.attachments || []).length)
    ) {
      this.notify("Nothing to regenerate from.", "info", 1500);
      return;
    }
    if (!this.checkSendReady(lastUser.attachments || [])) return;
    chat.messages = chat.messages.slice(0, idx);
    chat.messages.pop(); // send() re-adds the user turn
    this.saveChats();
    this.rebuildTranscript();
    this.send(lastUser.content, lastUser.attachments || []);
  }

  editLast() {
    if (this.streaming) return;
    const chat = this.currentChat(false);
    if (!chat) return;
    const idx = chat.messages.map((m) => m.role).lastIndexOf("user");
    if (idx < 0) {
      this.notify("No user message to edit.", "info", 1500);
      return;
    }
    const m = chat.messages[idx];
    chat.messages = chat.messages.slice(0, idx);
    this.pendingFiles = (m.attachments || []).map((a) => ({ ...a }));
    this.saveChats();
    this.rebuildTranscript();
    this.editor.setText(m.content || "");
    this.tui.setFocus(this.editor);
    this.notify("Editing last message — press Enter to resend.", "info", 3000);
  }

  deleteLast() {
    if (this.streaming) return;
    const chat = this.currentChat(false);
    if (!chat || !chat.messages.length) return;
    const idx = chat.messages.map((m) => m.role).lastIndexOf("user");
    const from = idx >= 0 ? idx : chat.messages.length - 1;
    const removed = chat.messages.splice(from);
    this.lastDeleted = { chat, index: from, messages: removed };
    this.saveChats();
    this.rebuildTranscript();
    this.refreshAll();
    this.notify(`Deleted ${removed.length} message(s). Use /undo or the palette to restore.`, "warn", 4000);
  }

  // ── boot ────────────────────────────────────────────────────────────────

  start() {
    this.tui.start();
    this.tui.setFocus(this.editor);
    this.rebuildTranscript();
    const chat = this.currentChat(false);
    this.editor.setText((chat && this.drafts[chat.id]) || "");
    this.refreshAll();
    this.loadModels(false).catch(() => {});
  }
}

// JSON shape written by single-chat export (matches the web export menu).
export function exportChatJson(chat) {
  return {
    title: chat.title,
    messages: (chat.messages || []).map((m) => {
      const out = { role: m.role, content: m.content || "" };
      if (typeof m.ts === "number") out.ts = m.ts;
      if (m.stopped === true) out.stopped = true;
      if (m.interrupted === true) out.interrupted = true;
      if (m.failed === true) {
        out.failed = true;
        out.failMsg = m.failMsg;
        out.failKind = m.failKind;
      }
      if (Array.isArray(m.reasoningBlocks) && m.reasoningBlocks.length) {
        out.reasoningBlocks = m.reasoningBlocks.map((b) => {
          const o = { text: b.text };
          if (b.ms) o.ms = b.ms;
          return o;
        });
      }
      // Backward compat: keep a single reasoning string for older imports.
      if (m.currentReasoning && m.currentReasoning.trim()) {
        out.reasoning = m.currentReasoning;
      }
      if (Array.isArray(m.sources) && m.sources.length) out.sources = m.sources;
      if (Array.isArray(m.attachments) && m.attachments.length) {
        out.attachments = m.attachments.map((a) => {
          const o = { name: a.name, kind: a.kind };
          if (a.text !== undefined) o.text = a.text;
          if (a.dataUrl) o.dataUrl = a.dataUrl;
          return o;
        });
      }
      return out;
    }),
    custom: chat.custom || "",
    updated: chat.updated || Date.now(),
  };
}
