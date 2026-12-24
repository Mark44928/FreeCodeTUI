// Shared MCP (Model Context Protocol) helpers — pure, no transport. Used by
// the GitHub and Wolfram remote-MCP clients: JSON-RPC unwrapping, response
// extraction from plain JSON or SSE bodies, and CallToolResult → text.

// A giant file dump must not eat the model's context window.
const MAX_RESULT_CHARS = 24000;

// Unwrap one JSON-RPC response; throw on a protocol-level error.
function unwrapMcp(msg) {
  if (!msg || typeof msg !== "object") throw new Error("malformed MCP response");
  if (msg.error) {
    const e = new Error(msg.error.message || "MCP request failed");
    e.code = msg.error.code;
    throw e;
  }
  return msg.result;
}

// Extract this request's response from a body that is plain JSON or an SSE
// stream (blank-line separated "data:" events; unrelated notifications are
// skipped while waiting for our id).
export function extractMcpMessage(bodyText, id) {
  const text = String(bodyText || "").trim();
  if (!text) throw new Error("empty MCP response");
  const isSse = /^event:/m.test(text) || /^data:/m.test(text) || /\ndata:/m.test(text);
  if (isSse) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        continue;
      }
      if (msg && msg.id === id) return unwrapMcp(msg);
    }
    throw new Error("MCP server did not answer this request");
  }
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    throw new Error("MCP server sent a non-JSON response");
  }
  if (!msg || msg.id !== id) throw new Error("MCP server answered a different request");
  return unwrapMcp(msg);
}

// Turn a CallToolResult into text for the model. Tool-level errors (isError)
// are handed back as actionable text so the model can self-correct (spec),
// instead of throwing; oversized results are truncated.
export function extractToolText(result) {
  if (!result || typeof result !== "object") return "";
  const parts = [];
  for (const c of Array.isArray(result.content) ? result.content : []) {
    if (c && c.type === "text" && typeof c.text === "string") parts.push(c.text);
    else if (c && c.type && c.type !== "text") parts.push(`[${c.type} content omitted]`);
  }
  if (!parts.length && result.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(result.structuredContent));
    } catch {
      /* no-op */
    }
  }
  let text = parts.join("\n").trim();
  if (!text) text = result.isError === true ? "MCP tool reported an error." : "(empty result)";
  if (text.length > MAX_RESULT_CHARS) {
    text = text.slice(0, MAX_RESULT_CHARS) + `\n…[truncated at ${MAX_RESULT_CHARS} characters]`;
  }
  return text;
}
