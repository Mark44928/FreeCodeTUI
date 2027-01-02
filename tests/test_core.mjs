// FreeCode TUI test suite — plain node, no test framework.
// Run: node tests/test_core.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "freecode-tui-test-"));
let appTmp = null;
const cleanupTmpDirs = () => {
  for (const dir of [tmpRoot, appTmp]) {
    try {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
};
process.on("exit", cleanupTmpDirs);
const workRoot = path.join(tmpRoot, "workspace");
fs.mkdirSync(path.join(workRoot, "src"), { recursive: true });
fs.writeFileSync(path.join(workRoot, "src", "math.js"), "export function add(a, b) {\n  return a + b;\n}\n");
fs.writeFileSync(path.join(workRoot, "AGENTS.md"), "# Workspace rules\n\nRun the tests before claiming done.\n");
fs.writeFileSync(path.join(workRoot, "package.json"), '{"scripts":{"test":"node --test"}}\n');
process.env.FREECODE_TUI_CONFIG = path.join(tmpRoot, "config");
process.env.FREECODE_TUI_DATA = path.join(tmpRoot, "data");
process.env.FREECODE_TUI_CACHE = path.join(tmpRoot, "cache");
process.env.FREECODE_TUI_ROOT = workRoot;

import * as core from "../src/core.js";
import * as chatApi from "../src/chat.js";
import * as catalog from "../src/catalog.js";
import * as store from "../src/store.js";
import * as suggestions from "../src/suggestions.js";
import * as githubMcp from "../src/github-mcp.js";
import * as wolframMcp from "../src/wolfram-mcp.js";
import * as customMcp from "../src/custom-mcp.js";
import { setApprovalHook } from "../src/approval.js";
import { ReplSession, parseReplInput, runRepl, matchesToolPattern as replMatchesToolPattern } from "../src/repl.js";
import { PassThrough } from "node:stream";
import * as workspace from "../src/workspace.js";
import { listFileChanges, rewindLastChange } from "../src/code-tools.js";
import { keyToTmux } from "../src/terminal.js";
import { isSafeCommand } from "../src/safe-command.js";
import { extractMcpMessage, extractToolText } from "../src/mcp.js";
import { fmtK, exportChatJson, App, matchesToolPattern, selectMessageForCopy, copyTextToClipboard } from "../src/app.js";
import { MessageView, LineView, SearchPicker, Panel, HelpDialog, ChatSidebar, transformTaskLists, WelcomeView, InfoDialog, TerminalPane, TimedThemeEditor, MessagePeek } from "../src/components.js";
import * as timed from "../src/timed-themes.js";
import { highlightLines } from "../src/highlight.js";
import { T, THEME_NAMES, setIcons, setPowerline, powerlineOn, setPowerlineStyle, powerlineStyle, setPowerlineCap, powerlineCap } from "../src/theme.js";
import { ICONS } from "../src/icons.js";
import { visibleWidth } from "@earendil-works/pi-tui";

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? "  — " + detail : ""}`);
  }
}

const realFetch = globalThis.fetch;
async function withFetch(handler, fn) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    return handler(String(url), opts || {});
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
  }
}
const jsonRes = (obj, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
  json: async () => obj,
  text: async () => JSON.stringify(obj),
  clone() {
    return this;
  },
});

// ── 1. gateways ───────────────────────────────────────────────────────────

check("GATEWAY_ORDER lists only defined gateways", core.GATEWAY_ORDER.every((id) => !!core.GATEWAYS[id]));
check(
  "TUI-exclusive gateways are wired",
  ["nvidia", "sambanova", "custom"].every((id) => core.GATEWAY_ORDER.includes(id) && core.GATEWAYS[id])
);
check(
  "nvidia is keyed with a keyless catalog",
  core.GATEWAYS.nvidia.keyed === true && core.GATEWAYS.nvidia.keylessCatalog === true &&
    core.GATEWAYS.nvidia.base === "https://integrate.api.nvidia.com/v1"
);
check("nvidia has no free rows (credits, not prices)", core.GATEWAYS.nvidia.isFree({ id: "x" }) === false);
check("sambanova is direct and keyed", core.GATEWAYS.sambanova.keylessCatalog === true && core.GATEWAYS.sambanova.base.startsWith("https://api.sambanova.ai/"));
check(
  "sambanova free only at zero price",
  core.GATEWAYS.sambanova.isFree({ id: "m", pricing: { prompt: "0", completion: "0" } }) === true &&
    core.GATEWAYS.sambanova.isFree({ id: "m", pricing: { prompt: "0.0000028", completion: "0.0000088" } }) === false
);
check("custom key is optional", core.GATEWAYS.custom.optionalKey === true && !core.needsKey(core.GATEWAYS.custom, ""));
check("sandbase/blockrun connect directly (no CORS relays)", !core.GATEWAYS.sandbase.proxyGets && !core.GATEWAYS.sandbase.proxyPosts && !core.GATEWAYS.blockrun.proxyPosts);
check("keyed gateway needs its key", core.needsKey(core.GATEWAYS.google, "") && !core.needsKey(core.GATEWAYS.google, "k"));
check("keyless gateway never needs a key", !core.needsKey(core.GATEWAYS.kilo, ""));
check(
  "google key sends both auth headers",
  core.gatewayHeaders(core.GATEWAYS.google, " k ").Authorization === "Bearer k" &&
    core.gatewayHeaders(core.GATEWAYS.google, "k")["x-goog-api-key"] === "k" &&
    Object.keys(core.gatewayHeaders(core.GATEWAYS.google, "")).length === 0
);
check("analytics: free flags on keyless/paid rows",
  core.GATEWAYS.kilo.isFree({ id: "a", isFree: true }) === true &&
    core.GATEWAYS.kilo.isFree({ id: "a" }) === false &&
    core.GATEWAYS.openrouter.isFree({ id: "x/y", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } }) === true &&
    core.GATEWAYS.openrouter.isFree({ id: "x/y", pricing: { prompt: "0.0001", completion: "0" }, architecture: { output_modalities: ["text"] } }) === false &&
    core.GATEWAYS.openrouter.isFree({ id: "x/y", pricing: { prompt: "0", completion: "0", overrides: [{ prompt: "0.5" }] }, architecture: { output_modalities: ["text"] } }) === false &&
    core.GATEWAYS.openrouter.isFree({ id: "google/lyria-1", pricing: { prompt: "0", completion: "0" } }) === false &&
    core.GATEWAYS.requesty.isFree({ id: "m", pricing: [{ input_price: 0, output_price: 0 }, { input_price: 0, output_price: 0 }] }) === true &&
    core.GATEWAYS.requesty.isFree({ id: "m", pricing: [{ input_price: 0, output_price: 0.1 }] }) === false &&
    core.GATEWAYS.hanzo.isFree({ id: "m", free: true, outputs: ["text"], pricing: { prompt: "0", completion: "0" } }) === true &&
    core.GATEWAYS.hanzo.isFree({ id: "m", free: true, outputs: ["audio"], pricing: { prompt: "0", completion: "0" } }) === false &&
    core.GATEWAYS.meganova.isFree({ id: "m", tags: ["free"], architecture: { output_modalities: ["text"] }, pricing: { prompt: "0", completion: "0" } }) === true &&
    core.GATEWAYS.meganova.isFree({ id: "m", tags: ["free"], architecture: { output_modalities: ["text"] }, pricing: { prompt: "0", completion: "0" }, _rpdKnown: true, _rpd: 0 }) === false &&
    core.GATEWAYS.meganova.isFree({ id: "manta-pro", tags: ["free"], architecture: { output_modalities: ["text"] }, pricing: { prompt: "0", completion: "0" } }) === false
);
check(
  "google family free rules",
  core.GATEWAYS.google.isFree({ id: "models/gemini-flash-latest" }) === true &&
    core.GATEWAYS.google.isFree({ id: "models/gemini-4-hydrogen" }) === true &&
    core.GATEWAYS.google.isFree({ id: "models/gemini-helium" }) === true &&
    core.GATEWAYS.google.isFree({ id: "models/gemini-helium-tts" }) === false &&
    core.GATEWAYS.google.isFree({ id: "models/gemini-2.5-pro" }) === false &&
    core.GATEWAYS.google.isFree({ id: "models/gemma-4-31b-it" }) === true
);
check("groq gateway removed", core.GATEWAYS.groq === undefined && !core.GATEWAY_ORDER.includes("groq"));
check("new gateways wired: freeai/cohere/aether/synap", ["freeai", "cohere", "aether", "synap"].every((id) => core.GATEWAY_ORDER.includes(id) && !!core.GATEWAYS[id]));
check("kenari gateway removed (not global-ready)", core.GATEWAYS.kenari === undefined && !core.GATEWAY_ORDER.includes("kenari"));
check("freeai keyless, cohere/aether/synap keyed", !core.needsKey(core.GATEWAYS.freeai, "") && ["cohere", "aether", "synap"].every((id) => core.GATEWAYS[id].keyed === true && core.needsKey(core.GATEWAYS[id], "")));
check("free filters derive from live metadata", core.GATEWAYS.freeai.isFree({ id: "auto", pricing: { prompt: "0", completion: "0" } }) && !core.GATEWAYS.freeai.isFree({ id: "auto" }) && core.GATEWAYS.cohere.isFree({ id: "command-a", features: ["chat"] }) && !core.GATEWAYS.cohere.isFree({ id: "embed", features: ["embed"] }) && core.GATEWAYS.aether.isFree({ id: "m", tier: "Free / Unmetered Allowance" }) && !core.GATEWAYS.aether.isFree({ id: "m", tier: "Paid Plans Only" }) && core.GATEWAYS.synap.isFree({ id: "m", _freeTier: true }) && !core.GATEWAYS.synap.isFree({ id: "m" }));
check("cohere tool schemas sanitized before send", (() => { const raw = [{ type: "function", function: { name: "x", parameters: { type: "object", properties: { q: { type: ["string", "null"] }, v: { anyOf: [{ type: "number" }, { type: "null" }] } }, required: ["q"] } } }]; const out = core.cohereTools(raw); const p = out[0].function.parameters; return p.properties.q.type === "string" && p.properties.v.type === "number" && p.type === "object" && raw[0].function.parameters.properties.q.type[0] === "string" && fs.readFileSync(new URL("../src/chat.js", import.meta.url), "utf8").includes("core.cohereTools"); })());
check("synap/nvidia/cohere/aether have no browser relay fields in TUI core", !core.GATEWAYS.synap.freeTierProxyGets && !core.GATEWAYS.synap.proxyPosts && !core.GATEWAYS.cohere.proxyPosts && !core.GATEWAYS.aether.proxyPosts);
check("vaaya/dlnew gateways wired keyed without browser relays", core.GATEWAYS.vaaya && core.GATEWAYS.dlnew && core.GATEWAY_ORDER.includes("vaaya") && core.GATEWAY_ORDER.includes("dlnew") && core.GATEWAYS.vaaya.keyed === true && core.GATEWAYS.vaaya.keylessCatalog === true && core.GATEWAYS.dlnew.keyed === true && core.GATEWAYS.dlnew.freeTierUrl === "https://api.dl.new/v1/plans" && !core.GATEWAYS.vaaya.proxyPosts && !core.GATEWAYS.vaaya.proxyGets && !core.GATEWAYS.dlnew.proxyPosts && !core.GATEWAYS.dlnew.freeTierProxyGets);
check("vaaya/dlnew free filters", core.GATEWAYS.vaaya.isFree({ id: "openai/gpt-oss-120b:free", pricing: { prompt: "0", completion: "0", request: "0" } }) && !core.GATEWAYS.vaaya.isFree({ id: "qwen/qwen3-embedding-8b:free", pricing: { prompt: "0", completion: "0", request: "0" } }) && !core.GATEWAYS.vaaya.isFree({ id: "openai/whisper-large-v3-turbo:free", pricing: { prompt: "0", completion: "0", request: "0" } }) && core.GATEWAYS.dlnew.isFree({ id: "deepseek/deepseek-v4.1-flash-1214", _freeTier: true }) && !core.GATEWAYS.dlnew.isFree({ id: "deepseek/deepseek-v4.1-flash-1214" }) && core.freeTierModelIds({ plans: [{ models: [{ model: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" }] }], freePlan: { model: "DeepSeek V4.1 Flash 1214" } }).join(",") === "deepseek/deepseek-v4.1-flash-1214");
check("vaaya/dlnew env keys wired", store.envKeys({ VAAYA_API_KEY: "v" }).vaaya === "v" && store.envKeys({ DL_API_KEY: "d" }).dlnew === "d");
check("synap free-tier metadata + env keys + tool-less fallback wired", core.freeTierModelIds({ model: "x" }).join(",") === "x" && store.envKeys({ COHERE_API_KEY: "c", AETHER_API_KEY: "a", SYNAP_API_KEY: "s" }).cohere === "c" && store.envKeys({ AETHER_API_KEY: "a" }).aether === "a" && store.envKeys({ SYNAP_API_KEY: "s" }).synap === "s" && fs.readFileSync(new URL("../src/catalog.js", import.meta.url), "utf8").includes("core.freeTierModelIds") && fs.readFileSync(new URL("../src/chat.js", import.meta.url), "utf8").includes("useTools = false"));
check("MAX_ATTACHMENTS is not capped at the web's 10", core.MAX_ATTACHMENTS >= 100);

// ── 2. model index, catalog mapping, visibility policy ────────────────────

const dxIndex = core.buildModelIndex({
  agnes: {
    models: {
      "agnes-free": {
        id: "agnes-free",
        limit: { context: 32000, output: 4000 },
        modalities: { input: ["text", "image"], output: ["text"] },
        cost: { input: 0, output: 0 },
        tool_call: true,
        reasoning: true,
      },
      "agnes-paid": { id: "agnes-paid", limit: { context: 8000 }, modalities: { output: ["text"] }, cost: { input: 1, output: 1 } },
    },
  },
  zai: {
    models: {
      "glm-4.7-flash": {
        id: "glm-4.7-flash",
        limit: { context: 202752 },
        modalities: { output: ["text"] },
        cost: { input: 0, output: 0 },
        tool_call: true,
      },
    },
  },
});
check("index: provider-scoped lookup", core.providerIndexLookup(dxIndex, "agnes", "agnes-free")?.ctx === 32000);
check("index: provider free entries derived", core.providerFreeEntries(dxIndex, "agnes").map((e) => e.id).join(",") === "agnes-free");
check("index: bare alias lookup", core.indexLookup(dxIndex, "glm-4.7-flash")?.ctx === 202752);

const derivedRows = catalog.mapCatalogRows(core.GATEWAYS.agnes, [], dxIndex);
check("agnes rows synthesized from index when catalog empty", derivedRows.length === 1 && derivedRows[0].id === "agnes-free" && derivedRows[0].free === true && derivedRows[0].ctx === 32000);
check("derived row caps topped up", derivedRows[0].caps.includes("vision") && derivedRows[0].caps.includes("tools"));

const kiloRows = catalog.mapCatalogRows(
  core.GATEWAYS.kilo,
  [
    { id: "paid/model", isFree: false, limit: { context: 1000 } },
    { id: "free/model:free", isFree: true, limit: { context: 2000 } },
  ],
  dxIndex
);
check("catalog mapping keeps paid rows with a free=false flag", kiloRows.length === 2 && kiloRows[0].free === false && kiloRows[1].free === true);

const sbRows = catalog.mapSandbaseCatalog([
  { name: "m-free", type: "llm", tags: ["chat", "vision"], context_length: 9000, price: { model: "free" } },
  { name: "m-zero", type: "llm", tags: ["chat", "function_calling"], context_length: 8000, price: { usd_per_million_tokens: { input: 0, output: 0 } } },
  { name: "m-paid", type: "llm", tags: ["chat"], price: { usd_per_million_tokens: { input: 1, output: 2 } } },
  { name: "m-img", type: "image", tags: ["chat"], price: { model: "free" } },
]);
check(
  "sandbase snapshot filtered to free llm chat rows",
  sbRows.length === 2 && sbRows.every((m) => m._sandbaseFree === true) &&
    sbRows[0].capabilities.vision === true && sbRows[1].supported_parameters.includes("tools")
);

check("cloudflare gateway keyed + account in base, no relays", core.GATEWAYS.cloudflare && core.GATEWAY_ORDER.includes("cloudflare") && core.GATEWAYS.cloudflare.keyed === true && core.GATEWAYS.cloudflare.needsAccount === true && !core.GATEWAYS.cloudflare.proxyGets && !core.GATEWAYS.cloudflare.proxyPosts && core.gatewayBase(core.GATEWAYS.cloudflare, "acct123:tok456") === "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1" && core.gatewayHeaders(core.GATEWAYS.cloudflare, "acct123:tok456").Authorization === "Bearer tok456" && core.needsKey(core.GATEWAYS.cloudflare, "tokonly") === true && core.needsKey(core.GATEWAYS.cloudflare, "acct123:tok456") === false);

const cfRows = catalog.mapCloudflareCatalog([
  { name: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", task: { name: "Text Generation" }, properties: [{ property_id: "context_window", value: "131072" }, { property_id: "function_calling", value: "true" }, { property_id: "vision", value: "false" }] },
  { name: "@cf/black-forest-labs/flux-1-schnell", task: { name: "Text-to-Image" }, properties: [] },
  { name: "@cf/baai/bge-large-en-v1.5", task: { name: "Text Embeddings" }, properties: [] },
  { name: "@cf/moonshotai/kimi-k2.6", task: { name: "Text Generation" }, properties: [] },
]);
check(
  "cloudflare catalog keeps free text-generation chat rows only",
  cfRows.length === 1 && cfRows[0].id === "@cf/meta/llama-3.3-70b-instruct-fp8-fast" && cfRows[0]._cfFree === true && cfRows[0].limit.context === 131072 && cfRows[0].supported_parameters.includes("tools") && cfRows[0].capabilities.vision === false
);

const policyModels = [
  { gate: "kilo", id: "paid", free: false, caps: [], ctx: 1000 },
  { gate: "kilo", id: "free", free: true, caps: ["tools"], ctx: 1000 },
  { gate: "nvidia", id: "nim-a", free: false, caps: ["tools", "reasoning"], ctx: 900000 },
  { gate: "nvidia", id: "nim-b", free: false, caps: [], ctx: 1000 },
];
const visDefault = catalog.visibleModels(policyModels, { showPaid: false });
check(
  "visibleModels: free only where a free flag exists, full catalog for exclusive gateways",
  visDefault.length === 3 && visDefault.some((m) => m.id === "free") && !visDefault.some((m) => m.id === "paid") &&
    visDefault.filter((m) => m.gate === "nvidia").length === 2
);
check("visibleModels: showPaid lifts the filter", catalog.visibleModels(policyModels, { showPaid: true }).length === 4);
const best = catalog.pickBest(visDefault, "nvidia");
check("pickBest stays on a key-access gateway when it has no free rows", best && best.gate === "nvidia" && best.id === "nim-a");
const bestDefault = catalog.pickBest(visDefault, "kilo");
check("pickBest prefers the free row in a free gateway", bestDefault && bestDefault.id === "free");

// live catalog load against a mocked fetch (also pins the cache writing)
fs.rmSync(catalog.cacheDir(), { recursive: true, force: true });
process.env.FREECODE_TUI_CACHE = path.join(tmpRoot, "cache2");
await withFetch(
  (url) => {
    if (url.includes("models.dev")) return jsonRes({});
    if (url.includes("kilo")) return jsonRes({ data: [{ id: "kilo/free-row", isFree: true, limit: { context: 4096 } }, { id: "kilo/paid-row", isFree: false }] });
    if (url.includes("integrate.api.nvidia.com")) return jsonRes({ data: [{ id: "nvidia/model" }] });
    if (url.includes("worldclock")) return jsonRes({ datetime: "9:00 PM", timezone: "UTC", utc_offset: "+0" });
    return jsonRes({ error: "not mocked" }, 404);
  },
  async () => {
    const perGate = await catalog.loadModels({ keys: { nvidia: "nv-key" }, custom: { base: "http://127.0.0.1:1/v1", models: ["my-model"] }, force: true });
    check("loadModels: kilo mapped", perGate.kilo.length === 2 && perGate.kilo.some((m) => m.free && m.id === "kilo/free-row"));
    check("loadModels: nvidia catalog fetched keyless", perGate.nvidia.length === 1 && perGate.nvidia[0].id === "nvidia/model");
    check("loadModels: custom list used without fetching", perGate.custom.length === 1 && perGate.custom[0].id === "my-model");
    check("loadModels: keyed gateway without a key stays empty", (perGate.hanzo || []).length === 0);
  }
);
check("gate cache written to disk", fs.existsSync(path.join(process.env.FREECODE_TUI_CACHE, "gate-cache.json")));

// ── 3. chat streaming with mocked fetch ───────────────────────────────────

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const sseRes = (chunks) => ({
  ok: true,
  status: 200,
  headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? "text/event-stream" : null) },
  body: {
    getReader() {
      let i = 0;
      return {
        read: async () =>
          i < chunks.length
            ? { done: false, value: new TextEncoder().encode(chunks[i++]) }
            : { done: true, value: undefined },
        cancel: async () => {},
      };
    },
  },
  json: async () => ({}),
  text: async () => "",
  clone() {
    return this;
  },
});
const toolRound = (name, args) =>
  sseRes([
    sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] }),
    sse({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
  ]);
const emptyRound = sseRes([sse({ choices: [{ delta: {}, finish_reason: "stop" }] })]);
const textRound = (t) => sseRes([sse({ choices: [{ delta: { content: t }, finish_reason: null }] }), sse({ choices: [{ delta: {}, finish_reason: "stop" }] })]);

async function runChat(rounds, extra = {}) {
  const queue = [...rounds];
  const messages = [{ role: "user", content: "what time is it in UTC" }];
  const mock = (url, opts) => {
    if (String(url).includes("worldclock"))
      return jsonRes({ datetime: "9:00 PM", timezone: "UTC", utc_offset: "+0" });
    if (opts && String(opts.body || "").includes('"messages"')) return queue.shift() || emptyRound;
    return jsonRes({ error: "not mocked" }, 500);
  };
  try {
    const r = await withFetch(mock, () =>
      chatApi.streamChat({
        gateway: core.GATEWAYS.kilo,
        model: "test-model",
        messages,
        onToken: () => {},
        ...extra,
      })
    );
    return { result: r, messages };
  } catch (err) {
    err.messagesRef = messages;
    throw err;
  }
}

{
  const { result } = await runChat([textRound("Hello world")]);
  check("streamChat returns the streamed text", result.text === "Hello world");
}
{
  const r = await withFetch(
    (url, opts) => {
      if (opts && String(opts.body || "").includes('"messages"'))
        return sseRes([
          sse({ choices: [{ delta: { reasoning: "thinking…" }, finish_reason: null }] }),
          sse({ choices: [{ delta: { content: "Answer" }, finish_reason: null }] }),
          sse({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        ]);
      return jsonRes({}, 404);
    },
    () =>
      chatApi.streamChat({
        gateway: core.GATEWAYS.kilo,
        model: "m",
        messages: [{ role: "user", content: "q" }],
        onToken: () => {},
      })
  );
  check("streamChat extracts reasoning + answer", r.text === "Answer" && r.reasoning === "thinking…");
}
{
  const { result, messages } = await runChat([toolRound("get_time", { zone: "UTC" }), emptyRound, textRound("It is nine PM in UTC.")]);
  check("tool loop: answer returned after tool call", result.text === "It is nine PM in UTC.");
  check("tool loop: raw tool output never becomes the reply", !/Time in|UTC\+0/.test(result.text));
  check("tool loop: tool message pushed on the wire", messages.some((m) => m.role === "tool" && /9:00 PM/.test(m.content)));
  check("tool loop: post-tool stall nudged once", messages.filter((m) => m.role === "user" && m.content === chatApi.POST_TOOL_NUDGE).length === 1);
}
{
  const seen = [];
  const { result } = await runChat([toolRound("get_time", { zone: "UTC" }), textRound("It is nine PM.")], {
    onToolResult: (name, args, r) => seen.push({ name, args, r }),
  });
  check(
    "tool loop reports results to the UI callback",
    result.text === "It is nine PM." && seen.length === 1 && seen[0].name === "get_time" && seen[0].r.datetime === "9:00 PM"
  );
}
{
  const rounds = Array.from({ length: 10 }, () => toolRound("get_time", { zone: "UTC" }));
  rounds.push(textRound("Finished after many tool rounds."));
  const { result } = await runChat(rounds);
  check("tool loop supports long multi-step coding tasks", result.text === "Finished after many tool rounds.");
}
{
  const { result, messages } = await runChat([toolRound("get_time", { zone: "UTC" }), emptyRound, emptyRound]);
  check("stall after tool falls back to the tool summary, not an error", /Time in UTC/.test(result.text) && !/empty reply/i.test(result.text));
  check("fallback keeps the tool message on the wire", messages.some((m) => m.role === "tool" && /9:00 PM/.test(m.content)));
}
{
  const { result, messages } = await runChat([toolRound("read_file", { path: "nope.js" }), textRound("recovered after the error")]);
  check("failed tool result still returns to the model", result.text === "recovered after the error");
  check("failed tool result is pushed on the wire", messages.some((m) => m.role === "tool" && /error/i.test(m.content)));
}
{
  const plainTool = jsonRes({
    choices: [{
      message: {
        content: "Checking the time.",
        tool_calls: [{ id: "c1", type: "function", function: { name: "get_time", arguments: JSON.stringify({ zone: "UTC" }) } }],
      },
      finish_reason: "tool_calls",
    }],
  });
  const plainText = jsonRes({ choices: [{ message: { content: "It is nine PM." }, finish_reason: "stop" }] });
  const queue = [plainTool, plainText];
  let emitted = "";
  await withFetch(
    (url, opts) => {
      if (url.includes("worldclock")) return jsonRes({ datetime: "9:00 PM", timezone: "UTC", utc_offset: "+0" });
      if (opts && String(opts.body || "").includes('"messages"')) return queue.shift() || plainText;
      return jsonRes({ error: "not mocked" }, 500);
    },
    () =>
      chatApi.streamChat({
        gateway: core.GATEWAYS.kilo,
        model: "test-model",
        messages: [{ role: "user", content: "time" }],
        onToken: (t) => {
          emitted += t;
        },
      })
  );
  check("plain-JSON tool round streams the preamble", emitted.includes("Checking the time.") && emitted.includes("It is nine PM."));
}
{
  let err = null;
  try {
    await runChat([emptyRound], {});
  } catch (e) {
    err = e;
  }
  // empty stop without reasoning is not length-finish: immediate empty error
  check("empty reply without reasoning throws", !!err && /empty reply/i.test(err.message));
}
{
  let err = null;
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 50);
  try {
    await withFetch(
      async (url, opts) => {
        // a fetch that never resolves unless aborted
        return new Promise((_, reject) => {
          opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })));
        });
      },
      () =>
        chatApi.streamChat({
          gateway: core.GATEWAYS.kilo,
          model: "m",
          messages: [{ role: "user", content: "q" }],
          onToken: () => {},
          signal: ac.signal,
        })
    );
  } catch (e) {
    err = e;
  }
  check("abort propagates as AbortError", !!err && err.name === "AbortError");
}
{
  let err = null;
  try {
    await withFetch(
      () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => "slow down", clone() { return this; } }),
      () =>
        chatApi.streamChat({
          gateway: core.GATEWAYS.kilo,
          model: "m",
          messages: [{ role: "user", content: "q" }],
          onToken: () => {},
        })
    );
  } catch (e) {
    err = e;
  }
  // 429 gets its own retry ladder; either way it surfaces as a ChatError rate/kind
  check("429 surfaces a ChatError", !!err && err instanceof chatApi.ChatError && (err.kind === "rate" || /429|rate/i.test(err.message)));
}
{
  const r = await withFetch(
    () => jsonRes({ choices: [{ message: { content: "plain json reply" }, finish_reason: "stop" }] }),
    () =>
      chatApi.streamChat({
        gateway: core.GATEWAYS.kilo,
        model: "m",
        messages: [{ role: "user", content: "q" }],
        onToken: () => {},
      })
  );
  check("non-SSE JSON responses work", r.text === "plain json reply");
}
check(
  "buildMessages expands attachments",
  (() => {
    const m = chatApi.buildMessages([
      { role: "user", content: "hi", attachments: [{ name: "a.txt", kind: "text", text: "body" }, { name: "p.png", kind: "image", dataUrl: "data:image/png;base64,AAAA" }] },
    ]);
    const parts = m[0].content;
    return Array.isArray(parts) && parts.some((p) => p.type === "image_url") && parts.some((p) => p.type === "text" && p.text.includes("a.txt"));
  })()
);
check(
  "extractReasoning variants",
  chatApi.extractReasoning({ reasoning: "r1" }) === "r1" &&
    chatApi.extractReasoning({ reasoning_content: "r2" }) === "r2" &&
    chatApi.extractReasoning({ reasoning_details: [{ type: "reasoning.summary", summary: "s" }, { text: "t" }] }) === "st"
);
check(
  "textual tool calls parse and strip",
  (() => {
    const raw = 'x <tool_call>{"name":"get_time","arguments":{"zone":"UTC"}}</tool_call> y';
    const calls = chatApi.parseTextToolCalls(raw, ["get_time"]);
    return calls.length === 1 && calls[0].name === "get_time" && calls[0].args.zone === "UTC" && !chatApi.stripTextToolMarkup(raw).includes("tool_call");
  })()
);
check(
  "narration detector catches promised inspect/test/run work",
  chatApi.looksLikeNarrationOnly("I'll test it by inspecting the current working directory and listing its contents.") &&
    chatApi.looksLikeNarrationOnly("Let me run the tests now.") &&
    !chatApi.looksLikeNarrationOnly("Let me explain how this works.")
);
check(
  "summariseTool shapes",
  chatApi.summariseTool("get_time", {}, { datetime: "9:00 PM", timezone: "UTC", utc_offset: "+0" }).includes("Time in") &&
    chatApi.summariseTool("web_search", {}, { query: "q", results: [{ title: "T", url: "https://e.com", snippet: "S" }] }).includes('Search results for "q"') &&
    chatApi.summariseTool("run_command", {}, { command: "cat Makefile", exit_code: 0, stdout: "RAW SECRET OUTPUT", stderr: "" }).includes("cat Makefile") &&
    !chatApi.summariseTool("run_command", {}, { command: "cat Makefile", exit_code: 0, stdout: "RAW SECRET OUTPUT", stderr: "" }).includes("RAW SECRET OUTPUT") &&
    chatApi.summariseTool("get_weather", {}, { error: "nope" }) === ""
);
check(
  "explainError keeps provider text",
  chatApi.explainError(401, "auth", "bad key").includes("Key rejected (401)") &&
    chatApi.explainError(401, "auth", "bad key").includes("bad key")
);

// ── 4. tools with mocked fetch ────────────────────────────────────────────

{
  const w = await withFetch(
    (url) => {
      if (url.includes("geocoding")) return jsonRes({ results: [{ name: "Paris", admin1: "Ile-de-France", country: "France", latitude: 1, longitude: 2 }] });
      if (url.includes("forecast"))
        return jsonRes({
          current: { temperature_2m: 20, apparent_temperature: 19, relative_humidity_2m: 50, wind_speed_10m: 5, weather_code: 0 },
          daily: { time: ["2026-12-22"], weather_code: [2], temperature_2m_max: [25], temperature_2m_min: [15], precipitation_probability_max: [10], uv_index_max: [4] },
        });
      return jsonRes({}, 404);
    },
    () => core.runTool("get_weather", { city: "Paris" })
  );
  check("get_weather maps Open-Meteo", w.place === "Paris, Ile-de-France, France" && w.temperature_c === 20 && w.condition === "clear sky" && w.daily.length === 1);
}
{
  const c = await withFetch(() => jsonRes({ rate: 0.5, date: "2026-12-22" }), () => core.runTool("convert_currency", { from: "usd", to: "eur", amount: 2 }));
  check("convert_currency maps Frankfurter", c.from === "USD" && c.to === "EUR" && c.rate === 0.5 && c.result === 1);
  const bad = await core.runTool("convert_currency", { from: "us", to: "eur" });
  check("convert_currency validates codes", !!bad.error);
}
{
  const t = await withFetch(() => jsonRes({ datetime: "2026-12-22 11:00", timezone: "Asia/Tokyo", utc_offset: "+09:00" }), () => core.runTool("get_time", { zone: "Asia/Tokyo" }));
  check("get_time maps worldclock", t.datetime === "2026-12-22 11:00" && t.utc_offset === "+09:00");
}
{
  const f = await withFetch(
    () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k === "content-type" ? "text/html" : null) },
      text: async () => "<html><head><title>Page</title></head><body><p>Hello <b>world</b></p><script>bad()</script></body></html>",
    }),
    () => core.runTool("fetch_url", { url: "https://example.com/x" })
  );
  check("fetch_url extracts readable text", f.title === "Page" && f.text.includes("Hello world") && !f.text.includes("bad()"));
  const badUrl = await core.runTool("fetch_url", { url: "ftp://x" });
  check("fetch_url rejects non-http schemes", !!badUrl.error);
}
{
  check("run_command is in the TUI tool list", core.TOOLS.some((t) => t.function.name === "run_command"));
  check(
    "coding tool list is focused (no weather/currency/time tools)",
    core.TOOLS.some((t) => t.function.name === "read_file") &&
      core.TOOLS.some((t) => t.function.name === "web_search") &&
      core.TOOLS.some((t) => t.function.name === "todo_write") &&
      !core.TOOLS.some((t) => ["get_weather", "get_air_quality", "convert_currency", "get_time"].includes(t.function.name)) &&
      core.GENERAL_TOOLS.some((t) => t.function.name === "get_weather")
  );
  const r = await core.runTool("run_command", { command: "printf hello" });
  check("run_command executes and captures stdout", r.exit_code === 0 && r.stdout === "hello" && r.stderr === "");
  const bad = await core.runTool("run_command", { command: "exit 3" });
  check("run_command reports nonzero exit", bad.exit_code === 3 && !bad.error);
  const empty = await core.runTool("run_command", { command: "  " });
  check("run_command rejects empty commands", !!empty.error);
  const cwd = await core.runTool("run_command", { command: "pwd", cwd: "~" });
  check("run_command expands home cwd", cwd.exit_code === 0 && cwd.stdout.trim() === process.env.HOME);
  const missing = await core.runTool("run_command", { command: "pwd", cwd: path.join(tmpRoot, "nope") });
  check("run_command rejects missing cwd", !!missing.error && /Directory not found/.test(missing.error));
  const timed = await core.runTool("run_command", { command: "sleep 2", timeout_ms: 500 });
  check("run_command times out", !!timed.error && /timed out/.test(timed.error));
  let asked = null;
  setApprovalHook(async (req) => {
    asked = req;
    return false;
  });
  const denied = await core.runTool("run_command", { command: "printf nope" });
  check("run_command asks approval and respects denial", asked && asked.kind === "command" && asked.command === "printf nope" && !!denied.error && /cancelled/i.test(denied.error) && !denied.stdout);
  setApprovalHook(null);
}
{
  check(
    "coding tools are in the TUI tool list",
    ["read_file", "list_files", "search_code", "edit_file", "write_file", "git_status", "git_diff"].every((n) =>
      core.TOOLS.some((t) => t.function.name === n)
    )
  );
  const list = await core.runTool("list_files", {});
  check("list_files shows workspace entries", list.entries.includes("src/math.js") && list.entries.includes("AGENTS.md"));
  const read = await core.runTool("read_file", { path: "src/math.js" });
  check("read_file returns lines + metadata", read.total_lines === 3 && read.content.includes("return a + b"));
  const slice = await core.runTool("read_file", { path: "src/math.js", start_line: 2, end_line: 2 });
  check("read_file supports line ranges", slice.content === "  return a + b;" && slice.start_line === 2 && slice.end_line === 2);
  const search = await core.runTool("search_code", { query: "return a + b" });
  check("search_code finds matching file/line", search.matches.length === 1 && search.matches[0].path === "src/math.js" && search.matches[0].line === 2);
  const outside = await core.runTool("read_file", { path: "../outside.txt" });
  check("coding tools reject paths outside workspace", !!outside.error && /outside the workspace/.test(outside.error));
  const secret = path.join(tmpRoot, "outside-secret.txt");
  fs.writeFileSync(secret, "secret");
  fs.symlinkSync(secret, path.join(workRoot, "escape.txt"));
  const escaped = await core.runTool("read_file", { path: "escape.txt" });
  check("coding tools reject symlink escapes", !!escaped.error && /outside the workspace/.test(escaped.error));
  fs.symlinkSync(path.join(tmpRoot, "missing.txt"), path.join(workRoot, "dangle.txt"));
  const dangling = await core.runTool("write_file", { path: "dangle.txt", content: "x" });
  check("coding tools reject dangling symlink escapes", !!dangling.error && /outside the workspace/.test(dangling.error));
  fs.symlinkSync("src/math.js", path.join(workRoot, "alias.js"));
  const aliased = await core.runTool("read_file", { path: "alias.js" });
  check("coding tools allow symlinks inside workspace", !aliased.error && aliased.content.includes("return a + b"));
  fs.writeFileSync(path.join(workRoot, "..dotfile"), "dot\n");
  const dotted = await core.runTool("read_file", { path: "..dotfile" });
  check("coding tools allow in-workspace names starting with dots", !dotted.error && dotted.content.includes("dot"));
  let approvals = [];
  setApprovalHook(async (req) => {
    approvals.push(req.kind);
    return true;
  });
  const edit = await core.runTool("edit_file", { path: "src/math.js", old_string: "a + b", new_string: "a - b" });
  check("edit_file replaces exact text and asks approval", edit.replacements === 1 && approvals.includes("edit") && fs.readFileSync(path.join(workRoot, "src", "math.js"), "utf8").includes("a - b"));
  check("file change history records the edit", listFileChanges().some((c) => c.kind === "edit" && c.path === "src/math.js"));
  const rewind = rewindLastChange();
  check("rewindLastChange restores the previous content", rewind.restored && fs.readFileSync(path.join(workRoot, "src", "math.js"), "utf8").includes("a + b"));
  const ambiguous = await core.runTool("edit_file", { path: "src/math.js", old_string: "a", new_string: "x" });
  check("edit_file rejects ambiguous matches", !!ambiguous.error && /appears/.test(ambiguous.error));
  const write = await core.runTool("write_file", { path: "notes/new.txt", content: "hello\n" });
  check("write_file creates parent dirs and asks approval", write.created && approvals.includes("write") && fs.existsSync(path.join(workRoot, "notes", "new.txt")));
  const removed = rewindLastChange();
  check("rewindLastChange removes a newly created file", removed.removed && !fs.existsSync(path.join(workRoot, "notes", "new.txt")));
  setApprovalHook(async () => false);
  const deniedEdit = await core.runTool("edit_file", { path: "src/math.js", old_string: "a + b", new_string: "a - b" });
  check("edit_file respects approval denial", !!deniedEdit.error && /cancelled/i.test(deniedEdit.error));
  setApprovalHook(null);
  fs.writeFileSync(path.join(workRoot, "src", "math.js"), "export function add(a, b) {\n  return a + b;\n}\n");
  const git = await core.runTool("git_status", {});
  check("git_status explains non-git workspace", !!git.error && /git repository/i.test(git.error));
  const ctx = workspace.workspaceContext();
  check("workspaceContext includes root, rules, and git state", ctx.includes(workRoot) && ctx.includes("Run the tests before claiming done") && ctx.includes("Git:"));
  fs.writeFileSync(path.join(workRoot, "SKILL.md"), "# Coding skill\n\nAlways run tests after editing. Prefer read_file before edit_file.\n");
  const ctxWithSkill = workspace.workspaceContext();
  check("workspaceContext injects SKILL.md skills", ctxWithSkill.includes("Agent skills") && ctxWithSkill.includes("Always run tests after editing"));
  const skill = workspace.readSkillFile();
  check("readSkillFile reads SKILL.md", !!skill && skill.name === "SKILL.md" && skill.text.includes("Coding skill"));
  const split = workspace.splitForCompaction([1, 2, 3, 4, 5, 6, 7, 8], 3);
  check("splitForCompaction keeps recent turns verbatim", split.older.length === 5 && split.recent.length === 3 && split.recent.join() === "6,7,8");
  {
    const big = (s) => s + " " + "x".repeat(150);
    const roleMsgs = [
      { role: "user", content: big("u1") }, { role: "assistant", content: big("a1") },
      { role: "user", content: big("u2") }, { role: "assistant", content: big("a2") },
      { role: "user", content: big("u3") }, { role: "assistant", content: big("a3") },
    ];
    const bounded = workspace.splitForCompaction(roleMsgs, 6, 200);
    check("splitForCompaction respects the token budget and starts recent on a user message",
      bounded.recent.length === 4 && bounded.recent[0].role === "user" && bounded.older.length === 2);
  }
  {
    const app = new App({ terminal: fakeTerminal() });
    const names = app.activeTools().map((t) => t.function.name);
    check("subagent tool is registered and the child gets read-only tools only",
      names.includes("subagent") && app.subagentTools().length >= 5 &&
      !app.subagentTools().some((t) => ["edit_file", "write_file", "run_command"].includes(t.function.name)));
    const appSrc = fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
    const chatSrc = fs.readFileSync(new URL("../src/chat.js", import.meta.url), "utf8");
    check("subagent runs through toolRunner and compaction accepts a focus",
      appSrc.includes("runToolWithSubagents") && appSrc.includes("runSubagent(") &&
      chatSrc.includes("toolRunner") && appSrc.includes("compactChat(false, rest)") && appSrc.includes("Extra focus requested by the user"));
  }
  const mem = workspace.appendMemory("remember this fact");
  check("appendMemory writes project memory", !mem.error && fs.readFileSync(workspace.memoryPath(), "utf8").includes("remember this fact"));
  const wsInfo = workspace.workspaceSummary();
  check("workspaceSummary includes root, test command and rules", wsInfo.root === workRoot && wsInfo.test === "npm test" && wsInfo.rules === "AGENTS.md");
  const detected = workspace.detectTestCommand();
  check("detectTestCommand reads package.json scripts.test", detected && detected.command === "npm test" && detected.source.includes("package.json"));
  const template = workspace.initAgentsTemplate();
  check("initAgentsTemplate includes the project, test command, and rules", template.includes(path.basename(workRoot)) && template.includes("npm test") && template.includes("## Conventions"));
  const todo = await core.runTool("todo_write", {
    todos: [
      { content: "Inspect", status: "completed" },
      { content: "Fix", status: "in_progress" },
    ],
  });
  const badTodo = await core.runTool("todo_write", {
    todos: [
      { content: "A", status: "in_progress" },
      { content: "B", status: "in_progress" },
    ],
  });
  check(
    "todo_write validates and returns the visible plan",
    todo.total === 2 && todo.completed === 1 && todo.todos[1].status === "in_progress" && !!badTodo.error && /one todo/i.test(badTodo.error)
  );
  const info = new InfoDialog({ title: "x", body: "line1\nline2" }).render(60).join("\n");
  check("InfoDialog renders a scrollable-looking info panel", info.includes("line1") && info.includes("Enter / Esc close"));
}
{
  const view = new MessageView(
    {
      role: "assistant",
      content: "Done.",
      plan: [
        { content: "Read the file", status: "completed" },
        { content: "Patch it", status: "in_progress" },
      ],
      toolCalls: [
        { name: "read_file", detail: "src/math.js", status: "done", ms: 12, summary: "Read src/math.js (3 lines)" },
        { name: "run_command", detail: "npm test", status: "error", ms: 30, summary: "exit 1" },
      ],
    },
    { modelLabel: "kilo/free" }
  );
  const text = view.render(80).join("\n");
  check("MessageView renders step-by-step tool calls with results", text.includes("read_file") && text.includes("src/math.js") && text.includes("done") && text.includes("12ms") && text.includes("└") && text.includes("Read src/math.js (3 lines)") && text.includes("run_command") && text.includes("failed") && text.includes("exit 1"));
  check("MessageView renders the visible task plan", text.includes("Updated Plan") && text.includes("Read the file") && text.includes("Patch it") && text.includes("✓") && text.includes("→"));
}
{
  // Long reasoning collapses to THINK_MAX_LINES with an overflow count line.
  const longReasoning = "The model reasons step by step. " + "x ".repeat(200);
  const view = new MessageView({ role: "assistant", reasoning: longReasoning }, { modelLabel: "kilo/free" });
  const lines = view.render(80);
  const joined = lines.join("\n");
  const thinkLineIdx = joined.indexOf("Thought");
  const bodyLines = joined.slice(thinkLineIdx + 1).split("\n").filter((l) => l.includes("▏"));
  const visibleBody = bodyLines.filter((l) => !l.includes("more lines"));
  check("MessageView collapses long reasoning to <= THINK_MAX_LINES", visibleBody.length <= 4);
  check("MessageView shows overflow count line", bodyLines.some((l) => l.includes("more lines")));
}
{
  check("terminal key mapping", keyToTmux("enter") === "C-m" && keyToTmux("\u0003") === "C-c" && keyToTmux("up") === "Up");
  const sent = [];
  let closed = false;
  const fake = {
    name: "fake",
    resize(c, r) {
      sent.push(`resize:${c}x${r}`);
      return true;
    },
    read() {
      return { text: "bash$ echo hi\nhi", alive: true };
    },
    key(k) {
      sent.push(`key:${k}`);
      return true;
    },
    write(t) {
      sent.push(`text:${t}`);
      return true;
    },
  };
  const pane = new TerminalPane({ session: fake, rows: 12, onClose: () => (closed = true) });
  const lines = pane.render(50);
  const text = lines.join("\n");
  check("TerminalPane renders the PTY screen within width", text.includes("PTY terminal") && text.includes("echo hi") && lines.every((l) => visibleWidth(l) <= 50));
  pane.handleInput("a");
  pane.handleInput("\r");
  pane.handleInput("\u0003");
  pane.handleInput("\u001bOP");
  pane.handleInput("\u0011");
  check("TerminalPane forwards keys and closes on Ctrl+Q", sent.includes("text:a") && sent.includes("key:enter") && sent.includes("key:C-c") && sent.includes("text:\u001bOP") && closed);
}
{
  check(
    "safe command classifier allows read-only commands",
    ["ls -la", "cat src/math.js", "git status", "git diff --stat", "git log --oneline -5", "grep -R foo src", "rg foo src", "node --version", "pwd"].every((c) => isSafeCommand(c))
  );
  check(
    "safe command classifier rejects mutations and shell syntax",
    ["rm -rf src", "git branch -D main", "git diff --output=x", "ls; rm -rf src", "ls | sh", "cat .env", "curl https://example.com", "npm test", 'cat "".env', 'git log ""--output=pwn.txt'].every((c) => !isSafeCommand(c))
  );
}
check("unknown tool returns an error", (await core.runTool("nope", {})).error?.includes("Unknown tool"));

// ── 5. MCP helpers + clients ──────────────────────────────────────────────

check("McpMessage: plain JSON", extractMcpMessage('{"jsonrpc":"2.0","id":7,"result":{"ok":1}}', 7).ok === 1);
check("McpMessage: SSE picks the matching id", extractMcpMessage('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":2}}\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"b":3}}\n', 2).b === 3);
check("McpMessage: protocol error throws", (() => {
  try { extractMcpMessage('{"jsonrpc":"2.0","id":1,"error":{"code":-1,"message":"boom"}}', 1); return false; } catch (e) { return /boom/.test(e.message); }
})());
check("McpMessage: mismatched id rejected", (() => {
  try { extractMcpMessage('{"jsonrpc":"2.0","id":1,"result":{}}', 2); return false; } catch { return true; }
})());
check(
  "extractToolText joins + caps + isError",
  extractToolText({ content: [{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }] }) === "a\n[image content omitted]\nb" &&
    extractToolText({ content: [], isError: true }) === "MCP tool reported an error." &&
    extractToolText({ content: [{ type: "text", text: "x".repeat(30000) }] }).includes("truncated at 24000")
);

{
  // GitHub MCP: initialize → tools/list → tools/call through a mocked fetch
  let seenAuth = "";
  let seenReadonly = "";
  let sid = "";
  const ghMock = (url, opts) => {
    const body = JSON.parse(String(opts.body || "{}"));
    const headers = opts.headers || {};
    if (headers.Authorization) seenAuth = headers.Authorization;
    if (headers["X-MCP-Readonly"]) seenReadonly = headers["X-MCP-Readonly"];
    if (headers["Mcp-Session-Id"]) sid = headers["Mcp-Session-Id"];
    if (body.method === "initialize")
      return jsonRes({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25" } }, 200, { "mcp-session-id": "sess-1" });
    if (body.method === "notifications/initialized") return { ok: true, status: 202, headers: { get: () => null }, text: async () => "" };
    if (body.method === "tools/list")
      return jsonRes({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search_repositories", description: "Search repos", inputSchema: { type: "object" } }] } }, 200, { "mcp-session-id": "sess-1" });
    if (body.method === "tools/call")
      return jsonRes({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "repo: Mark44928/FreeCode" }] } }, 200, { "mcp-session-id": "sess-1" });
    return jsonRes({}, 404);
  };
  await withFetch(ghMock, async () => {
    githubMcp.ghSetToken("ghp_test_token");
    githubMcp.ghSetReadonly(true);
    const tools = await githubMcp.ghTools();
    check("github MCP discovers tools at runtime", tools.length === 1 && tools[0].function.name === "gh_search_repositories");
    check("github MCP sends bearer + readonly + session headers", seenAuth === "Bearer ghp_test_token" && seenReadonly === "true" && sid === "sess-1");
    const out = await githubMcp.ghCall("gh_search_repositories", { query: "x" });
    check("github MCP call returns text", out === "repo: Mark44928/FreeCode");
    githubMcp.ghSetToken("");
    const none = await githubMcp.ghTools();
    check("github MCP without token yields no tools", none.length === 0);
  });
}
{
  // Wolfram MCP: keyless initialize + tools/list + tools/call
  let sawAuth = false;
  const wfMock = (url, opts) => {
    const body = JSON.parse(String(opts.body || "{}"));
    if (opts.headers?.Authorization) sawAuth = true;
    if (body.method === "initialize") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26" } }, 200, { "mcp-session-id": "w1" });
    if (body.method === "notifications/initialized") return { ok: true, status: 202, headers: { get: () => null }, text: async () => "" };
    if (body.method === "tools/list") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "WolframAlpha", description: "WA", inputSchema: { type: "object" } }] } });
    if (body.method === "tools/call") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "4" }] } });
    return jsonRes({}, 404);
  };
  await withFetch(wfMock, async () => {
    const tools = await wolframMcp.wfTools();
    check("wolfram MCP discovers tools at runtime", tools.length === 1 && tools[0].function.name === "wf_WolframAlpha");
    const out = await wolframMcp.wfCall("wf_WolframAlpha", { query: "2+2" });
    check("wolfram MCP call returns text", out === "4");
    check("wolfram MCP sends no auth header", sawAuth === false);
  });
}
{
  // Custom MCP: add config, approval gate, prefixed tools, HTTP round-trip
  const cdir = path.join(tmpRoot, "cmcp");
  const wcfg = path.join(cdir, "workspace", ".freecode", "mcp.json");
  const ucfg = path.join(cdir, "user", "mcp.json");
  customMcp.configurePaths(ucfg, wcfg);
  const added = customMcp.addServer({ mcpServers: { demo: { type: "http", url: "https://demo.example/mcp" } } });
  check("custom MCP addServer writes workspace config", added === 1 && fs.existsSync(wcfg));
  check("workspace MCP server starts pending approval", customMcp.cmStatus("demo").state === "pending" && (await customMcp.cmTools()).length === 0);
  customMcp.approveServer("demo", true);
  const cmMock = (url, opts) => {
    const body = JSON.parse(String(opts.body || "{}"));
    if (body.method === "initialize") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25" } }, 200, { "mcp-session-id": "c1" });
    if (body.method === "notifications/initialized") return { ok: true, status: 202, headers: { get: () => null }, text: async () => "" };
    if (body.method === "tools/list") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }] } });
    if (body.method === "tools/call") return jsonRes({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "hi" }] } });
    return jsonRes({}, 404);
  };
  await withFetch(cmMock, async () => {
    const tools = await customMcp.cmTools();
    check("custom MCP discovers tools with mcp_ prefix", tools.length === 1 && tools[0].function.name === "mcp_demo_echo");
    const out = await core.runTool("mcp_demo_echo", { x: 1 });
    check("custom MCP call routes through core.runTool", out && out.output === "hi");
  });
  customMcp.endAll();
}

// ── 6. store ──────────────────────────────────────────────────────────────

{
  const cfg = store.loadConfig();
  check("config defaults: banner/powerline on, angled style + match cap, YOLO/autoEdits/plan off, safe commands on, auto-compact on, free-only listing, paid off", cfg.settings.showBanner === true && cfg.settings.powerline === true && cfg.settings.powerlineStyle === "angled" && cfg.settings.powerlineCap === "match" && cfg.settings.yolo === false && cfg.settings.autoEdits === false && cfg.settings.plan === false && cfg.settings.safeCommands === true && cfg.settings.autoCompact === true && cfg.settings.showPaid === false && cfg.settings.showReasoning === true && Array.isArray(cfg.settings.allowTools) && Array.isArray(cfg.settings.denyTools));
  // Granular tool allow/deny rules (Claude Code-style glob patterns).
  check("matchesToolPattern exact + prefix + suffix + glob", matchesToolPattern("run_command", ["run_command"]) && matchesToolPattern("read_file", ["read_*"]) && matchesToolPattern("edit_file", ["*_file"]) && matchesToolPattern("write_file", ["*_file"]) && matchesToolPattern("anything", ["*"]) && !matchesToolPattern("run_command", ["edit_*"]) && !matchesToolPattern("x", []));
  cfg.keys.nvidia = "nvapi-test";
  cfg.settings.showPaid = true;
  cfg.settings.showBanner = false;
  cfg.settings.powerline = false;
  cfg.settings.powerlineStyle = "round";
  cfg.settings.powerlineCap = "slant";
  cfg.settings.yolo = true;
  cfg.settings.autoEdits = true;
  cfg.settings.plan = true;
  cfg.settings.safeCommands = false;
  cfg.settings.autoCompact = false;
  store.saveConfig(cfg);
  const again = store.loadConfig();
  check("config round-trips", again.keys.nvidia === "nvapi-test" && again.settings.showPaid === true && again.settings.showBanner === false && again.settings.powerline === false && again.settings.powerlineStyle === "round" && again.settings.powerlineCap === "slant" && again.settings.yolo === true && again.settings.autoEdits === true && again.settings.plan === true && again.settings.safeCommands === false && again.settings.autoCompact === false);
  const mode = fs.statSync(path.join(store.configDir(), "config.json")).mode & 0o777;
  check("config file is 0600 (keys)", mode === 0o600, String(mode.toString(8)));
  fs.writeFileSync(path.join(store.configDir(), "config.json"), '{"settings":{"__proto__":{"yolo":true}}}', { mode: 0o600 });
  const protoCfg = store.loadConfig();
  check("loadConfig ignores __proto__ pollution", Object.getPrototypeOf(protoCfg.settings) === Object.prototype && protoCfg.settings.yolo === false);
  store.saveConfig(protoCfg);

  // Output cap: fresh configs default to auto (0); the legacy 2048 hard default
  // migrates to auto on load.
  check("fresh config defaults maxTokens to auto", store.DEFAULT_CONFIG.settings.maxTokens === 0);
  const legacy = store.loadConfig();
  legacy.settings.maxTokens = 2048;
  store.saveConfig(legacy);
  check("legacy maxTokens 2048 migrates to auto", store.loadConfig().settings.maxTokens === 0);

  const ek = store.effectiveKeys({ keys: { openrouter: "cfg-key" } }, { OPENROUTER_API_KEY: "env-key", NVIDIA_API_KEY: "env-nv" });
  check("effectiveKeys: env fills gaps, config wins", ek.openrouter === "cfg-key" && ek.nvidia === "env-nv");

  const secret = store.newChat(true);
  const normal = store.newChat(false, "m1");
  secret.messages.push({ role: "user", content: "secret text" });
  normal.messages.push({ role: "user", content: "normal text" });
  store.saveChats([secret, normal], secret.id);
  const loaded = store.loadChats();
  check("secret chats never hit disk", loaded.chats.length === 1 && loaded.chats[0].id === normal.id);
  check("activeId pointing at a secret chat is cleared", loaded.activeId === "");

  const drafts = { [normal.id]: "draft text", [secret.id]: "secret draft" };
  store.saveDrafts(drafts, [secret, normal]);
  const dloaded = store.loadDrafts();
  check("drafts persist for saved chats only", dloaded[normal.id] === "draft text" && !(secret.id in dloaded));
}

// ── 6b. starter suggestions ───────────────────────────────────────────────

{
  check(
    "suggestion pool is large and well-formed",
    suggestions.SUGGESTION_POOL.length >= 30 && suggestions.SUGGESTION_POOL.every((s) => s.label && s.prompt && s.cat)
  );
  const rolled = suggestions.rollSuggestions({ github: false, count: 6 });
  check("rollSuggestions: six from distinct categories", rolled.length === 6 && new Set(rolled.map((s) => s.cat)).size === 6);
  check("rollSuggestions: no GitHub prompts without a token", !rolled.some((s) => s.cat === "github"));
  const withGh = suggestions.rollSuggestions({ github: true, count: 6 });
  check("rollSuggestions: six distinct categories with GitHub on", withGh.length === 6 && new Set(withGh.map((s) => s.cat)).size === 6);
}

// ── 7. chat helpers (export/import/fork/search/system) ────────────────────

{
  const chat = {
    id: "c1",
    title: "Trip plan",
    messages: [
      { role: "user", content: "Plan a trip to Tokyo", attachments: [{ name: "a.txt", kind: "text", text: "notes" }] },
      { role: "assistant", content: "Day 1: Tokyo tower", reasoning: "thinking", sources: [{ n: 1, title: "T", url: "https://e.com", snippet: "S" }] },
    ],
    custom: "be brief",
    updated: 1234,
  };
  const md = core.exportMarkdown(chat);
  check("exportMarkdown includes title, turns, attachment", md.startsWith("# Trip plan") && md.includes("## You [attachment: a.txt]") && md.includes("Day 1: Tokyo tower"));
  check("exportText joins turns", core.exportText(chat).includes("You: Plan a trip to Tokyo") && core.exportText(chat).includes("FreeCode: Day 1"));
  check("chatSearch full-text with snippet", core.chatSearch(chat, "tower")?.hits === 1 && core.chatSearch(chat, "zzz") === null);
  const fork = core.forkChat(chat, 0, "c2", 999);
  check("forkChat copies through the index", fork.messages.length === 1 && fork.id === "c2" && fork.custom === "");
  const json = JSON.stringify(exportChatJson(chat));
  const parsed = core.parseChatImport(json);
  check("exportChatJson round-trips through parseChatImport", parsed.chats.length === 1 && parsed.chats[0].messages.length === 2 && parsed.chats[0].messages[1].sources.length === 1 && parsed.chats[0].custom === "");
  const bad = core.parseChatImport("{not json");
  check("parseChatImport rejects malformed JSON", !!bad.error && bad.chats.length === 0);
  const over = core.parseChatImport(JSON.stringify({ messages: Array.from({ length: 501 }, (_, i) => ({ role: "user", content: String(i) })) }));
  check("parseChatImport rejects oversized chats loudly", !!over.error && /too many messages/.test(over.error) && over.chats.length === 0);
  const sys = core.composeSystem(["x", "prefer metric"]);
  check("composeSystem keeps rules and appends prefs additively", sys.includes(core.SYSTEM_PROMPT) && sys.includes("do not override") && sys.includes("prefer metric"));
  check("system prompt teaches agent-style tool use", core.SYSTEM_PROMPT.includes("preamble") && core.SYSTEM_PROMPT.includes("todo_write") && core.SYSTEM_PROMPT.includes("PLAN mode") && core.SYSTEM_PROMPT.includes("smallest complete change"));
  check("contextState levels", core.contextState(96, 100).level === "full" && core.contextState(85, 100).level === "high" && core.contextState(10, 100).level === "ok");
  check("fmtK formats tokens", fmtK(1048576) === "1M" && fmtK(262144) === "262k" && fmtK(0) === "0");
  check("estimateTokens counts text + attachments", core.estimateTokens([{ role: "user", content: "abcd" }, { role: "user", content: "", attachments: [{ kind: "image" }] }]) === 901);
}

// ── 8. UI component render checks (no terminal needed) ────────────────────

function linesFit(lines, width) {
  return lines.every((l) => visibleWidth(l) <= width);
}
{
  const user = { role: "user", content: "Hello there, this is a long user message that should wrap across lines in the transcript view.", ts: 1 };
  const view = new MessageView(user);
  const lines = view.render(40);
  check("MessageView user renders and wraps within width", lines.length > 2 && linesFit(lines, 40) && lines.join("\n").includes("Hello there"));
}
{
  const asst = {
    role: "assistant",
    content: "# Title\n\nSome **bold** text and `code`.\n\n- item one\n- item two",
    reasoning: "Let me think about this carefully.",
    reasoningMs: 1500,
    sources: [{ n: 1, title: "Example", url: "https://example.com", snippet: "s" }],
    ts: 1,
    modelLabel: "kilo/free-model",
  };
  const view = new MessageView(asst, { showReasoning: true });
  const lines = view.render(50);
  const text = lines.join("\n");
  check("MessageView assistant renders markdown + reasoning + sources", text.includes("Title") && text.includes("Let me think") && text.includes("Example") && linesFit(lines, 50));
  const hidden = new MessageView(asst, { showReasoning: false });
  check("showReasoning=false hides the trace", !hidden.render(50).join("\n").includes("Let me think"));
  const failed = new MessageView({ role: "assistant", content: "", failed: true, failMsg: "boom", failKind: "rate", ts: 1 });
  check("failed message shows error + retry hint", failed.render(50).join("\n").includes("boom") && failed.render(50).join("\n").includes("/retry"));
  const streaming = new MessageView({ role: "assistant", content: "", streaming: true });
  check("streaming empty assistant shows an indicator", streaming.render(40).join("\n").includes("…"));
}
{
  const line = new LineView(() => "x".repeat(200));
  check("LineView truncates to width", visibleWidth(line.render(30)[0]) <= 30);
}
{
  let got = null;
  const picker = new SearchPicker({
    title: "Pick",
    getItems: (q) => [1, 2, 3].map((n) => ({ value: `v${n}`, label: `item-${n}`, description: q ? `q=${q}` : "" })).filter((i) => !q || i.label.includes(q)),
    maxVisible: 5,
    onSelect: (item) => {
      got = item;
    },
    onCancel: () => {},
  });
  const before = picker.render(60).join("\n");
  check("SearchPicker title carries the item count", before.includes("Pick") && before.includes("(3)"));
  picker.handleInput("2");
  const after = picker.render(60).join("\n");
  check("SearchPicker filters as you type", after.includes("(1)") && after.includes("item-2"));
  picker.handleInput("\r");
  check("SearchPicker Enter selects the filtered item", got && got.value === "v2");
  check("SearchPicker renders within width", linesFit(picker.render(60), 60));
}
{
  const panel = new Panel(new LineView(() => "dialog line"));
  const lines = panel.render(40);
  check("Panel fills full width with padding rows", lines.length >= 3 && lines.every((l) => visibleWidth(l) === 40));
{
  const w = new WelcomeView({ getModelLabel: () => "kilo/free-model", fresh: true });
  const lines = w.render(60);
  const text = lines.join("\n");
  check("WelcomeView shows the figlet banner + onboarding + the resolved model", text.includes("| __| _ ___ ___") && text.includes("FreeChat's coding sibling") && text.includes("kilo/free-model") && lines.every((l) => visibleWidth(l) <= 60));
  const narrow = new WelcomeView({ getModelLabel: () => "m", fresh: true }).render(30).join("\n");
  check("WelcomeView falls back to a text title on a narrow screen", narrow.includes("FreeCode TUI"));
  const wsView = new WelcomeView({
    getModelLabel: () => "m",
    getWorkspace: () => ({ root: "/tmp/repo", branch: "main", dirty: true, changed: 2, test: "npm test", rules: "AGENTS.md" }),
  });
  const wsText = wsView.render(80).join("\n");
  check("WelcomeView shows workspace, git, test command and rules", wsText.includes("Workspace") && wsText.includes("/tmp/repo") && wsText.includes("main*") && wsText.includes("npm test") && wsText.includes("AGENTS.md"));
  const empty = new WelcomeView({ getModelLabel: () => "", fresh: true });
  check("WelcomeView handles a not-yet-resolved model", empty.render(60).join("\n").includes("Picking a free model"));
  const s = new WelcomeView({ getModelLabel: () => "m", fresh: false, getSuggestions: () => [{ label: "Weather in Manila?", prompt: "x", cat: "weather" }] });
  const st = s.render(60).join("\n");
  check("WelcomeView keeps the banner + starter prompts when not fresh", st.includes("Weather in Manila?") && st.includes("Starter prompts") && st.includes("| __| _ ___ ___"));
  const off = new WelcomeView({ getModelLabel: () => "m", fresh: false, showBanner: false, getSuggestions: () => [{ label: "Weather in Manila?", prompt: "x", cat: "weather" }] });
  const ot = off.render(60).join("\n");
  check("WelcomeView hides the banner when showBanner is off", !ot.includes("| __| _ ___ ___") && !ot.includes("FreeCode TUI") && ot.includes("Get started"));
  s.setShowBanner(false);
  check("WelcomeView setShowBanner invalidates the banner", !s.render(60).join("\n").includes("| __| _ ___ ___"));
}
}
{
  const help = new HelpDialog(() => {}).render(80).join("\n");
  check("Help lists /undo, Ctrl+K and Ctrl+S", help.includes("/undo") && help.includes("Ctrl+K") && help.includes("Ctrl+S"));
}

// ── 9. App logic with a fake terminal (no event loop started) ─────────────

function fakeTerminal(columns = 120, rows = 36) {
  return {
    columns,
    rows,
    kittyProtocolActive: false,
    start() {},
    stop() {},
    write() {},
    moveBy() {},
    hideCursor() {},
    showCursor() {},
    clearLine() {},
    clearFromCursor() {},
    clearScreen() {},
    setTitle() {},
    setProgress() {},
    drainInput: async () => {},
  };
}

// Isolate config/data dirs + env keys for the app instance
appTmp = fs.mkdtempSync(path.join(os.tmpdir(), "freecode-tui-app-"));
process.env.FREECODE_TUI_CONFIG = path.join(appTmp, "config");
process.env.FREECODE_TUI_DATA = path.join(appTmp, "data");
process.env.FREECODE_TUI_CACHE = path.join(appTmp, "cache");
const envBackup = {};
for (const k of Object.keys(process.env)) {
  if (/^(NVIDIA_API_KEY|NVAPI_KEY|SAMBANOVA_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|OPENROUTER_API_KEY|REQUESTY_API_KEY|HANZO_API_KEY|AGNES_API_KEY|MEGANOVA_API_KEY|SANDBASE_API_KEY|ZAI_API_KEY|Z_AI_API_KEY|FREECODE_CUSTOM_KEY|FREECHAT_CUSTOM_KEY|FREECODE_GITHUB_TOKEN|FREECHAT_GITHUB_TOKEN)$/.test(k)) {
    envBackup[k] = process.env[k];
    delete process.env[k];
  }
}
{
  const app = new App({ terminal: fakeTerminal() });
  app.perGate = {
    kilo: [
      { gate: "kilo", id: "k/free", free: true, caps: ["tools"], ctx: 1000, label: "k/free" },
      { gate: "kilo", id: "k/paid", free: false, caps: [], ctx: 1000, label: "k/paid" },
    ],
    nvidia: [{ gate: "nvidia", id: "nv/a", free: false, caps: ["tools"], ctx: 2048, label: "nv/a" }],
  };
  app.cfg.settings.autoRouteModel = true;
  app.applyModels();
  check("App: default visible model is a free row", app.models.length === 3 && app.visibleModels().length === 2 && app.visibleModels().some((m) => m.id === "k/free"));
  check("App: auto-pick lands on a usable keyless model, not a key-gated one", app.gateway === "kilo" && app.model === "k/free");
  check("App: usableModels excludes key-required gateways when no key is set", app.usableModels().length === 1 && app.usableModels()[0].id === "k/free");
  app.keys.nvidia = "nv-key";
  check("App: usableModels includes a keyed gateway once its key is present", app.usableModels().length === 2);
  delete app.keys.nvidia;
  check("App: picker hides keyed providers without a key by default", app.pickerModels().length === 1 && app.pickerModels()[0].id === "k/free");
  app.cfg.settings.hideKeyedNoKey = false;
  check("App: picker shows keyed providers again when hiding is off", app.pickerModels().length === 2);
  app.cfg.settings.hideKeyedNoKey = true;
  app.cfg.settings.showPaid = true;
  check("App: showPaid=true exposes paid rows", app.visibleModels().length === 3);
  app.cfg.settings.showPaid = false;
  app.applyModels();
  const modelsBackup = app.models;
  app.models = [];
  const emptyPicker = app.modelPickerComponent();
  app.models = modelsBackup;
  check("App: empty model picker renders a loading note instead of crashing", typeof emptyPicker.render === "function" && emptyPicker.render(60).join("\n").includes("still loading"));

  // welcome banner: on by default, toggleable from settings
  app.rebuildTranscript();
  check("App: empty chat welcome shows the ASCII banner", !!app.welcomeView && app.welcomeView.render(60).join("\n").includes("| __| _ ___ ___"));
  app.onSettingChanged("showBanner", "off");
  check("App: ASCII banner setting turns the banner off", app.cfg.settings.showBanner === false && !app.welcomeView.render(60).join("\n").includes("| __| _ ___ ___"));
  app.onSettingChanged("showBanner", "on");
  check("App: ASCII banner setting turns the banner back on", app.welcomeView.render(60).join("\n").includes("| __| _ ___ ___"));

  // powerline glyphs: separate toggle from Nerd Font icons
  check("App: header + status use Powerline arrows by default", app.headerLine().includes("\ue0b0") && app.statusLine().includes("\ue0b0"));
  app.onSettingChanged("powerline", "off");
  check("App: powerline off drops arrows but keeps Nerd Font icons", app.cfg.settings.powerline === false && !app.headerLine().includes("\ue0b0") && !app.statusLine().includes("\ue0b0") && app.headerLine().includes(ICONS.robot));
  app.onSettingChanged("powerline", "on");
  check("App: powerline setting turns arrows back on", app.headerLine().includes("\ue0b0") && app.statusLine().includes("\ue0b0"));

  // powerline styles: round / slant / flat / etc.
  app.onSettingChanged("powerlineStyle", "round");
  check("App: round Powerline style renders rounded separators", app.cfg.settings.powerlineStyle === "round" && app.headerLine().includes("\ue0b4") && !app.headerLine().includes("\ue0b0"));
  app.onSettingChanged("powerlineStyle", "slant");
  check("App: slant Powerline style renders slanted separators", app.headerLine().includes("\ue0b8"));
  app.onSettingChanged("powerlineStyle", "flat");
  check("App: flat Powerline style drops separator glyphs", !app.headerLine().includes("\ue0b0") && !app.headerLine().includes("\ue0b4") && !app.headerLine().includes("\ue0b8") && app.headerLine().includes("FreeCode TUI"));
  app.onSettingChanged("powerlineStyle", "angled");
  check("App: Powerline style resets to angled", app.headerLine().includes("\ue0b0") && app.cfg.settings.powerlineStyle === "angled");
  app.onSettingChanged("powerlineStyle", "slant");
  app.onSettingChanged("powerlineCap", "round");
  check("App: cap can differ from separator style", app.cfg.settings.powerlineCap === "round" && app.headerLine().includes("\ue0b8") && app.headerLine().includes("\ue0b4"));
  app.onSettingChanged("powerlineCap", "match");
  app.onSettingChanged("powerlineStyle", "angled");
  check("App: Powerline cap resets to match", app.cfg.settings.powerlineCap === "match" && app.headerLine().includes("\ue0b0"));

  // YOLO mode: auto-approve commands, indicated once in the status mode chip
  check("App: YOLO mode defaults off", app.cfg.settings.yolo === false && !app.headerLine().includes("YOLO") && !app.statusLine().includes("YOLO"));
  app.onSettingChanged("yolo", "on");
  const yoloRun = await core.runTool("run_command", { command: "printf yolo" });
  check("App: YOLO mode auto-approves run_command", app.cfg.settings.yolo === true && yoloRun.exit_code === 0 && yoloRun.stdout === "yolo" && app.statusLine().includes("YOLO"));
  check("App: YOLO indicator is not duplicated in header", !app.headerLine().includes("YOLO"));
  app.onSettingChanged("yolo", "off");
  app.setStatus("", "info", 0);
  check("App: YOLO mode can be turned off", app.cfg.settings.yolo === false && !app.headerLine().includes("YOLO") && !app.statusLine().includes("YOLO"));

  // safe commands: read-only commands skip the approval dialog
  const safeRun = await core.runTool("run_command", { command: "pwd" });
  check("App: safe read-only command auto-runs without a dialog", app.cfg.settings.safeCommands === true && safeRun.exit_code === 0 && safeRun.stdout.trim() === workRoot);
  app.onSettingChanged("safeCommands", "off");
  check("App: safe commands can be disabled", app.cfg.settings.safeCommands === false);
  app.onSettingChanged("safeCommands", "on");

  // coding permission modes: plan + auto-approve edits
  app.onSettingChanged("plan", "on");
  const planTools = app.activeTools().map((t) => t.function.name);
  check(
    "App: plan mode hides mutating tools and shows PLAN status chip",
    app.cfg.settings.plan === true &&
      app.statusLine().includes("PLAN") &&
      !app.headerLine().includes("PLAN") &&
      planTools.includes("read_file") &&
      !planTools.includes("edit_file") &&
      !planTools.includes("write_file") &&
      !planTools.includes("run_command")
  );
  const blocked = await core.runTool("edit_file", { path: "src/math.js", old_string: "a + b", new_string: "a - b" });
  check("App: plan mode blocks edits even with auto-approve", !!blocked.error && /cancelled/i.test(blocked.error));
  app.onSettingChanged("plan", "off");
  check("App: plan mode clears the PLAN status chip", !app.statusLine().includes("PLAN") && !app.headerLine().includes("PLAN") && app.activeTools().some((t) => t.function.name === "edit_file"));

  app.onSettingChanged("autoEdits", "on");
  const autoEdited = await core.runTool("edit_file", { path: "src/math.js", old_string: "a + b", new_string: "a - b" });
  check("App: auto-approve edits applies edit_file without a dialog", app.cfg.settings.autoEdits === true && autoEdited.replacements === 1 && fs.readFileSync(path.join(workRoot, "src", "math.js"), "utf8").includes("a - b"));
  app.onSettingChanged("autoEdits", "off");
  fs.writeFileSync(path.join(workRoot, "src", "math.js"), "export function add(a, b) {\n  return a + b;\n}\n");

  // Settings overlay must not abort a running model: Ctrl+C closes the overlay,
  // Escape is left to the list component.
  let aborted = false;
  app.streaming = true;
  app.abort = { abort() { aborted = true; } };
  app.openSettings();
  const escResult = app.onGlobalKey("\x1b");
  check("App: Escape with settings open does not abort the model", !escResult && !aborted && app.tui.hasOverlay());
  const ctrlResult = app.onGlobalKey("\x03");
  check("App: Ctrl+C with settings open closes it instead of aborting the model", !!ctrlResult?.consume && !aborted && !app.tui.hasOverlay());
  app.streaming = false;
  app.abort = null;

  const doc = app.doctorReport();
  check("App: doctor reports workspace, node and permission modes", doc.includes("Workspace:") && doc.includes("Node:") && doc.includes("Permissions:") && doc.includes("Test command: npm test"));
  const ctxReport = app.contextReport();
  check("App: context report includes model, tools and permissions", ctxReport.includes("Model:") && ctxReport.includes("Tools (") && ctxReport.includes("Permissions:"));
  app.streaming = true;
  app.streamStart = Date.now() - 2100;
  app.status = "reading files";
  const working = app.statusLine();
  app.streaming = false;
  app.streamStart = 0;
  app.status = "";
  check("App: status bar shows live activity, elapsed time and interrupt hint", working.includes("reading files") && working.includes("2s") && working.includes("Esc stops"));

  // delete last turn + undo
  const chat = app.currentChat(true);
  chat.messages.push({ role: "user", content: "hi" }, { role: "assistant", content: "hello" });
  app.deleteLast();
  check("App: deleteLast removes the last turn", chat.messages.length === 0 && app.lastDeleted?.messages.length === 2);
  app.undoCommand();
  check("App: undo restores the deleted turn", chat.messages.length === 2 && chat.messages[0].content === "hi");
  chat.messages.push({ role: "user", content: "hi2" }, { role: "assistant", content: "hello2" });
  app.deleteLast();
  chat.messages.push({ role: "user", content: "later" });
  app.undoCommand();
  check("App: undo keeps messages added after a delete", chat.messages.length === 5 && chat.messages[2].content === "hi2" && chat.messages[4].content === "later");
  chat.messages.length = 2;

  // delete chat + undo
  const first = app.chats[0];
  app.deleteChat(first);
  check("App: deleteChat removes it and keeps an undo slot", !app.chats.includes(first) && app.deletedChat?.chat === first);
  app.undoCommand();
  check("App: undo restores the deleted chat", app.chats.includes(first) && app.activeId === first.id);

  chat.messages.push({ role: "user", content: "first" }, { role: "assistant", content: "ans" }, { role: "user", content: "latest" });
  let regenerated = null;
  app.send = async (text) => {
    regenerated = text;
  };
  app.regenerateLast();
  delete app.send;
  chat.messages.length = 2;
  check("App: regenerate resends a trailing user message after an abort", regenerated === "latest");

  const streamMsg = { role: "assistant", content: "", streaming: true, toolCalls: [{ name: "read_file", status: "running", started: Date.now() - 10 }] };
  chat.messages.push(streamMsg);
  app.interruptStreamingMessages();
  check("App: quit sanitizes streaming messages before saving", !streamMsg.streaming && streamMsg.interrupted === true && streamMsg.toolCalls[0].status === "error");
  chat.messages.length = 2;

  // secret chat is never saved
  app.newChat(true);
  const secretChat = app.currentChat(false);
  check("App: temporary chat is flagged secret", secretChat.secret === true);
  check("App: temporary new chat also shows the welcome banner", !!app.welcomeView && app.welcomeView.render(60).join("\n").includes("| __| _ ___ ___"));
  app.switchChat(first.id);

  // effort resets when switching to a model without that level
  app.gateway = "kilo";
  app.model = "k/free";
  app.effort = "high";
  app.selectModel("kilo", "k/paid");
  // k/paid row has no reasoningOptions => effort is not cleared (unknown), still valid
  check("App: selectModel keeps valid effort or clears unsupported", app.model === "k/paid");

  app.saveChats();
  const onDisk = store.loadChats();
  check("App: saved chats never include temporary chats", onDisk.chats.every((c) => !c.secret));

  // clear all saved chats: saved chats go, secret chats stay
  const secretKeep = app.chats.find((c) => c.secret);
  app.clearAllChats();
  check("App: clearAllChats removes every saved chat", app.chats.every((c) => c.secret));
  check("App: clearAllChats keeps the secret chat", !!secretKeep && app.chats.includes(secretKeep));
  check("App: clearAllChats leaves an active chat", !!app.currentChat(false));
}

// ── 9b. themes ────────────────────────────────────────────────────────────

{
  check(
    "themes: 35 palettes including the ported web themes",
    THEME_NAMES.length === 41 && ["gruvbox-light", "catppuccin-latte", "ayu-dark", "material-dark", "one-dark", "palenight", "solar-dark", "ayu-light", "kanagawa", "everforest", "catppuccin-frappe", "ayu-mirage", "rose-pine-moon", "github-light"].every((n) => THEME_NAMES.includes(n))
  );
  const segs = [{ text: "A", tone: "accent" }, { text: "B", tone: "surface" }];
  setIcons(false);
  setPowerline(true);
  const bar = T.powerlineBar(segs);
  check("powerline glyphs stay on when Nerd Font icons are off", powerlineOn() === true && T.icon("robot") === "" && bar.includes("\ue0b0") && bar.includes("A") && bar.includes("B"));
  setIcons(true);
  setPowerline(false);
  const flat = T.powerlineBar(segs);
  check("powerline toggle is independent of Nerd Font icons", T.icon("robot") === ICONS.robot && ICONS.robot.codePointAt(0) === 0xee0d && !flat.includes("\ue0b0") && flat.includes("·"));
  setPowerline(true);
  setPowerlineStyle("round");
  const roundBar = T.powerlineBar(segs);
  check("powerline round style uses rounded separators + right cap", !roundBar.includes("\ue0b6") && roundBar.includes("\ue0b4"));
  setPowerlineStyle("slant");
  const slantBar = T.powerlineBar(segs);
  check("powerline slant style uses slanted separators + right cap", !slantBar.includes("\ue0ba") && slantBar.includes("\ue0b8"));
  setPowerlineStyle("flat");
  const flatStyle = T.powerlineBar(segs);
  check("powerline flat style drops separator glyphs", !flatStyle.includes("\ue0b0") && !flatStyle.includes("\ue0b4") && !flatStyle.includes("\ue0b8") && flatStyle.includes("A") && flatStyle.includes("B"));
  setPowerlineStyle("angled");
  const angledBar = T.powerlineBar(segs);
  check("powerline angled right cap closes the bar", !angledBar.includes("\ue0b2") && angledBar.includes("\ue0b0") && powerlineStyle() === "angled");
  setPowerlineStyle("slant");
  setPowerlineCap("round");
  const mixed = T.powerlineBar([{ text: "A", tone: "accent" }]);
  check("powerline cap can differ from separator style", mixed.includes("\ue0b4") && !mixed.includes("\ue0b8") && powerlineCap() === "round");
  setPowerlineCap("match");
  const matched = T.powerlineBar([{ text: "A", tone: "accent" }]);
  check("powerline match cap follows separator style", matched.includes("\ue0b8") && !matched.includes("\ue0b4"));
  setPowerlineCap("flat");
  const noCap = T.powerlineBar([{ text: "A", tone: "accent" }]);
  check("powerline flat cap drops right cap", !noCap.includes("\ue0b8") && !noCap.includes("\ue0b4") && noCap.includes("A"));
  setPowerlineCap("match");
  setPowerlineStyle("angled");
}

// ── 10. syntax highlighter ────────────────────────────────────────────────

{
  const colors = {
    com: (s) => `<c>${s}</c>`,
    kw: (s) => `<k>${s}</k>`,
    str: (s) => `<s>${s}</s>`,
    num: (s) => `<n>${s}</n>`,
    fn: (s) => `<f>${s}</f>`,
  };
  const out = highlightLines('const x = 42; // hi\nfoo("bar")', "js", colors);
  check("highlight: keyword + number + line comment", out[0].includes("<k>const</k>") && out[0].includes("<n>42</n>") && out[0].includes("<c>// hi</c>"));
  check("highlight: function call + string", out[1].includes("<f>foo</f>") && out[1].includes('<s>"bar"</s>'));
  check("highlight: preserves line count", highlightLines("a\nb\nc", "js", colors).length === 3);
  check("highlight: unknown language does not throw", Array.isArray(highlightLines("x = 1 # c", "cobol", colors)));
  check("highlight: unterminated string is contained", highlightLines('s = "oops\nnext = 1', "js", colors).length === 2);
  check("highlight: block comment spans lines", highlightLines("/* a\nb */ code", "js", colors).length === 2);
  check("highlight: python # comment + def", highlightLines("def f():  # c\n    return 1", "python", colors)[0].includes("<k>def</k>"));
}

// ── 11. chat sidebar ──────────────────────────────────────────────────────

{
  const fired = [];
  const sb = new ChatSidebar({
    matchFn: (c, q) => (c.title || "").toLowerCase().includes(q),
    hasDraft: (id) => id === "a",
    onOpen: (id) => fired.push("open:" + id),
    onNew: () => fired.push("new"),
    onSettings: () => fired.push("settings"),
    onClose: () => fired.push("close"),
  });
  sb.setItems([
    { id: "a", title: "Alpha", updated: 2, pinned: false },
    { id: "b", title: "Beta", updated: 3, pinned: true },
    { id: "c", title: "Gamma", updated: 1, pinned: false },
  ]);
  sb.setHeight(20);
  check("sidebar rows: new + chats + settings", sb.rows().length === 5);
  check("sidebar sorts pinned first, then recent", sb.visible().map((c) => c.id).join(",") === "b,a,c");
  sb.handleInput("\u001b[B"); // down -> first chat (Beta, pinned)
  sb.handleInput("\r");
  check("sidebar Enter opens the selected chat", fired.join(",") === "open:b");
  sb.setQuery("gam");
  check("sidebar filters by query", sb.visible().map((c) => c.id).join(",") === "c");
  sb.setQuery("");
  const lines = sb.render(30);
  check("sidebar renders full height within width", lines.length === 20 && lines.every((l) => visibleWidth(l) <= 30));
  sb.handleInput("\u001b"); // escape
  check("sidebar Esc closes", fired.includes("close"));
  sb.setQuery("");
  sb.handleInput("\u001b[A"); // up from the first row wraps to the last
  check("sidebar navigation wraps upward", sb.index === sb.rows().length - 1);
}

// ── 12. generation / sampling parameters ──────────────────────────────────

{
  const base = { model: "m", messages: [] };
  const empty = chatApi.applyGeneration({ ...base }, null);
  check("generation: null leaves the body untouched", empty.temperature === undefined && empty.top_p === undefined && empty.stop === undefined);
  const none = chatApi.applyGeneration({ ...base }, store.normalizeGeneration({}));
  check("generation: all-default sends nothing extra", none.temperature === undefined && none.response_format === undefined && none.repeat_penalty === undefined);

  const full = chatApi.applyGeneration(
    { ...base },
    { temperature: 0.7, topP: 0.9, topK: 40, frequencyPenalty: 0.5, presencePenalty: -0.2, repeatPenalty: 1.1, seed: 42, stop: "###, END, ,a,b,c,d,e", responseFormat: "json" }
  );
  check("generation: scalars map to wire names", full.temperature === 0.7 && full.top_p === 0.9 && full.top_k === 40 && full.frequency_penalty === 0.5 && full.presence_penalty === -0.2 && full.seed === 42);
  check("generation: repeat penalty travels under both spellings", full.repeat_penalty === 1.1 && full.repetition_penalty === 1.1);
  check("generation: stop splits, trims, caps at 4", Array.isArray(full.stop) && full.stop.length === 4 && full.stop[0] === "###");
  check("generation: json response format", full.response_format && full.response_format.type === "json_object");

  const one = chatApi.applyGeneration({ ...base }, { repeatPenalty: 1 });
  check("generation: repeat penalty 1.0 (off) is omitted", one.repeat_penalty === undefined && one.repetition_penalty === undefined);
  const text = chatApi.applyGeneration({ ...base }, { responseFormat: "text" });
  check("generation: text response format sends nothing", text.response_format === undefined);
}

{
  const g = store.normalizeGeneration({ temperature: "hot", topP: 0.95, seed: 7.9, stop: 5, responseFormat: "yaml", junk: 1 });
  check("normalizeGeneration: drops non-numeric, keeps valid", g.temperature === null && g.topP === 0.95 && g.seed === 7.9 && g.stop === "" && g.responseFormat === "text");
  check("normalizeGeneration: unknown keys ignored", !("junk" in g));
  const d = store.normalizeGeneration(null);
  check("normalizeGeneration: null yields defaults", d.temperature === null && d.responseFormat === "text" && d.stop === "");
}

{
  // Integration: streamChat must actually put the generation params on the wire.
  let captured = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      body: null,
      json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      text: async () => "",
    };
  };
  try {
    const out = await chatApi.streamChat({
      gateway: core.GATEWAYS.kilo,
      model: "test-model",
      messages: [{ role: "user", content: "hi" }],
      generation: { temperature: 0.7, topP: 0.9, repeatPenalty: 1.1, stop: "END", responseFormat: "json" },
      onToken: () => {},
      useTools: false,
    });
    check(
      "streamChat sends generation params on the wire",
      captured && captured.temperature === 0.7 && captured.top_p === 0.9 &&
        captured.repeat_penalty === 1.1 && captured.repetition_penalty === 1.1 &&
        Array.isArray(captured.stop) && captured.response_format && captured.response_format.type === "json_object"
    );
    check("streamChat still returns the reply", out.text === "ok");
  } finally {
    globalThis.fetch = realFetch;
  }
}

{
  // Output cap policy: the model's native limit when known, the explicit
  // setting when given, omitted entirely (provider default) when neither.
  const realFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      body: null,
      json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      text: async () => "",
    };
  };
  try {
    const base = { gateway: core.GATEWAYS.kilo, model: "test-model", messages: [{ role: "user", content: "hi" }], onToken: () => {}, useTools: false };
    await chatApi.streamChat({ ...base, modelMeta: { maxOut: 131072 } });
    check("max_tokens uses the model's native limit when known", captured.max_tokens === 131072);
    await chatApi.streamChat({ ...base, modelMeta: { maxOut: 0 } });
    check("max_tokens omitted when the limit is unknown and auto", !("max_tokens" in captured));
    await chatApi.streamChat({ ...base, modelMeta: { maxOut: 0 }, maxTokens: 4096 });
    check("max_tokens sends the explicit setting when given", captured.max_tokens === 4096);
    await chatApi.streamChat({ ...base, modelMeta: null });
    check("max_tokens omitted with no model meta and auto", !("max_tokens" in captured));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 13. custom endpoint capability enrichment ─────────────────────────────

{
  const rows = [{ id: "llama3.2:latest" }, { id: "qwen2.5-coder:7b" }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [{ key: "llama3.2:latest", max_context_length: 8192, capabilities: { vision: true, trained_for_tool_use: true } }],
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  try {
    const out = await catalog.enrichCustomRows("http://localhost:1234/v1", "", rows);
    const a = out.find((m) => m.id === "llama3.2:latest");
    check("enrich: LM Studio context + vision + tools mapped", a.context_length === 8192 && a.capabilities.vision === true && a.capabilities.tools === true);
    check("enrich: unmatched model untouched", out.find((m) => m.id === "qwen2.5-coder:7b").context_length === undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
}
{
  const rows = [{ id: "mistral:7b" }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "mistral:7b", capabilities: ["vision", "tools"] }] }) };
    }
    return { ok: false, status: 404 };
  };
  try {
    const out = await catalog.enrichCustomRows("http://localhost:11434/v1", "", rows);
    check("enrich: Ollama capabilities array mapped", out[0].capabilities.vision === true && out[0].capabilities.tools === true);
  } finally {
    globalThis.fetch = realFetch;
  }
}
{
  const rows = [{ id: "x" }];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  try {
    const out = await catalog.enrichCustomRows("http://localhost:1/v1", "", rows);
    check("enrich: probe failures leave rows untouched", out[0].id === "x" && out[0].capabilities === undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
}
// ── 14. task-list checkbox transform ──────────────────────────────────────

{
  check("taskLists: unchecked + checked markers become ballot boxes",
    transformTaskLists("- [ ] todo\n- [x] done\n- [X] caps") === "- ☐ todo\n- ☑ done\n- ☑ caps");
  check("taskLists: code fences are untouched",
    transformTaskLists("- [ ] task\n```js\nconst a = [ ]; // not a task\n```") ===
      "- ☐ task\n```js\nconst a = [ ]; // not a task\n```");
  check("taskLists: indented + alt bullets handled, plain lists untouched",
    transformTaskLists("  * [ ] nested\n1. not a task\n- plain") === "  * ☐ nested\n1. not a task\n- plain");
  check("taskLists: non-string input is safe", transformTaskLists(null) === "" && transformTaskLists(42) === "42");
}
// ── timed themes (schedule logic + store sanitize + editor) ─────────────────

