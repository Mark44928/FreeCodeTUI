// GitHub MCP client — talks to GitHub's official remote MCP server
// (https://api.githubcopilot.com/mcp/, Streamable HTTP transport) with the
// user's personal access token, discovered live: tools come from tools/list
// at runtime, never a hardcoded list. Results flow back through the normal
// tool loop (core.runTool → ghCall). The token stays in this browser and is
// sent only to api.githubcopilot.com; it never enters chats, exports, share
// links or console output.
//
// Protocol facts (verified against the MCP spec + github/github-mcp-server
// docs): initialize handshake with protocol-version negotiation, the
// Mcp-Session-Id response header is echoed on later requests, MCP-Protocol-
// Version header on all post-initialize requests, responses arrive as plain
// JSON or text/event-stream, tools/call results carry content[] + isError.

export const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";

import { extractMcpMessage, extractToolText } from "./mcp.js";
// Re-exported for existing callers/tests; the helpers live in js/mcp.js.
export { extractMcpMessage, extractToolText } from "./mcp.js";

// Latest MCP revision this client speaks; the server answers initialize with
// the version it supports and we follow it (spec: version negotiation).
const CLIENT_PROTOCOL_VERSION = "2025-11-25";
const GH_PREFIX = "gh_";
// Matches the app's tool-call timeout (chat.js TOOL_MS = 20s).
const REQUEST_TIMEOUT_MS = 20000;
// Bounds on discovery so a chatty server can't spin the page.
const MAX_TOOL_PAGES = 6;
const MAX_TOOLS = 60;

let token = "";
let readonly = true; // safe default: the model can only read unless opted out
let sessionId = null;
let protocolVersion = CLIENT_PROTOCOL_VERSION;
let tools = null; // discovered MCP tools (null = not fetched for this config)
let cacheKey = ""; // token|readonly the cache belongs to
let connecting = null; // in-flight connect job (dedupes concurrent callers)
let nextId = 1;
let status = { state: "idle", detail: "", toolCount: 0 };

// ---------- name mapping (gh_ prefix keeps built-in tool names collision-free) ----------
export function ghToolName(mcpName) {
  return GH_PREFIX + mcpName;
}
export function ghRawName(prefixed) {
  return String(prefixed || "").startsWith(GH_PREFIX)
    ? String(prefixed).slice(GH_PREFIX.length)
    : String(prefixed || "");
}

// ---------- configuration ----------
function endSession() {
  const sid = sessionId;
  sessionId = null;
  if (sid && token) {
    // Best effort: tell the server we're done with the session.
    fetch(GITHUB_MCP_URL, {
      method: "DELETE",
      headers: {
        Authorization: "Bearer " + token,
        "Mcp-Session-Id": sid,
        "MCP-Protocol-Version": protocolVersion,
        Accept: "application/json, text/event-stream",
      },
      keepalive: true,
    }).catch(() => {});
  }
}

export function ghSetToken(t) {
  const next = String(t || "").trim();
  if (next === token) return;
  endSession();
  token = next;
  tools = null;
  cacheKey = "";
  connecting = null;
  status = next
    ? { state: "idle", detail: "Token saved — GitHub tools load on first use.", toolCount: 0 }
    : { state: "idle", detail: "", toolCount: 0 };
}

export function ghSetReadonly(b) {
  const next = !!b;
  if (next === readonly) return;
  endSession();
  readonly = next;
  tools = null;
  cacheKey = "";
  connecting = null;
  if (token) status = { state: "idle", detail: "Token saved — GitHub tools load on first use.", toolCount: 0 };
}

export function ghStatus() {
  return { ...status };
}

// ---------- transport ----------
function mcpHeaders() {
  const h = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "MCP-Protocol-Version": protocolVersion,
  };
  if (token) h.Authorization = "Bearer " + token;
  if (sessionId) h["Mcp-Session-Id"] = sessionId;
  if (readonly) h["X-MCP-Readonly"] = "true";
  return h;
}

