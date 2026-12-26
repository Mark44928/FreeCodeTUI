// Custom MCP servers — user-added Model Context Protocol servers, configured
// the way Claude Code/Cursor/Codex expect: an mcpServers map with stdio
// (command/args/env) or Streamable HTTP (url/headers/bearer env var) entries.
// Config lives in <workspace>/.freecode/mcp.json (project scope, like
// .mcp.json) merged over ~/.config/freecode-tui/mcp.json (user scope); the
// workspace entry wins on a name collision, matching Cursor's merge rule.
//
// Security follows the research consensus: project-scoped servers start
// PENDING APPROVAL and only connect after /mcp approve <name> (the approval
// list lives in the user config, never in the repo file). Tools are prefixed
// mcp_<server>_<tool> so built-in names can never collide. Env values
// interpolate ${VAR} from the process environment before spawn.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { extractMcpMessage, extractToolText } from "./mcp.js";

export const CLIENT_PROTOCOL_VERSION = "2025-11-25";
const REQUEST_TIMEOUT_MS = 20000;
const MAX_TOOL_PAGES = 6;
const MAX_TOOLS = 60;
const PREFIX = "mcp_";

let userConfigPath = null; // set by configurePaths() in tests/App
let workspaceConfigPath = null;
let servers = null; // parsed config, lazy
let state = new Map(); // serverName -> {sessionId, protocolVersion, tools, connecting, status, child}
let nextId = 1;

export function configurePaths(u, w) {
  userConfigPath = u;
  workspaceConfigPath = w;
  servers = null;
}

function slug(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function toolName(server, mcpName) {
  return PREFIX + slug(server) + "_" + mcpName;
}
export function rawNames(prefixed) {
  const s = String(prefixed || "");
  if (!s.startsWith(PREFIX)) return null;
  const rest = s.slice(PREFIX.length);
  const i = rest.indexOf("_");
  if (i < 0) return null;
  return { server: rest.slice(0, i), tool: rest.slice(i + 1) };
}

// ---------- config ----------
function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
function defaultUserPath() {
  const dir =
    process.env.FREECODE_TUI_CONFIG ||
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "freecode-tui");
  return path.join(dir, "mcp.json");
}
function loadServers() {
  if (servers) return servers;
  servers = {};
  const user = readJson(userConfigPath || defaultUserPath());
  const ws = workspaceConfigPath ? readJson(workspaceConfigPath) : null;
  const merge = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const [name, cfg] of Object.entries(obj.mcpServers || {})) {
      if (cfg && typeof cfg === "object") servers[name] = cfg;
    }
  };
  merge(ws); // workspace first so user cannot shadow it
  merge(user);
  return servers;
}
export function resetServers() {
  servers = null;
}
export function serverNames() {
  return Object.keys(loadServers());
}

// Approval lives in the user config (fc-approvals key), never in repo files.
function approvalFile() {
  return userConfigPath || defaultUserPath();
}
function readApprovals() {
  try {
    const j = JSON.parse(fs.readFileSync(approvalFile(), "utf8"));
    return (j && j.approvedMCP) || {};
  } catch {
    return {};
  }
}
function writeApprovals(approved) {
  const p = approvalFile();
  let j = {};
  try {
    j = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    j = {};
  }
  j.approvedMCP = approved;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n", { mode: 0o600 });
  } catch {}
}
export function approveServer(name, yes) {
  const a = readApprovals();
  if (yes) a[name] = true;
  else delete a[name];
  writeApprovals(a);
}
export function isApproved(name) {
  const userCfg = readJson(userConfigPath || defaultUserPath()) || {};
  if (userCfg.mcpServers && userCfg.mcpServers[name]) return true;
  return !!readApprovals()[name];
}

// ---------- transport: Streamable HTTP (same shape as github-mcp) ----------
async function httpPost(server, body) {
  const cfg = loadServers()[server];
  const url = cfg.url;
  const headers = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "MCP-Protocol-Version": state.get(server)?.protocolVersion || CLIENT_PROTOCOL_VERSION,
  };
  for (const [k, v] of Object.entries(cfg.headers || {})) {
    headers[k] = String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] || "");
  }
  const sid = state.get(server)?.sessionId;
  if (sid) headers["Mcp-Session-Id"] = sid;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e) {
    throw new Error("Could not reach MCP server (network or CORS).");
  } finally {
    clearTimeout(timer);
  }
  const nsid = res.headers.get("Mcp-Session-Id");
  if (nsid) {
    const st = state.get(server) || {};
    st.sessionId = nsid;
    state.set(server, st);
  }
  if (!res.ok) throw new Error(`MCP server returned HTTP ${res.status}`);
  return await res.text();
}

