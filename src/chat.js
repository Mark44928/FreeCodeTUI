// Chat runtime: streaming SSE, tool-call loop, file parts, retries. Browser only.
import * as core from "./core.js";

const RETRY = { 408: 1, 429: 2, 500: 1, 502: 1, 503: 2, 504: 1 };

// Z.ai overload codes (Exa/official docs): 1302 = concurrency limit (1 on
// free Flash), 1305/1312 = platform shedding. Both are transient: retry
// with jittered backoff, then fail over to a sibling free model.
export function zaiOverloadCode(text) {
  const m = String(text || "").match(/\b(1302|1303|1305|1312)\b/);
  return m ? m[1] : null;
}
export function overloadBackoffMs(attempt, code) {
  const base = code === "1305" || code === "1312" ? 2500 : 1200;
  const exp = Math.min(15000, base * Math.pow(2, Math.max(0, attempt - 1)));
  return Math.round(exp + Math.random() * Math.min(1000, exp * 0.25));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function retryAfter(res, attempt) {
  const h = res.headers.get("retry-after");
  if (h) {
    const s = Number(h);
    if (!Number.isNaN(s)) return Math.min(15000, s * 1000);
    const when = Date.parse(h);
    if (!Number.isNaN(when)) return Math.min(15000, Math.max(500, when - Date.now()));
  }
  return Math.min(8000, 700 * Math.pow(2, attempt));
}

export class ChatError extends Error {
  constructor(message, { status = 0, kind = "unknown", retryable = false } = {}) {
    super(message);
    this.status = status;
    this.kind = kind;
    this.retryable = retryable;
  }
}

function classify(status, text) {
  const low = (text || "").toLowerCase();
  if (status === 401 || status === 403) return "auth";
  if (/model.*not found|unknown model|model.*does not exist|no such model/.test(low)) return "model";
  if (/context|too many tokens|maximum context/.test(low)) return "context";
  if (status === 429) return "rate";
  if (status >= 500) return "server";
  return "http";
}

// Build request messages, folding files/images into the last user message.
function attachmentParts(atts) {
  const parts = [];
  for (const f of atts || []) {
    const url = f.dataUrl || f.thumbDataUrl;
    if (f.kind === "image" && url) {
      parts.push({ type: "image_url", image_url: { url } });
    } else if (f.text) {
      parts.push({ type: "text", text: `\n\n--- File: ${f.name} ---\n${f.text}` });
    }
  }
  return parts;
}

export function buildMessages(history, files) {
  const msgs = history.map((m) => {
    // Reloaded messages keep thumbDataUrl only (full bytes are never stored);
    // expand stored attachments so images still reach the model.
    const parts = attachmentParts(m.attachments);
    if (parts.length) {
      return { role: m.role, content: [{ type: "text", text: typeof m.content === "string" ? m.content : "" }, ...parts] };
    }
    return { role: m.role, content: m.content };
  });
  if (files && files.length) {
    const last = msgs[msgs.length - 1];
    if (last && last.role === "user") {
      const existing = Array.isArray(last.content) ? last.content : [{ type: "text", text: typeof last.content === "string" ? last.content : "" }];
      last.content = [...existing, ...attachmentParts(files)];
    }
  }
  return msgs;
}

// Keep full message objects: assistant turns carrying tool_calls and tool
// results must survive round-trips or the model re-calls the tool forever.
// Gemini 3 tool calls carry extra_content.google.thought_signature, and
// Google rejects the tool-result follow-up with a 400 when it is not echoed
// verbatim on the first call. We preserve it at parse so toWire's spread
// carries it through.
export function toWire(messages) {
  return messages.map((m) => ({ ...m }));
}

// Capture a Gemini thought_signature from a streamed delta tool call or a
// plain-JSON message tool call. Shapes seen in the wild:
//   tc.extra_content.google.thought_signature (official OpenAI-compat)
//   tc.thought_signature / tc.thoughtSignature (flattened gateways)
//   tc.extra_content.thought_signature
function thoughtSignatureOf(tc) {
  if (!tc || typeof tc !== "object") return "";
  const g = tc.extra_content && tc.extra_content.google;
  return (
    (g && g.thought_signature) ||
    tc.thought_signature ||
    tc.thoughtSignature ||
    tc.reasoning_signature ||
    (tc.extra_content && tc.extra_content.thought_signature) ||
    ""
  );
}

function reasoningSignatureOf(obj) {
  if (!obj || typeof obj !== "object") return "";
  return obj.reasoning_signature || obj.reasoningSignature || "";
}

// Visible thinking can arrive as delta.reasoning (OpenRouter/Kilo),
// delta.reasoning_content (DeepSeek-native), or reasoning_details
// (reasoning.text / reasoning.summary). Details win to avoid duplicates.
export function extractReasoning(obj) {
  if (!obj || typeof obj !== "object") return "";
  const details = obj.reasoning_details;
  if (Array.isArray(details) && details.length) {
    return details
      .map((d) => (d.type === "reasoning.summary" ? d.summary : d.text) || "")
      .join("");
  }
  if (typeof obj.reasoning === "string") return obj.reasoning;
  if (typeof obj.reasoning_content === "string") return obj.reasoning_content;
  return "";
}

function reasoningMs(startedAt, endedAt) {
  return startedAt && endedAt ? endedAt - startedAt : 0;
}

// --- Textual tool-call fallback ---
// Some models (Nemotron via Kilo, others) emit calls as DSML-ish text in
// content instead of structured tool_calls. Without this, the raw markup
// leaks into the bubble and the promised tool never runs. Parse it,
// execute via handleTools, and strip any residue from visible text.
const TOOL_CALL_MARKERS = ["<｜DSML｜", "<tool_call>", "<function=", "<invoke", '{"tool_call"'];

export function looksLikeTextToolCall(text) {
  const t = String(text || "");
  return TOOL_CALL_MARKERS.some((m) => t.includes(m));
}

function coerceArg(raw, type) {
  const v = String(raw ?? "").trim();
  if (type === "number" || type === "integer") {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? (type === "integer" ? Math.round(n) : n) : v;
  }
  if (type === "boolean") return /^(true|1|yes)$/i.test(v);
  // Quoted JSON-ish strings arrive with surrounding quotes in DSML.
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    try { return JSON.parse(v.replace(/^'/, '"').replace(/'$/, '"')); } catch { return v.slice(1, -1); }
  }
  try { return JSON.parse(v); } catch { return v; }
}

export function parseTextToolCalls(text, knownNames) {
  const src = String(text || "");
  const names = new Set((knownNames || []).map((n) => String(n).toLowerCase()));
  const calls = [];
  const paramRe = /<[^>]*parameter[^>]*>([\s\S]*?)<\/[^>]*parameter\s*>/gi;
  const invokeRe = /<[^>]*invoke[^>]*name\s*=\s*["“”]?([\w.-]+)["“”]?[^>]*>([\s\S]*?)<\/[^>]*invoke\s*>/gi;
  let m;
  while ((m = invokeRe.exec(src)) !== null) {
    const name = m[1].trim();
    if (names.size && !names.has(name.toLowerCase())) continue;
    const inner = m[2] || "";
    const args = {};
    let pm;
    paramRe.lastIndex = 0;
    while ((pm = paramRe.exec(inner)) !== null) {
      const tag = pm[0];
      const nameAttr = tag.match(/name\s*=\s*["“”]?([\w.-]+)["“”]?/i)?.[1];
      if (!nameAttr) continue;
      const type = tag.match(/type\s*=\s*["“”]?([\w.-]+)["“”]?/i)?.[1];
      args[nameAttr] = coerceArg(pm[1], type);
    }
    calls.push({ name, args });
  }
  if (calls.length) return calls;
  // <tool_call>{"name":...,"arguments":{...}}</tool_call> JSON form.
  const jsonRe = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/gi;
  while ((m = jsonRe.exec(src)) !== null) {
    try {
      const obj = JSON.parse(m[1]);
      const name = obj.name || obj.tool || obj.function;
      if (!name) continue;
      if (names.size && !names.has(String(name).toLowerCase())) continue;
      let args = obj.arguments ?? obj.args ?? obj.parameters ?? {};
      if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
      calls.push({ name: String(name), args: args && typeof args === "object" ? args : {} });
    } catch { /* skip malformed */ }
  }
  return calls;
}

// Convert parsed textual tool calls into structured tool_calls objects the
// wire format accepts (same shape as native calls, random ids).
export function textCallsToStructured(parsed) {
  return parsed.map((c, i) => ({
    id: "textcall_" + i + "_" + Math.random().toString(36).slice(2, 8),
    type: "function",
    function: { name: c.name, arguments: JSON.stringify(c.args || {}) },
  }));
}

// Narration-only stall detector (Hermes/ironclaw pattern): the model
// promises tool work in prose, emits no tool_calls, and ends the turn.
// Exclusions keep genuine answers ("let me explain…") terminal.
const NARRATION_TAIL_RE = /\b(let me|i'll|i will|now i|i am now|i'm now|going to)\b[^.\n]{0,80}\b(search|fetch|pull|get|look up|check|browse|open|read|collect|find|use|call|run|execute|test|inspect|list|try|verify|probe|scan)\w*\b/i;
export function looksLikeNarrationOnly(text) {
  const t = String(text || "").trim();
  if (!t || t.length > 600) return false;
  if (/\b(let me explain|let me know|let me tell you|let me walk|i'll explain|i'll walk)\b/i.test(t)) return false;
  if (t.endsWith("?")) return false;
  const tail = t.slice(-400);
  return NARRATION_TAIL_RE.test(tail);
}
export const NARRATION_NUDGE =
  "[Continue now. Your last reply only announced what you were about to do and made no tool call. Either issue the structured tool call(s) now via the API tools channel, or give the final answer directly. Do not narrate intent again.]";
export function narrationNudge(toolNames) {
  const names = (toolNames || []).filter(Boolean).join(", ");
  return names ? `${NARRATION_NUDGE} Tools available: ${names}.` : NARRATION_NUDGE;
}

export const POST_TOOL_NUDGE =
  "[The tool results are in. Answer the user's question directly, in your own words, using them. Do not paste or repeat the raw tool output, and do not announce further searches.]";

// Remove any textual tool markup (and the open tail of an unterminated
// block) so it can never render, even when parsing/execution fails.
export function stripTextToolMarkup(text) {
  let t = String(text || "");
  t = t.replace(/<[^>]*tool_calls[\s\S]*?<\/[^>]*tool_calls\s*>/gi, " ");
  t = t.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, " ");
  t = t.replace(/<[^>]*invoke[\s\S]*?<\/[^>]*invoke\s*>/gi, " ");
  t = t.replace(/<function=[\s\S]*?<\/function\s*>/gi, " ");
  const cut = TOOL_CALL_MARKERS.reduce((acc, mk) => {
    const i = t.indexOf(mk);
    return i >= 0 ? Math.min(acc, i) : acc;
  }, t.length);
  if (cut < t.length) t = t.slice(0, cut);
  return t.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

// Gemini empty-reply ladder (Exa/Google docs): thought tokens count
// against max_tokens; hitting the cap mid-thinking returns empty with
// finish_reason MAX_TOKENS/length. Probe: a stream that produces no
// content despite reasoning, or an explicit length finish with no text.
export function isLengthFinish(finish) {
  return finish === "MAX_TOKENS" || finish === "length";
}
export function shouldRetryEmpty({ finish, text, calls, reasoning, stage }) {
  if (stage >= 3) return false;
  if (calls) return false;
  const t = String(text || "");
  if (t.trim()) return false;
  if (isLengthFinish(finish)) return true;
  // No finish signal (some proxies omit it): reasoning-only empty stream
  // is the same failure shape on Gemini gateways.
  return !!String(reasoning || "").trim();
}
export const EMPTY_RETRY_CAPS = [16384, 32768, 65536];

// Opt-in sampling parameters. Only fields the user actually set are written, so
// an untouched config changes nothing on the wire. repeat_penalty is the
// llama.cpp / LM Studio / Ollama spelling and repetition_penalty the vLLM /
// SGLang one; local servers drop unknown keys silently, so both travel together
// and 1.0 (off) is omitted.
export function applyGeneration(body, gen) {
  if (!gen || typeof gen !== "object") return body;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  if (num(gen.temperature)) body.temperature = gen.temperature;
  if (num(gen.topP)) body.top_p = gen.topP;
  if (num(gen.topK) && gen.topK > 0) body.top_k = Math.round(gen.topK);
  if (num(gen.frequencyPenalty)) body.frequency_penalty = gen.frequencyPenalty;
  if (num(gen.presencePenalty)) body.presence_penalty = gen.presencePenalty;
  if (num(gen.repeatPenalty) && gen.repeatPenalty !== 1) {
    body.repeat_penalty = gen.repeatPenalty;
    body.repetition_penalty = gen.repeatPenalty;
  }
  if (num(gen.seed)) body.seed = Math.trunc(gen.seed);
  const stop = String(gen.stop || "").trim();
  if (stop) {
    body.stop = stop
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 4);
  }
  if (gen.responseFormat === "json") body.response_format = { type: "json_object" };
  return body;
}

export async function streamChat(opts) {
  let {
    gateway,
    model,
    messages,
    effort,
    signal,
    tools = core.TOOLS,
    useTools = true,
    toolRunner = null,
    onToken,
    onReasoning = null,
    onRoundEnd = null,
    onTool,
    onToolResult = null,
    modelMeta = null,
    apiKey = "",
    maxTokens = 0,
    generation = null,
  } = opts;

  const outboundTools = gateway.id === "cohere" && core.cohereTools ? core.cohereTools(tools) : tools;
  let attempt = 0;
  // shortcut: server-side-tool fallback stages run once per call, not per round; upgrade to per-round if a later round 400s again.
  let serverToolStage = 0;
  let narrationNudges = 0; // bounded continuation (max 2/turn)
  let postToolNudges = 0; // bounded "answer from the tool results" nudge (max 1/turn)
  let emptyStage = 0; // Gemini empty-reply ladder stage (0=none, 1..3 retries)
  let capOverride = 0; // persistent max_tokens raise across rebuilt round bodies
  let overloadStage = 0; // Z.ai 1302/1305 backoff+fails stages
  let carried = "";        // text seen in earlier rounds (e.g. a preamble)
  let lastToolResult = ""; // fallback so a silent final round never shows nothing
  const toolSources = [];  // web_search results, chronological ([n] citation mapping)
  let reasoning = "";      // visible thinking trace (streamed or whole)
  let reasoningStartedAt = 0;
  let reasoningEndedAt = 0;
  const noteReasoning = (chunk) => {
    if (!chunk) return;
    if (!reasoningStartedAt) reasoningStartedAt = Date.now();
    reasoningEndedAt = Date.now();
    reasoning += chunk;
    if (onReasoning) onReasoning(chunk);
  };
  const finishRound = () => {
    if (onRoundEnd) onRoundEnd(reasoning);
    reasoning = "";
    reasoningStartedAt = 0;
    reasoningEndedAt = 0;
  };
  // tool loop: real coding tasks need many inspect/edit/test rounds
  for (let round = 0; round < 24; round++) {
    const isGem = core.isGeminiModelId ? core.isGeminiModelId(model) : /(^|\/)gemini(-|$|[@:\s])/i.test(String(model || ""));
    const nativeCap = (modelMeta && modelMeta.maxOut) || 0;
    // Output cap: the empty-ladder override, else the model's published limit,
    // else the user's explicit setting. 0 = no cap — omit max_tokens and let the
    // provider use its own max (LibreChat/Open WebUI behavior). Gemini always
    // gets at least 65536 so minimal thinking can never starve the answer.
    const outCap = capOverride || (isGem ? Math.max(nativeCap, 65536) : nativeCap || (maxTokens > 0 ? maxTokens : 0));
    const body = {
      model,
      messages: toWire(messages),
      stream: true,
      ...(outCap > 0 ? { max_tokens: outCap } : {}),
      ...(gateway.id === "google" || gateway.reasoningParams === false
        ? {}
        : modelMeta
          ? core.reasoningParams(modelMeta, gateway)
          : { include_reasoning: true }),
    };
    if (useTools) {
      body.tools = outboundTools;
      // Gemini 3 mixes built-in tools (Google Search grounding injected by
      // the gateway) with function calling: without this flag the request
      // 400s with "enable tool_config.include_server_side_tool_invocations".
      // The accepted request shape differs by gateway:
      //   OpenRouter: top-level snake_case boolean (translated upstream).
      //   Requesty: nested snake_case tool_config (passthrough), Gemini routes only.
      //   Direct Google OpenAI-compat: rejects every shape (Unknown name),
      //     and this app never sends built-in tools, so send nothing there.
      // Scope to Gemini models on those gateways only.
      const isGeminiComboGateway = isGem && (gateway.id === "openrouter" || gateway.id === "requesty");
      // Mixed built-in + function tools require Gemini's VALIDATED mode;
      // AUTO is incompatible once server-side invocations are enabled.
      body.tool_choice = isGeminiComboGateway ? "validated" : "auto";
      if (isGem && gateway.id === "openrouter") {
        body.include_server_side_tool_invocations = true;
      }
      if (isGem && gateway.id === "requesty") {
        body.tool_config = { include_server_side_tool_invocations: true };
      }
    }
    if (emptyStage >= 3) { delete body.include_reasoning; delete body.reasoning_effort; }
    if (emptyStage < 3) {
      const liteDefault = isGem && /lite/i.test(String(model || "")) && !effort;
      core.applyEffort(body, liteDefault ? "minimal" : effort, gateway);
    }
    applyGeneration(body, generation);

    // Timeouts are silence-based (like production chat UIs), never a hard
    // wall-clock kill: the picked model runs until it answers, errors, or
    // the user stops it. Only long TOTAL silence fails the attempt.
    const FIRST_EVENT_MS = 90_000;
    const SILENCE_MS = 180_000;
    let silenceTimer = null;
    const armSilence = (ms) => {
      if (silenceTimer) clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        try { ctrl.abort(); } catch {}
        silenceErr = new ChatError(
          `${lastToolResult ? "The model stalled after the tool ran" : "No response from " + model} for ${Math.round(ms / 1000)}s. It may be overloaded — tap Retry to try again, or pick another model.`,
          { kind: "timeout" }
        );
      }, ms);
    };
    let silenceErr = null;
    const ctrl = new AbortController();
    const clearSilence = () => { if (silenceTimer) clearTimeout(silenceTimer); };
    try {
    let res;
    for (;;) {
      armSilence(FIRST_EVENT_MS);
      const effSignal = signal
        ? (typeof AbortSignal !== "undefined" && AbortSignal.any ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal)
        : ctrl.signal;
      try {
        const proxyList = gateway.proxyPosts && gateway.proxyPosts.length ? gateway.proxyPosts : gateway.proxyPost ? [gateway.proxyPost] : [""];
        let lastProxyErr = null;
        res = null;
        for (const px of proxyList) {
          const gwBase = core.gatewayBase ? core.gatewayBase(gateway, apiKey) : gateway.base;
          const chatUrl = px ? core.proxyUrl(px, gwBase + "/chat/completions") : gwBase + "/chat/completions";
          try {
            res = await fetch(chatUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json", ...(core.gatewayHeaders ? core.gatewayHeaders(gateway, apiKey) : {}) },
              body: JSON.stringify(body),
              signal: effSignal,
            });
            // Proxy shells (522/405/HTML) are not upstream answers: rotate.
            if (proxyList.length > 1 && res.status >= 500) {
              const peek = await res.clone().text().catch(() => "");
              if (/<html|cloudflare|405|method_not_allowed/i.test(peek)) {
                lastProxyErr = new Error("proxy HTTP " + res.status);
                res = null;
                continue;
              }
            }
            break; // any genuine HTTP response ends proxy rotation
          } catch (perr) {
            lastProxyErr = perr;
            res = null;
            if (signal && signal.aborted) throw perr;
            if (silenceErr) throw silenceErr;
            continue; // try next proxy
          }
        }
        if (!res) throw lastProxyErr || new Error("all proxies failed");
      } catch (err) {
        clearSilence();
        if (signal && signal.aborted) throw err;
        if (silenceErr) throw silenceErr;
        if (err.name === "AbortError" || err.name === "TimeoutError") {
          throw new ChatError("Request timed out. Tap Retry, or pick another model.", {
            kind: "timeout",
          });
        }
        const hint =
          gateway.browserOk === false
            ? "This gateway sends no CORS headers, so browsers usually block it — switch to a Kilo model."
            : "Check your connection and try again.";
        throw new ChatError("Network error talking to " + gateway.name + ". " + hint, {
          kind: "network",
        });
      }
      clearSilence();
      if (silenceErr) throw silenceErr;
      if (res.ok) break;
      const text = await res.text().catch(() => "");
      // Some Requesty routes strip/ignore tool_config and ask for the flag
      // anyway. Staged downgrade, each stage once per call, then the normal
      // error path: (1) top-level flag + validated, (2) no flag + auto,
      // (3) no tools at all (text-only) so the chat still answers.
      if (text.includes("include_server_side_tool_invocations") && serverToolStage < 3) {
        serverToolStage += 1;
        if (serverToolStage === 1) {
          delete body.tool_config;
          body.include_server_side_tool_invocations = true;
        } else if (serverToolStage === 2) {
          delete body.tool_config;
          delete body.include_server_side_tool_invocations;
          if (body.tool_choice === "validated") body.tool_choice = "auto";
        } else {
          delete body.tools;
          delete body.tool_choice;
          delete body.tool_config;
          delete body.include_server_side_tool_invocations;
        }
        continue;
      }
      if (useTools && /\btools?\b/i.test(text) && /(not supported|unsupported|does not support|not allowed)/i.test(text)) {
        useTools = false;
        delete body.tools;
        delete body.tool_choice;
        continue;
      }
      const oCode = gateway.id === "zai" ? zaiOverloadCode(text) : null;
      if (oCode && overloadStage < 3) {
        overloadStage += 1;
        if (overloadStage === 3) {
          // Sibling failover from the live gateway roster (catalog order):
          // rotate to the next listed free model for THIS gateway, derived
          // at runtime — no model ids hardcoded here either.
          const sibs = (gateway._rosterIds || []).filter((x) => x !== body.model);
          if (sibs.length) body.model = sibs[0];
        }
        await sleep(overloadBackoffMs(overloadStage, oCode));
        continue;
      }
      const kind = classify(res.status, text);
      const canRetry = ["rate", "server", "http"].includes(kind) || !!RETRY[res.status];
      if (canRetry && attempt < 2) {
        attempt += 1;
        await sleep(retryAfter(res, attempt));
        continue;
      }
      throw new ChatError(explainError(res.status, kind, text, gateway.id), {
        status: res.status,
        kind,
        retryable: !!RETRY[res.status],
      });
    }

    // streaming parse (SSE) or plain JSON (some proxies ignore stream)
    const ctype = res.headers.get("content-type") || "";
    if (!ctype.includes("text/event-stream")) {
      const data = await res.json().catch(() => ({}));
      const msg = data.choices && data.choices[0] && data.choices[0].message;
      if (!msg) throw new ChatError("Gateway returned an unexpected payload.", { kind: "parse" });
      if (msg.tool_calls && msg.tool_calls.length) {
        if (silenceErr) throw silenceErr;
        // A preamble alongside native tool calls is user-visible progress;
        // stream it instead of swallowing it with the tool round.
        if (msg.content) onToken(String(msg.content));
        // Same Gemini signature preservation as the SSE path: normalize any
        // flattened signature onto the canonical extra_content shape.
        for (const tc of msg.tool_calls) {
          const sig = thoughtSignatureOf(tc);
          if (sig && !(tc.extra_content && tc.extra_content.google && tc.extra_content.google.thought_signature)) {
            tc.extra_content = { ...(tc.extra_content || {}), google: { thought_signature: sig } };
          }
        }
        const handled = await handleTools(msg.tool_calls, messages, onTool, reasoningSignatureOf(msg), toolSources, onToolResult, toolRunner);
        if (handled) {
          lastToolResult = handled;
          narrationNudges = 0;
          emptyStage = 0;
          overloadStage = 0;
          finishRound();
          continue;
        }
      }
      const plainFinish = data.choices?.[0]?.finish_reason || "";
      noteReasoning(extractReasoning(msg));
      let text = msg.content || "";
      if (useTools && looksLikeTextToolCall(text)) {
        const parsed = parseTextToolCalls(text, (tools || []).map((t) => t.function?.name));
        const visible = stripTextToolMarkup(text);
        if (visible) onToken(visible);
        if (parsed.length) {
          const handled = await handleTools(textCallsToStructured(parsed), messages, onTool, reasoningSignatureOf(msg), toolSources, onToolResult, toolRunner);
          if (handled) {
            lastToolResult = handled;
            finishRound();
            continue;
          }
        }
        text = visible;
      } else if (text) {
        onToken(text);
      }
      if (useTools && narrationNudges < 2 && looksLikeNarrationOnly(text)) {
        narrationNudges += 1;
        messages.push({ role: "assistant", content: text || null });
        messages.push({
          role: "user",
          content: narrationNudge((tools || []).map((t) => t.function?.name)),
        });
        finishRound();
        continue;
      }
      const merged = [carried, text].filter(Boolean).join("\n\n");
      if (lastToolResult && postToolNudges < 1 && !merged.trim()) {
        postToolNudges += 1;
        messages.push({ role: "user", content: POST_TOOL_NUDGE });
        finishRound();
        continue;
      }
      const finalText = merged;
      if (finalText && finalText.trim()) {
        return { text: finalText, model: data.model || model, reasoning, reasoningMs: reasoningMs(reasoningStartedAt, reasoningEndedAt), sources: toolSources };
      }
      if (shouldRetryEmpty({ finish: plainFinish, text, calls: false, reasoning, stage: emptyStage })) {
        emptyStage += 1;
        capOverride = EMPTY_RETRY_CAPS[emptyStage - 1];
        if (emptyStage === 3) useTools = false;
        continue;
      }
      // A silent final round after a tool ran: show what the tool found
      // instead of erroring (and failing over to another model).
      if (lastToolResult.trim()) {
        return { text: lastToolResult, model: data.model || model, reasoning, reasoningMs: reasoningMs(reasoningStartedAt, reasoningEndedAt), sources: toolSources };
      }
      throw new ChatError("This model returned an empty reply. Tap Retry, or pick another model.", {
        kind: "empty",
      });
    }

    const reader = res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
    const dec = new TextDecoder();
    let buf = "";
    let text = "";
    let reasoningSignature = "";
    const toolCalls = new Map();
    if (!res.body || typeof res.body.getReader !== "function") {
      // Body-less responses (204/proxied empty): treat as plain JSON text.
      // Declared above — this block assigns text/toolCalls before the read
      // loop, so touching them here would hit the temporal dead zone.
      const data = await res.json().catch(() => ({}));
      const msg = data.choices?.[0]?.message;
      if (msg?.content) {
        noteReasoning(extractReasoning(msg));
        text = msg.content;
      }
      if (msg?.tool_calls?.length) {
        if (msg.content) onToken(String(msg.content));
        for (const tc of msg.tool_calls) {
          toolCalls.set(tc.id || String(toolCalls.size), { id: tc.id, name: tc.function?.name || "", args: tc.function?.arguments || "", sig: thoughtSignatureOf(tc) });
        }
      }
    }
    let answeredModel = model;
    let finishReason = "";

    for (;;) {
      if (!reader) break;
      let readRes;
      try {
        readRes = await reader.read();
      } catch (rerr) {
        reader.cancel?.().catch(() => {});
        if (signal && signal.aborted) throw rerr;
        if (silenceErr) throw silenceErr;
        throw new ChatError("Stream dropped mid-reply (" + String(rerr.message || rerr).slice(0, 120) + "). Tap Retry, or pick another model.", { kind: "network" });
      }
      const { done, value } = readRes;
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        if (chunk.model) answeredModel = chunk.model;
        if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
        const ch = chunk.choices && chunk.choices[0];
        if (!ch) continue;
        const delta = ch.delta || {};
        const deltaSig = reasoningSignatureOf(delta);
        if (deltaSig) reasoningSignature = deltaSig;
        noteReasoning(extractReasoning(delta));
        armSilence(SILENCE_MS);
        if (delta.content) {
          text += delta.content;
          // Hold back once textual tool markup starts; it is parsed and
          // executed below instead of streaming raw to the bubble.
          if (!(useTools && looksLikeTextToolCall(text))) onToken(delta.content);
        }
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const k = tc.index || 0;
            const cur = toolCalls.get(k) || { id: "", name: "", args: "", sig: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function && tc.function.name) cur.name += tc.function.name;
            if (tc.function && tc.function.arguments) cur.args += tc.function.arguments;
            const sig = thoughtSignatureOf(tc);
            if (sig) cur.sig = sig;
            toolCalls.set(k, cur);
          }
        }
      }
    }

    if (useTools && !toolCalls.size && looksLikeTextToolCall(text)) {
      const parsed = parseTextToolCalls(text, (tools || []).map((t) => t.function?.name));
      const visible = stripTextToolMarkup(text);
      if (parsed.length) {
        const handled = await handleTools(textCallsToStructured(parsed), messages, onTool, reasoningSignature, toolSources, onToolResult, toolRunner);
        if (handled) {
          lastToolResult = handled;
          narrationNudges = 0;
          emptyStage = 0;
          overloadStage = 0;
          continue;
        }
      }
      text = visible;
    } else if (useTools && !toolCalls.size && text) {
      text = stripTextToolMarkup(text);
    }
    if (toolCalls.size) {
      const calls = [...toolCalls.values()].map((c) => {
        const call = {
          id: c.id || "call_" + Math.random().toString(36).slice(2),
          type: "function",
          function: { name: c.name, arguments: c.args || "{}" },
        };
        // Gemini 3 rejects the tool-result follow-up without this echoed
        // verbatim. Replays safely elsewhere: other gateways ignore it.
        if (c.sig) call.extra_content = { google: { thought_signature: c.sig } };
        return call;
      });
      if (silenceErr) throw silenceErr;
      const handled = await handleTools(calls, messages, onTool, reasoningSignature, toolSources, onToolResult, toolRunner);
      if (handled) {
        lastToolResult = handled;
        narrationNudges = 0;
        emptyStage = 0;
        overloadStage = 0;
        finishRound();
        continue;
      }
    }
    if (useTools && narrationNudges < 2 && looksLikeNarrationOnly(text)) {
      narrationNudges += 1;
      messages.push({ role: "assistant", content: text || null });
      messages.push({
        role: "user",
        content: narrationNudge((tools || []).map((t) => t.function?.name)),
      });
      finishRound();
      continue;
    }
    if (text) carried = carried ? carried + "\n\n" + text : text;
    const preambleOnly =
      lastToolResult && text && text.trim().length < 60 &&
      /\b(I'll|I will|let me|searching|checking|looking up|fetching)\b/i.test(text);
    // A stall after a tool ran gets one nudge to answer from the results;
    // raw tool output must never become the reply itself.
    if (lastToolResult && postToolNudges < 1 && (preambleOnly || !text.trim())) {
      postToolNudges += 1;
      messages.push({ role: "assistant", content: text || null });
      messages.push({ role: "user", content: POST_TOOL_NUDGE });
      finishRound();
      continue;
    }
    const finalText = stripTextToolMarkup(text || carried);
    if (finalText && finalText.trim()) {
      return { text: finalText, model: answeredModel, reasoning, reasoningMs: reasoningMs(reasoningStartedAt, reasoningEndedAt), sources: toolSources };
    }
    // Empty ladder: thinking may have consumed the whole cap (MAX_TOKENS)
    // or the stream ended reasoning-only. Retry with a bigger cap; last
    // stage drops tools/effort flags (Lite models sometimes answer text
    // fine but stall on function mode). Errors only after the ladder.
    if (shouldRetryEmpty({ finish: finishReason, text, calls: toolCalls.size > 0, reasoning, stage: emptyStage })) {
      emptyStage += 1;
      capOverride = EMPTY_RETRY_CAPS[emptyStage - 1];
      if (emptyStage === 3) {
        delete body.tools;
        delete body.tool_choice;
        delete body.include_reasoning;
        delete body.reasoning_effort;
        useTools = false;
      }
      finishRound();
      continue;
    }
    // A silent final round after a tool ran: show what the tool found
    // instead of erroring (and failing over to another model).
    if (lastToolResult.trim()) {
      return { text: lastToolResult, model: answeredModel, reasoning, reasoningMs: reasoningMs(reasoningStartedAt, reasoningEndedAt), sources: toolSources };
    }
    throw new ChatError(
      "This model returned an empty reply (it spent the thinking budget without answering). Tap Retry, or pick another model.",
      { kind: "empty" }
    );
    } finally {
      clearSilence();
    }
  }
  throw new ChatError("Tool loop exceeded its rounds. Try a more specific question, or tap Retry.", { kind: "tools" });
}