async function mcpPost(body) {
  if (!token) throw new Error("No GitHub token set.");
  const hadSession = !!sessionId;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(GITHUB_MCP_URL, {
      method: "POST",
      headers: mcpHeaders(),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(
      e && e.name === "AbortError"
        ? "GitHub MCP request timed out."
        : "Could not reach the GitHub MCP server (network or CORS)."
    );
  } finally {
    clearTimeout(timer);
  }
  const sid = res.headers.get("Mcp-Session-Id");
  if (sid) sessionId = sid;
  if (res.status === 401)
    throw new Error("GitHub rejected the token (401). Check the PAT in Settings → GitHub MCP.");
  if (res.status === 403)
    throw new Error("GitHub refused this request (403) — the token may lack permission.");
  if (res.status === 404 && hadSession) {
    const e = new Error("GitHub MCP session expired.");
    e.sessionExpired = true;
    throw e;
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub MCP returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text;
}

async function mcpRequest(method, params) {
  const id = nextId++;
  const text = await mcpPost({ jsonrpc: "2.0", id, method, params });
  return extractMcpMessage(text, id);
}

// ---------- session + discovery ----------
async function connect() {
  sessionId = null;
  protocolVersion = CLIENT_PROTOCOL_VERSION;
  const info = await mcpRequest("initialize", {
    protocolVersion: CLIENT_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "FreeCode", version: "1.0" },
  });
  if (info && typeof info.protocolVersion === "string") protocolVersion = info.protocolVersion;
  // Handshake notification: no response body to parse; failures are not worth surfacing.
  await mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
}

async function fetchTools() {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_TOOL_PAGES && out.length < MAX_TOOLS; page++) {
    const result = await mcpRequest("tools/list", cursor ? { cursor } : {});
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

function toFunctionTools(list) {
  return list.map((t) => ({
    type: "function",
    function: {
      name: ghToolName(t.name),
      description: (t.description || t.name).slice(0, 900),
      parameters: t.inputSchema,
    },
  }));
}

// Connect + list tools, cached per token|readonly. Resolves to [] on failure
// (the status carries the detail); concurrent callers share one handshake.
async function ensureTools() {
  if (!token) {
    tools = null;
    cacheKey = "";
    status = { state: "idle", detail: "", toolCount: 0 };
    return [];
  }
  const key = token + "|" + (readonly ? "ro" : "rw");
  if (tools && cacheKey === key) {
    status = { state: "connected", detail: `${tools.length} GitHub tools ready${readonly ? " (read-only)" : ""}`, toolCount: tools.length };
    return toFunctionTools(tools);
  }
  if (connecting && connecting.key === key) {
    try {
      await connecting.promise;
    } catch {
      /* status holds the error */
    }
    if (tools && cacheKey === key) return toFunctionTools(tools);
    return [];
  }
  const job = {
    key,
    promise: (async () => {
      status = { ...status, state: "checking", detail: "Connecting to GitHub MCP…" };
      try {
        await connect();
        const listed = await fetchTools();
        tools = listed;
        cacheKey = key;
        status = {
          state: "connected",
          detail: `${listed.length} GitHub tools ready${readonly ? " (read-only)" : ""}`,
          toolCount: listed.length,
        };
        return toFunctionTools(listed);
      } catch (e) {
        tools = null;
        cacheKey = "";
        status = { state: "error", detail: String((e && e.message) || e), toolCount: 0 };
        throw e;
      } finally {
        connecting = null;
      }
    })(),
  };
  connecting = job;
  try {
    return await job.promise;
  } catch {
    return [];
  }
}

// Function tools for streamChat: [] without a token or while disconnected.
export async function ghTools() {
  return ensureTools();
}

// Prewarm (Settings open / boot): returns the status after a connect attempt.
export async function ghWarm() {
  await ensureTools();
  return ghStatus();
}

async function callOnce(name, args) {
  const result = await mcpRequest("tools/call", { name, arguments: args });
  return extractToolText(result);
}

export async function ghCall(prefixedName, args) {
  if (!token) throw new Error("GitHub MCP needs a token — paste it in Settings → GitHub MCP.");
  const name = ghRawName(prefixedName);
  const safeArgs = args && typeof args === "object" ? args : {};
  await ensureTools();
  if (!tools) throw new Error("GitHub MCP is not connected: " + (status.detail || "unknown error"));
  try {
    return await callOnce(name, safeArgs);
  } catch (e) {
    if (!(e && e.sessionExpired)) throw e;
    // Session expired server-side: reconnect once and retry.
    sessionId = null;
    tools = null;
    cacheKey = "";
    connecting = null;
    await ensureTools();
    if (!tools) throw e;
    return await callOnce(name, safeArgs);
  }
}