async function httpRequest(server, method, params) {
  const id = nextId++;
  const text = await httpPost(server, { jsonrpc: "2.0", id, method, params });
  return extractMcpMessage(text, id);
}

// ---------- transport: stdio ----------
function stdioPost(server, body) {
  return new Promise((resolve, reject) => {
    const st = state.get(server);
    const child = st.child;
    if (!child || child.exitCode !== null || child.killed) {
      reject(new Error("MCP server process is not running."));
      return;
    }
    const id = nextId++;
    const msg = { jsonrpc: "2.0", id, method: body.method, params: body.params };
    const pending = st.pending || new Map();
    st.pending = pending;
    pending.set(id, { resolve, reject });
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("MCP server request timed out."));
    }, REQUEST_TIMEOUT_MS);
    pending.get(id).timer = timer;
    child.stdin.write(JSON.stringify(msg) + "\n");
  });
}

function spawnStdio(server) {
  const cfg = loadServers()[server];
  const env = { ...process.env };
  for (const [k, v] of Object.entries(cfg.env || {})) {
    env[k] = String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => process.env[name] || "");
  }
  const child = spawn(cfg.command, cfg.args || [], { env, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d.toString();
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const st = state.get(server);
      const pending = st && st.pending;
      if (!pending) continue;
      const p = pending.get(msg.id);
      if (!p) continue;
      clearTimeout(p.timer);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || "MCP request failed"));
      else p.resolve(msg.result);
    }
  });
  child.stderr.on("data", () => {});
  child.on("exit", () => {
    const st = state.get(server);
    if (st) {
      st.child = null;
      st.status = { state: "failed", detail: "process exited", toolCount: st.status?.toolCount || 0 };
    }
    for (const p of Array.from((st && st.pending) || []).map(([, v]) => v)) {
      clearTimeout(p.timer);
      p.reject(new Error("MCP server process exited."));
    }
    if (st) st.pending = new Map();
  });
  return child;
}

function stdioNotify(server, method, params) {
  const st = state.get(server);
  const child = st && st.child;
  if (!child || child.exitCode !== null || child.killed) return Promise.resolve();
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  } catch {}
  return Promise.resolve();
}

async function stdioRequest(server, method, params) {
  let st = state.get(server);
  if (!st || !st.child || st.child.exitCode !== null || st.child.killed) {
    st = state.get(server) || {};
    st.child = spawnStdio(server);
    state.set(server, st);
    await new Promise((r) => setTimeout(r, 150)); // let the process boot
  }
  return stdioPost(server, { method, params });
}

// ---------- session + discovery ----------
async function connect(server) {
  const cfg = loadServers()[server];
  const st = state.get(server) || {};
  st.sessionId = null;
  st.protocolVersion = CLIENT_PROTOCOL_VERSION;
  state.set(server, st);
  let info;
  if (cfg.type === "http" || cfg.url) {
    info = await httpRequest(server, "initialize", {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "FreeCode", version: "1.0" },
    });
    if (info && typeof info.protocolVersion === "string") st.protocolVersion = info.protocolVersion;
    await httpPost(server, { jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
  } else {
    info = await stdioRequest(server, "initialize", {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "FreeCode", version: "1.0" },
    });
    if (info && typeof info.protocolVersion === "string") st.protocolVersion = info.protocolVersion;
    await stdioNotify(server, "notifications/initialized").catch(() => {});
  }
}

async function listTools(server) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_TOOL_PAGES && out.length < MAX_TOOLS; page++) {
    let result;
    const cfg = loadServers()[server];
    if (cfg.type === "http" || cfg.url) result = await httpRequest(server, "tools/list", cursor ? { cursor } : {});
    else result = await stdioRequest(server, "tools/list", cursor ? { cursor } : {});
    for (const t of (result && result.tools) || []) {
      if (!t || typeof t.name !== "string" || !t.name) continue;
      out.push({
        name: t.name,
        description: String(t.description || ""),
        inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
      });
      if (out.length >= MAX_TOOLS) break;
    }
    cursor = result && result.nextCursor;
    if (!cursor) break;
  }
  return out;
}

function toFunctionTools(server, list) {
  return list.map((t) => ({
    type: "function",
    function: {
      name: toolName(server, t.name),
      description: (t.description || t.name).slice(0, 900),
      parameters: t.inputSchema,
    },
  }));
}