{
  const atHour = (h) => new Date(2000, 0, 1, h, 0, 0);
  const SCHED = [
    { hour: 5, theme: "solar" },
    { hour: 12, theme: "paper" },
    { hour: 18, theme: "gruvbox" },
    { hour: 21, theme: "midnight" },
  ];
  const valid = (t) => THEME_NAMES.includes(t);

  check("timed: clampHour wraps", timed.clampHour(-1) === 23 && timed.clampHour(24) === 0);
  check(
    "timed: normalizeBands sorts + filters invalid themes",
    timed.normalizeBands([{ hour: 21, theme: "midnight" }, { hour: 1, theme: "nope" }, { hour: 5, theme: "solar" }], valid).map((b) => b.theme).join() === "solar,midnight",
  );
  check("timed: normalizeBands caps at MAX_BANDS", timed.normalizeBands(Array.from({ length: 30 }, (_, i) => ({ hour: i % 24, theme: "paper" })), valid).length === timed.MAX_BANDS);
  check("timed: resolve wraps before first band", timed.resolveTheme(SCHED, atHour(3)) === "midnight");
  check("timed: resolve hits exact start hour", timed.resolveTheme(SCHED, atHour(12)) === "paper");
  check("timed: resolve picks latest passed band", timed.resolveTheme(SCHED, atHour(20)) === "gruvbox");
  check("timed: resolveTheme on empty is null", timed.resolveTheme([], atHour(2)) === null);
  check("timed: activeBandKey changes across boundary", timed.activeBandKey(SCHED, atHour(17)) !== timed.activeBandKey(SCHED, atHour(18)));
  check("timed: serialize/parse round-trips", timed.parse(timed.serialize({ enabled: true, bands: SCHED })).enabled === true);
  check("timed: parse degrades on garbage", timed.parse("nope").enabled === false && timed.parse(null).bands.length === 0);
  check("timed: presets well-formed", Object.values(timed.PRESETS).every((bs) => bs.length && bs.every((b) => b.hour >= 0 && b.hour <= 23 && valid(b.theme))));
  check("timed: DEFAULT_BANDS non-empty", timed.DEFAULT_BANDS.length >= 2);
  check("timed: hourLabel pads", timed.hourLabel(6) === "06:00");
  check("timed: hourLabel 12h", timed.hourLabel(0, true) === "12:00 AM" && timed.hourLabel(13, true) === "1:00 PM" && timed.hourLabel(21, true) === "9:00 PM");
  check("timed: normalizeClock defaults to 24h", timed.normalizeClock("12h") === "12h" && timed.normalizeClock("24h") === "24h" && timed.normalizeClock("x") === "24h");
  check("timed: serialize/parse preserves clock", timed.parse(timed.serialize({ enabled: true, bands: SCHED, clock: "12h" })).clock === "12h");

  // Store sanitize: invalid-theme bands are dropped; an all-invalid set falls
  // back to the default schedule.
  const cfg = store.loadConfig();
  cfg.settings.timedThemes = { enabled: true, bands: [{ hour: 5, theme: "definitely-not-a-theme" }, { hour: 10, theme: "paper" }] };
  store.saveConfig(cfg);
  let re = store.loadConfig();
  check(
    "timed: store filters invalid-theme bands",
    re.settings.timedThemes.enabled === true && re.settings.timedThemes.bands.length === 1 && re.settings.timedThemes.bands[0].theme === "paper",
  );
  cfg.settings.timedThemes = { enabled: false, bands: [{ hour: 5, theme: "bogus" }] };
  store.saveConfig(cfg);
  re = store.loadConfig();
  check("timed: store falls back to defaults when no band survives", re.settings.timedThemes.bands.length >= 2);
  cfg.settings.timedThemes = { enabled: true, bands: [{ hour: 6, theme: "paper" }], clock: "12h" };
  store.saveConfig(cfg);
  re = store.loadConfig();
  check("timed: store preserves clock", re.settings.timedThemes.clock === "12h");

  // Editor component: keys mutate the working schedule; Enter saves, Esc cancels.
  let saved = null;
  let cancelled = false;
  const ed = new TimedThemeEditor({
    bands: [{ hour: 5, theme: "solar" }, { hour: 21, theme: "midnight" }],
    enabled: false,
    themeNames: THEME_NAMES,
    onPreview: () => {},
    onSave: (s) => { saved = s; },
    onCancel: () => { cancelled = true; },
  });
  ed.handleInput("t"); // auto ON
  ed.handleInput("a"); // add a band
  ed.handleInput("\r"); // Enter -> save
  check("timed: editor toggles auto + adds band + saves", !!saved && saved.enabled === true && saved.bands.length === 3);
  check("timed: editor renders within width", ed.render(60).every((l) => visibleWidth(l) <= 60));
  const ed2 = new TimedThemeEditor({
    bands: [{ hour: 5, theme: "solar" }],
    enabled: true,
    themeNames: THEME_NAMES,
    onPreview: () => {},
    onSave: () => {},
    onCancel: () => { cancelled = true; },
  });
  ed2.handleInput("\x1b"); // Esc -> cancel
  check("timed: editor Esc cancels", cancelled === true);
  let savedClock = null;
  const ed3 = new TimedThemeEditor({
    bands: [{ hour: 6, theme: "paper" }],
    enabled: true,
    clock: "24h",
    themeNames: THEME_NAMES,
    onPreview: () => {},
    onSave: (s) => { savedClock = s; },
    onCancel: () => {},
  });
  ed3.handleInput("f"); // toggle 12h/24h
  ed3.handleInput("\r"); // save
  check("timed: editor f toggles clock format", !!savedClock && savedClock.clock === "12h");
}
// Overhaul: copy helpers, in-session find peek, help text
{
  const msgs = [
    { role: "user", content: "fix the bug", ts: 1 },
    { role: "assistant", content: "done", ts: 2 },
    { role: "user", content: "thanks", ts: 3 },
  ];
  check("copy: default selects latest assistant", selectMessageForCopy(msgs, "")?.content === "done");
  check("copy: user selects latest user turn", selectMessageForCopy(msgs, "user")?.content === "thanks");
  check("copy: numeric counts from end", selectMessageForCopy(msgs, "1")?.content === "thanks" && selectMessageForCopy(msgs, "2")?.content === "done");
  check("copy: empty session returns null", selectMessageForCopy([], "") === null);
  check("copy: clipboard refuses empty text", copyTextToClipboard("") === false);
  let closed = false;
  const peek = new MessagePeek({ role: "assistant", content: "Peek **body**", ts: Date.now() }, () => { closed = true; });
  const lines = peek.render(64);
  check("peek: renders content within width", lines.join("\n").includes("Peek") && lines.every((l) => visibleWidth(l) <= 64));
  peek.handleInput("\x1b");
  check("peek: Esc closes", closed === true);
  const helpText = new HelpDialog(() => {}).render(96).join("\n");
  check("help: lists Ctrl+F find and /copy", helpText.includes("Ctrl+F") && helpText.includes("/copy"));
}
// ── Prompt library (saved reusable prompts in config) ─────────────────────
{
  const norm = store.normalizePrompts([
    { title: "  A  ", text: "  one  " },
    { title: "A dup", text: "one" },
    { title: "", text: "x" },
    null,
    { title: "B", text: "two" },
  ]);
  check("prompts: normalize trims, dedupes by body and drops bad rows", norm.length === 2 && norm[0].title === "A" && norm[0].text === "one");
  check("prompts: malformed blobs read as empty", store.normalizePrompts({ nope: 1 }).length === 0 && store.normalizePrompts("x").length === 0);

  const app = new App({ terminal: fakeTerminal() });
  app.editor.setText("Review this diff for bugs");
  await app.runCommand("/prompt save Diff review");
  check("prompts: /prompt save stores the composer text",
    app.savedPrompts().length === 1 && app.savedPrompts()[0].title === "Diff review" && app.savedPrompts()[0].text === "Review this diff for bugs");
  check("prompts: save persists in config", store.loadConfig().prompts.length === 1 && store.loadConfig().prompts[0].title === "Diff review");
  await app.runCommand("/prompt save Duplicate");
  check("prompts: duplicate body rejected", app.savedPrompts().length === 1);
  app.editor.setText("");
  await app.runCommand("/prompt diff");
  check("prompts: /prompt <name> loads into the composer", app.editor.getText() === "Review this diff for bugs");
  await app.runCommand("/prompt rm Diff review");
  check("prompts: /prompt rm removes + persists", app.savedPrompts().length === 0 && store.loadConfig().prompts.length === 0);
  app.editor.setText("a longer prompt body for the derived title");
  await app.runCommand("/prompt save");
  check("prompts: /prompt save without a name derives the title from the body",
    app.savedPrompts().length === 1 && app.savedPrompts()[0].title.startsWith("a longer prompt body"));
  app.deletePrompt(app.savedPrompts()[0].title);
  check("prompts: slash command advertised in the command list", fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8").includes('{ name: "prompts",'));
}
// ── REPL mode ─────────────────────────────────────────────────────────────
{
  check("repl: parser splits commands, prompts and blanks",
    parseReplInput("  /model kilo/x  ").type === "command" &&
    parseReplInput("/model kilo/x").name === "model" &&
    parseReplInput("/model kilo/x").args === "kilo/x" &&
    parseReplInput("hello there").type === "prompt" &&
    parseReplInput("   ").type === "empty");
  check("repl: tool pattern matching mirrors the app",
    replMatchesToolPattern("read_file", ["read_*"]) && replMatchesToolPattern("run_command", ["*_command"]) && !replMatchesToolPattern("edit_file", ["read_*"]));
  check("repl: --repl is documented in the CLI help", fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8").includes("--repl"));

  const replTmp = fs.mkdtempSync(path.join(os.tmpdir(), "freecode-repl-"));
  const prevCfg = process.env.FREECODE_TUI_CONFIG;
  const prevData = process.env.FREECODE_TUI_DATA;
  process.env.FREECODE_TUI_CONFIG = path.join(replTmp, "config");
  process.env.FREECODE_TUI_DATA = path.join(replTmp, "data");
  try {
    const fakeModels = [
      { gate: "kilo", id: "k/free", free: true, caps: ["tools"], ctx: 1000, label: "k/free", reasoningOptions: ["low", "high"] },
      { gate: "kilo", id: "k/other", free: true, caps: [], ctx: 2000, label: "k/other" },
    ];
    let out = "";
    let lastReq = null;
    const fakeStream = async (req) => {
      lastReq = req;
      req.onToken("Hi ");
      req.onToken("coder");
      return { text: "Hi coder", model: "k/free" };
    };
    const session = new ReplSession({
      models: fakeModels,
      streamChat: fakeStream,
      write: (s) => { out += String(s); },
    });
    await session.init();
    check("repl: init selects a usable model and starts a saved session",
      session.model === "k/free" && !!session.chat && store.loadChats().chats.some((c) => c.id === session.chat.id));
    await session.handleLine("fix the bug");
    check("repl: streams the reply through the shared coding pipeline",
      out.includes("FreeCode") && out.includes("Hi coder") && out.includes("kilo/k/free") &&
      lastReq.model === "k/free" &&
      lastReq.messages[0].role === "system" && lastReq.messages[0].content.includes(workspace.workspaceRoot()) &&
      lastReq.messages.at(-1).content === "fix the bug" && Array.isArray(lastReq.tools) &&
      lastReq.tools.some((t) => t.function.name === "edit_file"));
    const saved = store.loadChats().chats.find((c) => c.id === session.chat.id);
    check("repl: persists user + assistant turns with an auto title",
      saved?.title === "fix the bug" && saved.messages.length === 2 && saved.messages[1].content === "Hi coder");

    out = "";
    await session.handleLine("/models");
    check("repl: /models lists visible models", out.includes("kilo/k/free") && out.includes("kilo/k/other"));
    await session.handleLine("/model 2");
    check("repl: /model <n> switches the active model", session.model === "k/other" && session.cfg.settings.model === "k/other");
    await session.handleLine("/effort low");
    check("repl: /effort validates and saves effort", session.effort === "low" && session.cfg.settings.effort === "low");
    out = "";
    await session.handleLine("/key google test-key");
    check("repl: /key saves without echoing the key", store.loadConfig().keys.google === "test-key" && !out.includes("test-key"));
    await session.handleLine("/key google -");
    check("repl: /key - clears the saved key", !store.loadConfig().keys.google);
    await session.handleLine("/plan on");
    out = "";
    await session.handleLine("/tools");
    check("repl: /plan hides mutating tools from /tools", session.cfg.settings.plan === true && !out.includes("edit_file") && out.includes("read_file"));
    await session.handleLine("/plan off");
    await session.handleLine("/new");
    const activeNew = session.chat.id;
    await session.handleLine("/chats");
    await session.handleLine("/switch 2");
    check("repl: /new + /chats + /switch move between saved sessions", activeNew !== session.chat.id && session.chat.messages.length === 2);

    out = "";
    await session.handleLine("/pwd");
    check("repl: /pwd reports the workspace root", out.includes(workspace.workspaceRoot()));

    // Approval gate: mutations ask, safe reads auto-run, plan/yolo override.
    let asked = [];
    const gate = new ReplSession({
      models: fakeModels,
      streamChat: fakeStream,
      write: () => {},
      confirm: async (q) => { asked.push(q); return true; },
    });
    await gate.init();
    check("repl: ask-before-mutation shows the write path", (await gate.approveTool({ kind: "write", path: "src/a.js" })) === true && asked.at(-1).includes("src/a.js"));
    const beforeSafe = asked.length;
    check("repl: safe commands auto-run without asking", (await gate.approveTool({ kind: "command", command: "ls", cwd: workRoot })) === true && asked.length === beforeSafe);
    check("repl: unsafe commands ask", (await gate.approveTool({ kind: "command", command: "rm -rf build", cwd: workRoot })) === true && asked.length === beforeSafe + 1);
    gate.cfg.settings.plan = true;
    check("repl: plan mode refuses edits and commands", (await gate.approveTool({ kind: "write", path: "a" })) === false && (await gate.approveTool({ kind: "command", command: "rm x", cwd: workRoot })) === false);
    gate.cfg.settings.yolo = true;
    check("repl: yolo auto-approves everything", (await gate.approveTool({ kind: "write", path: "a" })) === true);

    // The line-based approval path (no injected confirm): answer arrives on stdin.
    let promptOut = "";
    const askSess = new ReplSession({ models: fakeModels, streamChat: fakeStream, write: (s) => { promptOut += String(s); } });
    await askSess.init();
    askSess._askOpen = true;
    const pending = askSess.approveTool({ kind: "command", command: "npm test", cwd: workRoot });
    check("repl: line approval prints a prompt", promptOut.includes("npm test") && promptOut.includes("[y/N]"));
    check("repl: next line resolves approval", askSess.provideAnswer("y") === true && (await pending) === true);

    // Failed reply leaves an actionable failed turn and the next prompt recovers.
    let failOut = "";
    let calls = 0;
    const failingStream = async (req) => {
      calls += 1;
      if (calls === 1) throw new chatApi.ChatError("rate limited", { kind: "rate", status: 429 });
      req.onToken("recovered");
      return { text: "recovered" };
    };
    const s2 = new ReplSession({ models: fakeModels, streamChat: failingStream, write: (s) => { failOut += String(s); } });
    await s2.init();
    await s2.handleLine("first try");
    check("repl: a failed stream reports an error card and persists a failed turn",
      failOut.includes("Error: rate limited") && failOut.includes("╭") && failOut.includes("╰") && s2.chat.messages.at(-1).failed === true);
    await s2.handleLine("second try");
    check("repl: the next prompt recovers after a failed turn", s2.chat.messages.at(-1).content === "recovered" && !s2.chat.messages.at(-1).failed);
    failOut = "";
    await s2.handleLine("/prompt save my saved");
    check("repl: /prompt save stores the last sent prompt", store.loadConfig().prompts.length === 1 && store.loadConfig().prompts[0].title === "my saved" && store.loadConfig().prompts[0].text === "second try");
    failOut = "";
    await s2.handleLine("/prompts");
    check("repl: /prompts lists saved prompts", failOut.includes("Saved prompts") && failOut.includes("my saved"));
    failOut = "";
    await s2.handleLine("/prompt 1");
    check("repl: /prompt <n> sends the saved prompt", s2.chat.messages.at(-2).content === "second try" && s2.chat.messages.at(-1).content === "recovered");
    await s2.handleLine("/prompt rm my saved");
    check("repl: /prompt rm deletes the saved prompt", store.loadConfig().prompts.length === 0);

    // Theme visuals: color mode gets ANSI styling, piped mode stays clean.
    let visOut = "";
    const vis = new ReplSession({ models: fakeModels, streamChat: fakeStream, color: true, tty: false, write: (s) => { visOut += String(s); } });
    await vis.init();
    vis.printBanner();
    check("repl: banner shows themed figlet art, model, workspace and hints",
      visOut.includes("\x1b[") && visOut.includes("FreeCode TUI REPL") && visOut.includes(`kilo/${vis.model}`) &&
      visOut.includes(workspace.workspaceRoot()) && visOut.includes("| __|") && visOut.includes("/help commands"));
    check("repl: prompt is themed in color mode and plain in piped mode",
      vis.promptText().includes("\x1b[") && !new ReplSession({ models: fakeModels, write: () => {}, color: false }).promptText().includes("\x1b["));
    visOut = "";
    await vis.handleLine("/help");
    check("repl: /help renders themed command table", visOut.includes("\x1b[") && visOut.includes("Commands:") && visOut.includes("/pwd"));

    // runRepl wiring over plain streams.
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let piped = "";
    stdout.on("data", (d) => { piped += d.toString(); });
    const running = runRepl({ models: fakeModels, stdin, stdout, stderr: stdout });
    stdin.write("/pwd\n/exit\n");
    stdin.end();
    await running;
    check("repl: runRepl reads plain streams, strips ANSI and exits cleanly",
      piped.includes("FreeCode TUI REPL") && piped.includes("Bye.") && piped.includes("Workspace:") && !piped.includes("\x1b["));
  } finally {
    process.env.FREECODE_TUI_CONFIG = prevCfg;
    process.env.FREECODE_TUI_DATA = prevData;
    workspace.setWorkspaceRoot(workRoot);
    fs.rmSync(replTmp, { recursive: true, force: true });
  }
}
{
  const src = fs.readFileSync(new URL("../src/app.js", import.meta.url), "utf8");
  check("multi-session streams: per-chat stream map with active-chat sync",
    src.includes("this.streams = new Map()") && src.includes("this.streams.set(chat.id") &&
    src.includes("this.streams.delete(chat.id)") && src.includes("syncStreamState()") &&
    !src.includes("async send(text, presetFiles) {\n    if (this.streaming) return;"));
}
for (const [k, v] of Object.entries(envBackup)) process.env[k] = v;

cleanupTmpDirs();

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
