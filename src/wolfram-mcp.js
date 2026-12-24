// Wolfram Cloud MCP client — talks to Wolfram's hosted remote MCP server
// (https://agenttools.wolfram.com/mcp, Streamable HTTP transport). Free and
// keyless: no account, no token — and CORS-open (OPTIONS allows POST with
// the MCP headers). Tools are discovered live from tools/list at runtime,
// never a hardcoded list: WolframAlpha, WolframLanguageEvaluator,
// WolframContext. Results flow back through the normal tool loop
// (core.runTool → wfCall).
//
// Protocol facts (verified live against the server, 2026-12-21): initialize
// negotiates the protocol version (server picks 2025-03-26), the
// Mcp-Session-Id response header is echoed on later requests,
// MCP-Protocol-Version goes on all post-initialize requests, responses
// arrive as plain JSON or text/event-stream, tools/call results carry
// content[] + isError.

import { extractMcpMessage, extractToolText } from "./mcp.js";

export const WOLFRAM_MCP_URL = "https://agenttools.wolfram.com/mcp";

// Latest MCP revision this client speaks; the server answers initialize with
// the version it supports and we follow it (spec: version negotiation).
const CLIENT_PROTOCOL_VERSION = "2025-11-25";
const WF_PREFIX = "wf_";
// Matches the app's tool-call timeout (chat.js TOOL_MS = 20s).
const REQUEST_TIMEOUT_MS = 20000;
// Bounds on discovery so a chatty server can't spin the page.
const MAX_TOOL_PAGES = 6;
const MAX_TOOLS = 60;

let sessionId = null;
let protocolVersion = CLIENT_PROTOCOL_VERSION;
let tools = null; // discovered MCP tools (null = not fetched yet)
let connecting = null; // in-flight connect job (dedupes concurrent callers)
let nextId = 1;
let status = { state: "idle", detail: "", toolCount: 0 };

// ---------- name mapping (wf_ prefix keeps built-in tool names collision-free) ----------
export function wfToolName(mcpName) {
  return WF_PREFIX + mcpName;
}
export function wfRawName(prefixed) {
  return String(prefixed || "").startsWith(WF_PREFIX)
    ? String(prefixed).slice(WF_PREFIX.length)
    : String(prefixed || "");
}

export function wfStatus() {
  return { ...status };
}

// ---------- transport ----------
function mcpHeaders() {
  const h = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "MCP-Protocol-Version": protocolVersion,
  };
  if (sessionId) h["Mcp-Session-Id"] = sessionId;
  return h;
}

async function mcpPost(body) {
  const hadSession = !!sessionId;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(WOLFRAM_MCP_URL, {
      method: "POST",
      headers: mcpHeaders(),
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(
      e && e.name === "AbortError"
        ? "Wolfram MCP request timed out."
        : "Could not reach the Wolfram MCP server (network or CORS)."
    );
  } finally {
    clearTimeout(timer);
  }
  const sid = res.headers.get("Mcp-Session-Id");
  if (sid) sessionId = sid;
  if (res.status === 404 && hadSession) {
    const e = new Error("Wolfram MCP session expired.");
    e.sessionExpired = true;
    throw e;
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`Wolfram MCP returned HTTP ${res.status}: ${text.slice(0, 200)}`);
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
      name: wfToolName(t.name),
      description: (t.description || t.name).slice(0, 900),
      parameters: t.inputSchema,
    },
  }));
}

// Connect + list tools once per page load. Resolves to [] on failure (the
// status carries the detail); concurrent callers share one handshake.
async function ensureTools() {
  if (tools) return toFunctionTools(tools);
  if (connecting) {
    try {
      await connecting;
    } catch {
      /* status holds the error */
    }
    return tools ? toFunctionTools(tools) : [];
  }
  const job = (async () => {
    status = { state: "checking", detail: "Connecting to Wolfram MCP…", toolCount: 0 };
    try {
      await connect();
      const listed = await fetchTools();
      tools = listed;
      status = { state: "connected", detail: `${listed.length} Wolfram tools ready`, toolCount: listed.length };
      return listed;
    } catch (e) {
      tools = null;
      status = { state: "error", detail: String((e && e.message) || e), toolCount: 0 };
      throw e;
    } finally {
      connecting = null;
    }
  })();
  connecting = job;
  try {
    await job;
  } catch {
    /* status holds the error */
  }
  return tools ? toFunctionTools(tools) : [];
}

// Function tools for streamChat: [] while disconnected or on failure.
export async function wfTools() {
  return ensureTools();
}

async function callOnce(name, args) {
  const result = await mcpRequest("tools/call", { name, arguments: args });
  return extractToolText(result);
}

export async function wfCall(prefixedName, args) {
  const name = wfRawName(prefixedName);
  const safeArgs = args && typeof args === "object" ? args : {};
  await ensureTools();
  if (!tools) throw new Error("Wolfram MCP is not connected: " + (status.detail || "unknown error"));
  try {
    return await callOnce(name, safeArgs);
  } catch (e) {
    if (!(e && e.sessionExpired)) throw e;
    // Session expired server-side: reconnect once and retry.
    sessionId = null;
    tools = null;
    connecting = null;
    await ensureTools();
    if (!tools) throw e;
    return await callOnce(name, safeArgs);
  }
}