let connecting = new Map();
export async function cmTools() {
  const names = serverNames();
  const approved = names.filter((n) => isApproved(n));
  const out = [];
  for (const server of approved) {
    try {
      let st = state.get(server);
      if (!st || !st.tools) {
        if (connecting.has(server)) await connecting.get(server);
        else {
          const job = (async () => {
            try {
              await connect(server);
              const list = await listTools(server);
              const st2 = state.get(server) || {};
              st2.tools = list;
              st2.status = { state: "connected", detail: "", toolCount: list.length };
              state.set(server, st2);
            } catch (e) {
              const st3 = state.get(server) || {};
              st3.status = { state: "failed", detail: String((e && e.message) || e).slice(0, 120), toolCount: 0 };
              state.set(server, st3);
            }
          })();
          connecting.set(server, job);
          try {
            await job;
          } finally {
            connecting.delete(server);
          }
        }
      }
      st = state.get(server);
      if (st && st.tools) out.push(...toFunctionTools(server, st.tools));
    } catch {
      /* leave status failed */
    }
  }
  return out;
}

export async function cmCall(prefixed, args) {
  const r = rawNames(prefixed);
  if (!r) return { error: `Unknown tool "${prefixed}".` };
  const server = Object.keys(loadServers()).find((n) => slug(n) === r.server);
  if (!server) return { error: `Unknown MCP server "${r.server}".` };
  if (!isApproved(server)) return { error: `MCP server "${server}" is not approved. Run /mcp approve ${server}.` };
  const cfg = loadServers()[server];
  const st = state.get(server);
  if (!st || !st.tools) {
    await cmTools();
  }
  const id = nextId++;
  let result;
  try {
    if (cfg.type === "http" || cfg.url) {
      const text = await httpPost(server, { jsonrpc: "2.0", id, method: "tools/call", params: { name: r.tool, arguments: args || {} } });
      result = extractMcpMessage(text, id);
    } else {
      const stc = state.get(server);
      if (!stc || !stc.child || stc.child.exitCode !== null || stc.child.killed) {
        await connect(server); // respawn + handshake before the call
      }
      result = await stdioRequest(server, "tools/call", { name: r.tool, arguments: args || {} });
    }
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
  if (result && result.isError) {
    return { error: extractToolText(result) || "MCP tool reported an error." };
  }
  return { output: extractToolText(result) };
}

export function cmStatus(server) {
  const st = state.get(server);
  if (!isApproved(server)) return { state: "pending", detail: "Pending approval", toolCount: 0 };
  if (!st || !st.status) return { state: "idle", detail: "", toolCount: 0 };
  return { ...st.status };
}

// Merge a { mcpServers: {...} } block into the workspace config file
// (.freecode/mcp.json). Returns how many servers were added.
export function addServer(config) {
  if (!config || typeof config !== "object" || !config.mcpServers || typeof config.mcpServers !== "object") {
    throw new Error('Expected {"mcpServers":{"name":{"command":...|"url":...}}}.');
  }
  const p = workspaceConfigPath;
  if (!p) throw new Error("No workspace MCP config path configured.");
  let j = {};
  try {
    j = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    j = {};
  }
  j.mcpServers = j.mcpServers || {};
  let added = 0;
  for (const [name, cfg] of Object.entries(config.mcpServers)) {
    if (!cfg || typeof cfg !== "object") continue;
    if (!cfg.url && !cfg.command) throw new Error(`Server "${name}" needs "command" (stdio) or "url" (http).`);
    j.mcpServers[name] = cfg;
    added++;
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n", "utf8");
  resetServers();
  return added;
}

export function listReport() {
  const names = serverNames();
  if (!names.length) return "No custom MCP servers configured.";
  const icon = { connected: "✔", failed: "✘", pending: "⏸", idle: "…" };
  return names
    .map((n) => {
      const s = cmStatus(n);
      const tail =
        s.state === "pending"
          ? `  (run /mcp approve ${n})`
          : s.detail
            ? `  (${s.detail})`
            : s.toolCount
              ? `  ${s.toolCount} tools`
              : "";
      return `${icon[s.state] || "•"} ${n}${tail}`;
    })
    .join("\n");
}

export function endAll() {
  for (const [server, st] of state) {
    if (st.child) {
      try {
        st.child.kill();
      } catch {}
      st.child = null;
    }
    const cfg = loadServers()[server];
    if (cfg && (cfg.type === "http" || cfg.url) && st.sessionId && st.token) {
      // best-effort DELETE session
      fetch(cfg.url, {
        method: "DELETE",
        headers: { "Mcp-Session-Id": st.sessionId, "MCP-Protocol-Version": st.protocolVersion },
        keepalive: true,
      }).catch(() => {});
    }
  }
}