async function handleTools(calls, messages, onTool, reasoningSignature = "", sourcesOut = null, onToolResult = null, toolRunner = null) {
  if (!calls.length) return "";
  const assistantMsg = {
    role: "assistant",
    content: null,
    tool_calls: calls,
  };
  if (reasoningSignature) assistantMsg.reasoning_signature = reasoningSignature;
  messages.push(assistantMsg);
  let summary = "";
  for (const call of calls) {
    let args = {};
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      args = {};
    }
    if (onTool) onTool(call.function.name, args);
    let result;
    try {
      const TOOL_MS =
        call.function.name === "run_command" ? 60000 : call.function.name === "edit_file" || call.function.name === "write_file" ? 40000 : 20000;
      let timer = null;
      const timeoutP = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("tool timeout")), TOOL_MS); });
      try {
        result = await Promise.race([(toolRunner ? toolRunner(call.function.name, args) : core.runTool(call.function.name, args)), timeoutP]);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      result = { error: err && err.message === "tool timeout" ? "Tool timed out." : String((err && err.message) || err) };
    }
    if (onToolResult) {
      try {
        onToolResult(call.function.name, args, result);
      } catch {
        /* UI bookkeeping is best-effort */
      }
    }
    // Citation sources (Perplexity pattern): web_search results carry the
    // numbered sources answers cite as [n]. Collect them in chronological
    // order (all searches concatenated oldest-first) so the UI can linkify
    // after the turn ends; the wire array stays the only tool carrier.
    if (sourcesOut && call.function.name === "web_search" && result && Array.isArray(result.results) && result.results.length) {
      for (const r of result.results) sourcesOut.push(r);
    }
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(result),
    });
    summary = summariseTool(call.function.name, args, result);
  }
  // The loop gates on this string, so a tool that ran but produced no summary
  // (e.g. an error result) must still signal that a round happened.
  return summary || (calls.length ? "Tool ran." : "");
}

// Plain-text fallback so a model that stays silent after a tool call still
// gives the user the result it fetched.
export function summariseTool(name, args, result) {
  if (!result || result.error) return "";
  // GitHub / Wolfram MCP results are plain text (already capped); echo a
  // short tail so a model that goes silent after the call still shows something.
  if (name.startsWith("gh_") || name.startsWith("wf_")) return typeof result === "string" ? result.slice(0, 300) : "";
  if (name === "run_command") {
    const cmd = String(result.command || (args && args.command) || "").slice(0, 120);
    const bytes = String(result.stdout || "").length + String(result.stderr || "").length;
    const status = result.exit_code ? `exited ${result.exit_code}` : "succeeded";
    return `Ran \`${cmd}\` (${status}${bytes ? `, ${bytes} chars of output` : ""}).`;
  }
  if (name === "read_file" && result.path) {
    return `Read ${result.path} (lines ${result.start_line}-${result.end_line} of ${result.total_lines}).`;
  }
  if (name === "list_files" && Array.isArray(result.entries)) {
    return `Listed ${result.entries.length} entries under ${result.path}.`;
  }
  if (name === "search_code" && Array.isArray(result.matches)) {
    const shown = result.matches.slice(0, 5).map((m) => `${m.path}:${m.line}`).join(", ");
    return `Found ${result.matches.length} match${result.matches.length === 1 ? "" : "es"} for "${result.query}"${shown ? ` (${shown})` : ""}.`;
  }
  if (name === "edit_file" && result.path) {
    return `Edited ${result.path} (${result.replacements} replacement${result.replacements === 1 ? "" : "s"}).`;
  }
  if (name === "write_file" && result.path) {
    return `${result.created ? "Created" : "Wrote"} ${result.path} (${result.bytes} bytes).`;
  }
  if (name === "git_status" && result.branch) {
    return `Git branch ${result.branch}: ${result.clean ? "clean" : `${result.changes.length} changed file(s)`}.`;
  }
  if (name === "git_diff" && typeof result.diff === "string") {
    return result.diff.trim() ? `Git diff (${result.diff.length} chars) ready; see the tool result.` : "Git diff is empty.";
  }
  if (name === "todo_write" && Array.isArray(result.todos)) {
    return `Plan updated: ${result.completed}/${result.total} done.`;
  }
  if (name === "web_search" && Array.isArray(result.results)) {
    const lines = result.results.slice(0, 4).map((r, i) =>
      `${i + 1}. [${r.title}](${r.url})${r.lastEdited ? ` (${r.lastEdited})` : ""} — ${(r.snippet || "").slice(0, 160)}`
    );
    return `Search results for "${result.query}":\n${lines.join("\n")}`;
  }
  if (name === "get_weather" && result.temperature_c !== undefined) {
    let summary =
      `Weather in ${result.place}: ${result.temperature_c} °C (feels like ${result.feels_like_c} °C), ` +
      `${result.condition}, humidity ${result.humidity_pct}%, wind ${result.wind_kmh} km/h ` +
      `— from Open-Meteo.`;
    if (Array.isArray(result.daily) && result.daily.length) {
      // Compact forecast (≤3 days) so the fallback can answer "weekend" and
      // "tomorrow" questions too; each line stays short and skippable.
      const num = (v) => (typeof v === "number" ? Math.round(v) : null);
      const dayLines = result.daily.slice(0, 3).map((day) => {
        const dt = day.date ? new Date(`${day.date}T00:00:00`) : null;
        const label = dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString("en-US", { weekday: "short" }) : "?";
        const hi = num(day.high_c);
        const lo = num(day.low_c);
        const bits = [];
        if (hi !== null || lo !== null) bits.push(`${hi ?? "?"}°/${lo ?? "?"}°`);
        if (num(day.rain_chance_pct) !== null) bits.push(`rain ${num(day.rain_chance_pct)}%`);
        if (num(day.uv_max) !== null) bits.push(`UV ${num(day.uv_max)}`);
        return `${label}${day.condition ? ` ${day.condition}` : ""}: ${bits.join(" · ") || "—"}`;
      });
      summary += `\nForecast:\n${dayLines.join("\n")}`;
    }
    return summary;
  }
  if (name === "get_air_quality" && result.us_aqi !== undefined) {
    return (
      `Air quality in ${result.place}: US AQI ${result.us_aqi} (${result.aqi_band}), ` +
      `PM2.5 ${result.pm25_ugm3} µg/m³, PM10 ${result.pm10_ugm3} µg/m³, ozone ${result.ozone_ugm3} µg/m³, ` +
      `UV index ${result.uv_index} — from Open-Meteo (CAMS).`
    );
  }
  if (name === "convert_currency" && result.rate !== undefined) {
    return `${result.amount} ${result.from} = ${result.result} ${result.to} (rate ${result.rate}, ${result.date}) — ECB via Frankfurter.`;
  }
  if (name === "get_time" && result.datetime) {
    return `Time in ${result.city || result.timezone}: ${result.datetime} (${result.timezone}, UTC${result.utc_offset}${result.dst ? ", DST" : ""}).`;
  }
  if (name === "fetch_url" && result.text) {
    return `Fetched ${result.url}${result.title ? ` — "${result.title}"` : ""}:\n${result.text.slice(0, 3000)}`;
  }
  return `${name}: ${JSON.stringify(result)}`;
}

export function explainError(status, kind, raw, gateway = "") {
  // Show the provider's own message first (never hide it behind a clean
  // rewrite), then one short hint. Long bodies are kept whole enough to
  // debug, not truncated mid-sentence at 180 chars.
  const body = (raw || "").replace(/\s+/g, " ").trim();
  const detail = body ? ` ${body.slice(0, 1200)}` : "";
  switch (kind) {
    case "auth":
      return `Key rejected (${status}). Open Settings → API keys to set a free-tier key, or pick another model.${detail}`;
    case "context":
      return `Context full (${status}). Clear the chat or switch to a bigger-context model.${detail}`;
    case "rate":
      return `Rate-limited (${status}). Wait a moment or switch models.${detail}`;
    case "server":
      return `Gateway error (${status}). Retried; try again or switch models.${detail}`;
    case "model":
      return `Model unavailable (${status}).${detail}`;
    default:
      return `Request failed (${status}).${detail}`;
  }
}
