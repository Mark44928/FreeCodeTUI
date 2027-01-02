// Providers, model catalog, reasoning effort, tools. Pure enough to test in node.
// Provider catalogs are fetched at runtime. models.dev metadata is cached
// locally and used to fill gaps and, for Agnes, to derive free listings
// from provider-scoped zero-cost text rows. Google listings use
// family patterns because their catalogs and models.dev carry list prices,
// not free-tier prices.

import * as githubMcp from "./github-mcp.js";
import * as wolframMcp from "./wolfram-mcp.js";
import * as customMcp from "./custom-mcp.js";
import { RUN_COMMAND_TOOL, runCommandTool } from "./run-command.js";
import {
  CODE_TOOLS,
  READ_FILE_TOOL,
  LIST_FILES_TOOL,
  SEARCH_CODE_TOOL,
  EDIT_FILE_TOOL,
  WRITE_FILE_TOOL,
  GIT_STATUS_TOOL,
  GIT_DIFF_TOOL,
  TODO_WRITE_TOOL,
  readFileTool,
  listFilesTool,
  searchCodeTool,
  editFileTool,
  writeFileTool,
  gitStatusTool,
  gitDiffTool,
  todoWriteTool,
} from "./code-tools.js";
export {
  RUN_COMMAND_TOOL,
  READ_FILE_TOOL,
  LIST_FILES_TOOL,
  SEARCH_CODE_TOOL,
  EDIT_FILE_TOOL,
  WRITE_FILE_TOOL,
  GIT_STATUS_TOOL,
  GIT_DIFF_TOOL,
  TODO_WRITE_TOOL,
};

export const GATEWAYS = {
  kilo: {
    id: "kilo",
    name: "Kilo",
    base: "https://ai-gateway.kilo.ai/api/v1",
    modelsPath: "/models",
    browserOk: true,
    note: "Free models, streamed reasoning",
    // The gateway flag decides: suffix twins and zero-priced base rows can
    // still be paid through other pricing legs.
    isFree: (m) => m.isFree === true,
    // Keep the proving suffix visible (z-ai/glm-5.3:free): stripping it
    // makes the free variant indistinguishable from the paid row.
    label: (m) => String(m.id || ""),
  },

  tokenharbor: {
    id: "tokenharbor",
    name: "Token Harbor",
    base: "https://tokenharbor.ai/v1",
    modelsPath: "/models",
    browserOk: false,
    keyed: true,
    keyUrl: "https://tokenharbor.ai/dashboard/api-keys",
    note: "Your Token Harbor key · free models end in :free",
    isFree: (m) => /:free$/i.test(String(m.id || "")) || m.free === true || m.is_free === true,
    label: (m) => String(m.id || ""),
  },

  freeai: {
    id: "freeai",
    name: "Free.ai",
    base: "https://api.free.ai/v1",
    modelsPath: "/models",
    browserOk: true,
    note: "Keyless · free daily tokens",
    isFree: (m) => {
      const p = m && m.pricing;
      return !!p && Number(p.prompt) === 0 && Number(p.completion) === 0;
    },
    label: (m) => String(m.id || ""),
  },

  vaaya: {
    id: "vaaya",
    name: "Vaaya",
    base: "https://vaaya.ai/api/llm/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true,
    keyUrl: "https://vaaya.ai/free-llm-api/key",
    reasoningParams: false,
    note: "Your Vaaya key · free daily tokens",
    isFree: (m) => {
      const id = String((m && m.id) || "");
      if (/(embed|rerank|whisper|kokoro|tts|speech|transcribe|audio|image|video)/i.test(id)) return false;
      const p = m && m.pricing;
      return !!p && Number(p.prompt) === 0 && Number(p.completion) === 0 && (p.request === undefined || Number(p.request) === 0);
    },
    label: (m) => String(m.id || ""),
  },

  dlnew: {
    id: "dlnew",
    name: "dl.new",
    base: "https://api.dl.new/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keyUrl: "https://dl.new/keys",
    reasoningParams: false,
    freeTierUrl: "https://api.dl.new/v1/plans",
    note: "Your dl.new key · free weekly plan tokens",
    isFree: (m) => !!m && m._freeTier === true,
    label: (m) => String(m.id || ""),
  },

  google: {
    id: "google",
    name: "Google AI Studio",
    base: "https://generativelanguage.googleapis.com/v1beta/openai",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keyUrl: "https://aistudio.google.com/apikey",
    reasoningParams: false, // OpenAI-compat layer 400s on include_reasoning
    note: "Your Gemini key · prompts may train",
    // No price flag in /models, and models.dev cost is list price (free
    // rows carry paid prices there). Exact chat shapes only: substring
    // "flash" leaked paid image/TTS/Live/Omni rows. Paid-only frontier
    // and Pro names never list; Hydrogen is the free 4-series exception,
    // and Helium (GA 2026-12-18) is free-of-charge on the AI Studio free
    // tier (input + output per Google's pricing page), so it lists too.
    isFree: (m) => {
      const id = String(m.id || "").replace(/^models\//, "").toLowerCase();
      if (/-(carbon|neon|argon)([-@:]|$)/.test(id) || /-pro([-@:]|$)/.test(id)) return false;
      if (id === "gemini-4-hydrogen") return true;
      if (/^gemini-helium([-@:]|$)/.test(id) && !/-(image|tts|live|audio|transcribe|embedding)/.test(id))
        return true;
      if (/(^|\/)gemma-/.test(id)) return true;
      if (id.includes("omni")) return false;
      // Text-chat Flash only, optional -lite/-preview/-latest in any order:
      // flash, flash-lite, flash-preview, flash-latest,
      // flash-lite-latest, flash-lite-preview.
      return /(^|\/)gemini-[\w.-]*flash(-lite)?(-preview|-latest)?$/i.test(id) && !/-(image|tts|live|audio|transcribe|embedding)/.test(id);
    },
    label: (m) => String(m.id || "").replace(/^models\//, ""),
  },
  openrouter: {
    id: "openrouter",
    name: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true, // public /models lists :free rows anonymously; chat still needs a key
    keyUrl: "https://openrouter.ai/keys",
    note: "Free models list keyless · your key sends",
    // Require zero pricing on both legs, no nonzero overrides, and text
    // output. A suffix alone is not proof; "-1" routers bill downstream.
    isFree: (m) => {
      const id = String(m.id || "");
      if (id.startsWith("google/lyria")) return false;
      const p = m.pricing || {};
      if (String(p.prompt) !== "0" || String(p.completion) !== "0") return false;
      const outs = (m.architecture && m.architecture.output_modalities) || [];
      if (outs.length && !outs.includes("text")) return false;
      if (Array.isArray(p.overrides)) {
        for (const o of p.overrides) {
          if (o.prompt !== undefined && String(o.prompt) !== "0") return false;
          if (o.completion !== undefined && String(o.completion) !== "0") return false;
        }
      }
      return true;
    },
    label: (m) => String(m.id || ""),
  },
  requesty: {
    id: "requesty",
    name: "Requesty",
    base: "https://router.requesty.ai/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true, // /models answers anonymously with zero-price tiers; chat still needs a key
    keyUrl: "https://app.requesty.ai/",
    note: "Free models list keyless · your key sends",
    // Requesty /models pricing tiers: in/out both 0 = free plan model.
    isFree: (m) => {
      const tiers = m.pricing;
      if (!Array.isArray(tiers) || !tiers.length) return false;
      return tiers.every((t) => Number(t.input_price) === 0 && Number(t.output_price) === 0);
    },
    label: (m) => String(m.id || ""),
  },
  hanzo: {
    id: "hanzo",
    name: "Hanzo",
    base: "https://api.hanzo.ai/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keyUrl: "https://console.hanzo.ai/",
    note: "Your Hanzo key · free plan",
    // Catalog itself flags free rows (free:true + zero pricing); only text
    // outputs are chat models (image/audio/video rows share the catalog).
    isFree: (m) => {
      if (m.free !== true) return false;
      const outs = m.outputs;
      if (Array.isArray(outs) && outs.length && !outs.includes("text")) return false;
      const p = m.pricing || {};
      return String(p.prompt) === "0" && String(p.completion) === "0";
    },
    label: (m) => String(m.id || ""),
  },
  agnes: {
    id: "agnes",
    name: "Agnes",
    base: "https://apihub.agnes-ai.com/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keyUrl: "https://platform.agnes-ai.com/",
    note: "Your Agnes key · free forever",
    // Derived from provider-scoped models.dev zero-cost text rows.
    isFree: (m) => freeIndexFilter(m),
    label: (m) => String(m.id || ""),
  },
  meganova: {
    id: "meganova",
    name: "MegaNova",
    base: "https://api.meganova.ai/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true, // /models lists anonymously; chat still needs a key
    keyUrl: "https://console.meganova.ai/",
    note: "Free models list keyless · your key sends",
    // Free rows carry the "free" tag AND zero prices across all legs.
    // Tier-gated rows (manta-pro, GLM-4.7-Flash: 0/day on Tier 1) stay out
    // unless /user/model_limits says this key's quota is nonzero.
    // Text output only — embedding/rerank rows are not chat models.
    isFree: (m) => {
      if (!(m.tags || []).includes("free")) return false;
      const outs = (m.architecture && m.architecture.output_modalities) || [];
      if (outs.length && !outs.includes("text")) return false;
      const p = m.pricing || {};
      if (!(Number(p.prompt) === 0 && Number(p.completion) === 0)) return false;
      if (m._rpdKnown === true) return m._rpd > 0;
      return !/manta-pro|GLM-4\.7-Flash/i.test(m.id || "");
    },
    label: (m) => String(m.id || ""),
  },
  cohere: {
    id: "cohere",
    name: "Cohere",
    base: "https://api.cohere.ai/compatibility/v1",
    modelsPath: "/models?page_size=1000",
    browserOk: true,
    keyed: true,
    keyUrl: "https://dashboard.cohere.com/api-keys",
    reasoningParams: false,
    note: "Your Cohere trial key · free monthly calls",
    isFree: (m) => {
      if (!m || !String(m.id || "").trim() || m.is_deprecated === true) return false;
      const feats = Array.isArray(m.features) ? m.features.map((x) => String(x).toLowerCase()) : [];
      const eps = Array.isArray(m.endpoints) ? m.endpoints : Array.isArray(m.default_endpoints) ? m.default_endpoints : [];
      const hasChat = feats.includes("chat") || eps.includes("chat");
      if ((feats.length || eps.length) && !hasChat) return false;
      return !/(embed|rerank|classify|transcribe|audio|speech|tts|image)/i.test(String(m.id));
    },
    label: (m) => String(m.id || ""),
  },

  aether: {
    id: "aether",
    name: "AetherComputee",
    base: "https://api.aethercomputee.com/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true,
    keyUrl: "https://aethercomputee.com/signup",
    reasoningParams: false,
    note: "Free models list keyless · your key sends",
    isFree: (m) => /^free\b/i.test(String((m && m.tier) || "")),
    label: (m) => String(m.id || ""),
  },

  synap: {
    id: "synap",
    name: "Synap",
    base: "https://synap402.com/v1",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keylessCatalog: true,
    keyUrl: "https://synap402.com/free",
    freeTierUrl: "https://synap402.com/api/account/free-tier",
    note: "Free coder model lists keyless · your key sends",
    isFree: (m) => m._freeTier === true,
    label: (m) => String(m.id || ""),
  },

  sandbase: {
    id: "sandbase",
    name: "SandBase",
    base: "https://api.sandbase.ai/v1",
    modelsPath: "/models",
    catalogKind: "sandbase",
    catalogUrl: "https://cdn.jsdelivr.net/gh/sandbaseai/sandbase@main/catalog/index.json",
    browserOk: true,
    keyed: true,
    keylessCatalog: true,
    keyUrl: "https://www.sandbase.ai/console",
    note: "Your SandBase key \u00b7 free catalog \u00b7 direct",
    isFree: (m) => m._sandbaseFree === true,
    label: (m) => String(m.id || ""),
  },
  cloudflare: {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    base: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1",
    needsAccount: true,
    modelsPath: "/models",
    catalogKind: "cloudflare",
    catalogUrl: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/models/search?per_page=100",
    browserOk: false,
    keyed: true,
    reasoningParams: false,
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    note: "Your account ID:token \u00b7 free neurons daily \u00b7 direct",
    isFree: (m) => m._cfFree === true,
    label: (m) => String(m.id || ""),
  },
  blockrun: {
    id: "blockrun",
    name: "BlockRun Free",
    base: "https://blockrun.ai/api/v1",
    modelsPath: "/models",
    browserOk: true,
    note: "Open-weight free models \u00b7 no key \u00b7 direct",
    isFree: (m) =>
      m.billing_mode === "free" &&
      m.available !== false &&
      Array.isArray(m.categories) &&
      m.categories.includes("chat") &&
      !m.categories.includes("judgment"),
    label: (m) => String(m.name || m.id || ""),
  },
  zai: {
    id: "zai",
    name: "Z.ai GLM",
    base: "https://api.z.ai/api/paas/v4",
    modelsPath: "/models",
    browserOk: true,
    keyed: true,
    keyUrl: "https://z.ai/manage-apikey/apikey-list",
    note: "Your Z.ai key · GLM Flash free",
    // Only the three $0 Flash ids list; paid GLM ids (1113 balance error)
    // never pass. Ordered 4.5 first: 4.7/4.6V shed 1305 more often.
    // Derived from provider-scoped models.dev zero-cost rows (exactly
    // the three $0 Flash ids); paid GLM never passes.
    isFree: (m) => freeIndexFilter(m),
    label: (m) => String(m.id || ""),
  },
  // ---- TUI-exclusive gateways: a terminal needs no CORS relays, so direct
  // endpoints the browser build could not reach (or chose not to via proxy)
  // work here with the user's own key.
  nvidia: {
    id: "nvidia",
    name: "NVIDIA NIM",
    base: "https://integrate.api.nvidia.com/v1",
    modelsPath: "/models",
    browserOk: false,
    keyed: true,
    keylessCatalog: true, // /v1/models lists anonymously; chat needs your nvapi key
    keyUrl: "https://build.nvidia.com/settings",
    note: "Your NVIDIA key \u00b7 direct NIM \u00b7 free credits",
    isFree: () => false, // NIM draws on your key's credit pool, not per-model prices
    label: (m) => String(m.id || ""),
  },
  sambanova: {
    id: "sambanova",
    name: "SambaNova",
    base: "https://api.sambanova.ai/v1",
    modelsPath: "/models",
    browserOk: false,
    keyed: true,
    keylessCatalog: true,
    keyUrl: "https://cloud.sambanova.ai/apis",
    note: "Your SambaNova key \u00b7 direct",
    isFree: (m) => {
      const p = m.pricing || {};
      return Number(p.prompt) === 0 && Number(p.completion) === 0;
    },
    label: (m) => String(m.id || ""),
  },
  custom: {
    id: "custom",
    name: "Custom",
    base: "", // filled from config: any OpenAI-compatible endpoint
    modelsPath: "/models",
    browserOk: false,
    keyed: false,
    optionalKey: true,
    keylessCatalog: true,
    note: "Any OpenAI-compatible endpoint (Ollama, LM Studio, any provider)",
    isFree: () => false,
    label: (m) => String(m.id || ""),
  },
};

export const GATEWAY_ORDER = ["kilo", "tokenharbor", "freeai", "vaaya", "dlnew", "nvidia", "google", "openrouter", "requesty", "hanzo", "agnes", "meganova", "cohere", "aether", "synap", "sandbase", "cloudflare", "sambanova", "blockrun", "zai", "custom"];

// For Google/Agnes, free listings come from provider-scoped models.dev
// index facts attached by app.js. Missing facts fail closed.
export function freeIndexFilter(m) {
  return !!(
    m &&
    m._costKnown === true &&
    m._costFree === true &&
    m._indexText === true &&
    m._indexActive !== false
  );
}

export function memoryKey(id) {
  return "fc-key-" + id;
}

export function freeTierModelIds(data) {
  const out = [];
  if (!data || typeof data !== "object") return out;
  if (typeof data.model === "string" && data.model.trim()) out.push(data.model.trim());
  if (Array.isArray(data.models)) {
    for (const m of data.models) {
      const id = typeof m === "string" ? m : m && (m.id || m.name);
      if (typeof id === "string" && id.trim()) out.push(id.trim());
    }
  }
  if (data.freePlan && typeof data.freePlan.model === "string") {
    const freeName = data.freePlan.model.trim();
    if (freeName) {
      if (freeName.includes("/")) out.push(freeName);
      const pools = [];
      if (Array.isArray(data.plans)) {
        for (const p of data.plans) if (p && Array.isArray(p.models)) pools.push(...p.models);
      }
      if (Array.isArray(data.models)) pools.push(...data.models);
      for (const m of pools) {
        if (!m) continue;
        const id = String(m.id || m.model || "").trim();
        const name = String(m.name || "").trim();
        if (id && (name === freeName || id === freeName)) out.push(id);
      }
    }
  }
  return [...new Set(out)];
}

export function proxyUrl(prefix, target) {
  if (typeof prefix === "function") return prefix(target);
  const p = String(prefix || "");
  if (p.includes("%URL%")) return p.replace("%URL%", encodeURIComponent(target));
  if (p.endsWith("?url=") || p.includes("?quest=")) return p + encodeURIComponent(target);
  return p + target;
}

// Cloudflare Workers AI keys are "<account_id>:<api_token>": the account id
// lives in the request path, the token in the Authorization header.
export function cfCreds(key) {
  const raw = String(key || "").trim();
  const i = raw.indexOf(":");
  if (i < 1) return { account: "", token: raw };
  return { account: raw.slice(0, i).trim(), token: raw.slice(i + 1).trim() };
}

export function gatewayBase(gw, key) {
  const b = String((gw && gw.base) || "");
  if (!b.includes("{account}")) return b;
  return b.replace("{account}", encodeURIComponent(cfCreds(key).account));
}

export function gatewayHeaders(gw, key) {
  // Custom (OpenAI-compatible) endpoints may need a key even though the
  // gateway itself is not "keyed" — send it when one is set so llama.cpp
  // servers with auth still work, and stay keyless when none is set.
  if (gw && gw.id === "custom") {
    const k = (typeof key === "string" ? key : "").trim();
    if (k) return { Authorization: "Bearer " + k };
    return {};
  }
  if (gw.keyed) {
    const k = (typeof key === "string" ? key : "").trim();
    if (!k) return {};
    if (gw.needsAccount) {
      const c = cfCreds(k);
      return c.account && c.token ? { Authorization: "Bearer " + c.token } : {};
    }
    if (gw.id === "google") return { Authorization: "Bearer " + k, "x-goog-api-key": k };
    return { Authorization: "Bearer " + k };
  }
  if (gw.auth) return gw.auth();
  return {};
}

export function needsKey(gw, key) {
  if (!gw || !gw.keyed || gw.optionalKey) return false;
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return true;
  if (gw.needsAccount) return !cfCreds(k).account;
  return false;
}

export function ctxLimit(m) {
  const l = m.limit || {};
  const cw = m.context_window;
  const v = m.virtual_context_window;
  return (
    (typeof cw === "number" ? cw : cw && cw.tokens) ||
    (typeof v === "number" ? v : v && v.tokens) ||
    m.context_length ||
    l.context ||
    m.max_context_tokens ||
    (m.top_provider && m.top_provider.context_length) ||
    0
  );
}

export function maxOutputTokens(m) {
  const l = m.limit || {};
  return l.output || m.max_output_tokens || m.maxCompletionTokens || 0;
}

// --- models.dev gap-fill index (pure) ---
// Full models.dev catalog is ~7 MB: far too heavy to refetch per load and
// too big for localStorage. We keep only the four facts catalogs often
// omit (context, vision, tools, reasoning), keyed by model id and by
// canonical_model_id, and fetch it at most once a day (app caches it).
// Gateway rows always win; this only tops up 0/false gaps.
export function buildModelIndex(catalog) {
  const idx = {};
  if (!catalog || typeof catalog !== "object") return idx;
  for (const [providerId, prov] of Object.entries(catalog)) {
    const models = (prov && prov.models) || {};
    for (const m of Object.values(models)) {
      if (!m || !m.id) continue;
      const outs = (m.modalities && m.modalities.output) || [];
      const entry = {
        ctx: (m.limit && m.limit.context) || 0,
        maxOut: (m.limit && m.limit.output) || 0,
        freeCost: !!(
          m.cost &&
          m.cost.input === 0 &&
          m.cost.output === 0 &&
          !m.cost.tiers &&
          !m.cost.context_over_200k
        ),
        textOut: Array.isArray(outs) && outs.length === 1 && outs[0] === "text",
        active: m.status !== "deprecated" && m.status !== "end-of-life",
        vision: !!(
          m.attachment ||
          ((m.modalities && m.modalities.input) || []).some((x) => String(x).startsWith("image"))
        ),
        tools: m.tool_call === true,
        reasoning: m.reasoning === true,
      };
      if (
        entry.ctx ||
        entry.vision ||
        entry.tools ||
        entry.reasoning ||
        entry.freeCost
      ) {
        // Provider-scoped key prevents same-id models from different
        // providers overwriting each other's facts.
        idx[providerId + "/" + String(m.id)] = entry;
        // Bare/canonical aliases stay for capability top-up only; free
        // filters require the provider-scoped hit in app.js.
        const bare = String(m.id);
        if (!idx[bare]) idx[bare] = entry;
        if (m.canonical_model_id && !idx["~" + m.canonical_model_id]) {
          idx["~" + m.canonical_model_id] = entry;
        }
      }
    }
  }
  return idx;
}

// All index entries for one provider that pass the derived free test
// (zero-cost + text + active). Lets catalogs that omit free rows (Z.ai)
// synthesize them from index facts instead of hardcoding ids.
export function providerFreeEntries(index, providerId) {
  if (!index || !providerId) return [];
  const prefix = providerId + "/";
  const out = [];
  for (const [key, entry] of Object.entries(index)) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    if (id.includes("/") || !entry) continue;
    if (entry.freeCost === true && entry.textOut === true && entry.active === true) {
      out.push({ id, ...entry });
    }
  }
  return out;
}

export function providerIndexLookup(index, providerId, id) {
  if (!index || !providerId || !id) return null;
  const raw = String(id).replace(/^models\//, "");
  return (
    index[providerId + "/" + raw] ||
    index[providerId + "/" + String(id)] ||
    index["~" + providerId + "/" + raw] ||
    null
  );
}

export function indexLookup(index, id) {
  if (!index || !id) return null;
  const raw = String(id);
  // Direct Google ids carry a "models/" prefix ("models/gemini-…") while
  // models.dev keys are bare ("gemini-…"); canonical lookups ("google/gemini-…")
  // already cover prefixed gateways, so also try the de-prefixed form.
  const bare = raw.replace(/^models\//, "");
  return (
    index[raw] ||
    index["~" + raw] ||
    (bare !== raw ? index[bare] || index["~" + bare] : null) ||
    null
  );
}

export function modelCapabilities(m) {
  const caps = [];
  const modsObj = m.modalities;
  const modsArr =
    (m.architecture && m.architecture.input_modalities) ||
    m.input_modalities ||
    (Array.isArray(modsObj) ? modsObj : (modsObj && modsObj.input) || []);
  const params = m.supported_parameters || [];
  const cap = m.capabilities || {};
  const feats = Array.isArray(m.features) ? m.features.map((x) => String(x).toLowerCase()) : [];
  const vision =
    modsArr.includes("image") ||
    m.vision === true ||
    cap.vision === true ||
    (Array.isArray(m.categories) && m.categories.includes("vision")) ||
    feats.includes("vision") ||
    // OVH-style VL name hint kept as a standalone regex (OVH gateway removed).
    /(^|[^a-z])vl([^a-z]|$)|vision|omni/i.test(String(m.id || ""));
  if (vision) caps.push("vision");
  if (
    params.includes("tools") ||
    m.tool_call === true ||
    cap.tools === true ||
    cap.function_call === true ||
    m.tools === true ||
    m.tools_calling === true ||
    feats.includes("tools") ||
    feats.includes("function_calling")
  )
    caps.push("tools");
  if (
    params.includes("reasoning") ||
    params.includes("reasoning_effort") ||
    cap.reasoning === true ||
    m.reasoning === true ||
    feats.includes("reasoning") ||
    isReasoningModel(m)
  )
    caps.push("reasoning");
  return caps;
}

export function isReasoningModel(m) {
  const opts = rawReasoningOptions(m);
  if (opts && opts.length) return true;
  const p = m.supported_parameters || [];
  return (
    p.includes("reasoning") ||
    p.includes("reasoning_effort") ||
    m.reasoning === true ||
    (m.capabilities && m.capabilities.reasoning === true)
  );
}

// Raw reasoning_options wherever the gateway puts them (Kilo: opencode.*).
export function rawReasoningOptions(m) {
  if (!m) return null;
  if (Array.isArray(m.reasoning_options) && m.reasoning_options.length) return m.reasoning_options;
  if (Array.isArray(m.reasoning_efforts) && m.reasoning_efforts.length) return m.reasoning_efforts;
  const oc = m.opencode;
  if (oc && Array.isArray(oc.reasoning_options) && oc.reasoning_options.length) return oc.reasoning_options;
  return null;
}

export const FALLBACK_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

// Google-hosted Gemma 4 accepts only thinkingLevel minimal/high.
export function isGoogleGemma4(modelOrMeta, gateway) {
  const id = String((modelOrMeta && (modelOrMeta.id || modelOrMeta.model)) || "");
  return gateway?.id === "google" && /(^|\/)gemma-4(?:\.|-|$)/i.test(id);
}

// models.dev reasoning_options -> UI effort list. Falls back to none.
// Google Gemma 4 gets no knob because its only valid levels are
// minimal/high and the provider default already works.
export function effortOptions(model, gateway) {
  if (isGoogleGemma4(model, gateway)) return [];
  const opts = rawReasoningOptions(model);
  if (!opts || !opts.length) return [];
  const out = [];
  for (const o of opts) {
    if (typeof o === "string") out.push(o);
    else if (o && o.type === "effort" && Array.isArray(o.values)) out.push(...o.values);
    else if (o && o.type === "toggle") out.push("on", "off");
    else if (o && Array.isArray(o.values)) out.push(...o.values);
  }
  return [...new Set(out.filter((v) => typeof v === "string" && v && v !== "null"))];
}

export function isGeminiModelId(id) {
  return /(^|\/)gemini(-|$|[@:\s])/i.test(String(id || ""));
}

// Only send reasoning params the model actually accepts. Some gateways
// 400 with "does not support reasoning" when include_reasoning is set blindly.
export function reasoningParams(meta, gateway) {
  if (gateway && gateway.reasoningParams === false) return {};
  // Direct Google: include_reasoning is not an OpenAI-compat field there;
  // Gemini reasons per reasoning_effort/none instead (Exa-verified).
  if (gateway && gateway.id === "google") return {};
  if (!meta) return {};
  const p = meta.supportedParams || (meta.capabilities ? [] : []);
  const capable =
    (Array.isArray(p) && (p.includes("reasoning") || p.includes("reasoning_effort"))) ||
    (meta.caps || []).includes("reasoning");
  return capable ? { include_reasoning: true } : {};
}

// Map a chosen effort onto an OpenAI-compatible body.
export function applyEffort(body, effort, gateway) {
  if (!effort) return body;
  // Defensive clamp: Google Gemma 4 accepts only minimal/high and no
  // budgets. Legacy persisted efforts must never reach those models:
  // none/off/minimal/low -> minimal, everything else -> high.
  if (isGoogleGemma4(body, gateway)) {
    body.reasoning_effort = ["none", "off", "minimal", "low"].includes(effort) ? "minimal" : "high";
    return body;
  }
  // Flash-Lite defaults are minimal; xhigh is unsupported there (400s).
  // Clamp any persisted xhigh/max to high, never send beyond model support.
  if (isGeminiModelId(body.model) && /lite/i.test(body.model || "") && ["xhigh", "max"].includes(effort)) {
    body.reasoning_effort = "high";
    return body;
  }
  if (effort === "off") return body;
  if (effort === "on") {
    body.reasoning_effort = "medium";
    return body;
  }
  body.reasoning_effort = effort;
  return body;
}

// --- Weather tool (Open-Meteo, keyless) ---
export const WEATHER_TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description:
      "Get current weather and a 7-day daily forecast (condition, high/low, rain chance, UV index) for a city. Use when the user asks about weather, forecasts, or UV anywhere.",
    parameters: {
      type: "object",
      properties: { city: { type: "string", description: "City name, e.g. New York, Tokyo, or Berlin" } },
      required: ["city"],
    },
  },
};

export const WEB_SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live web for current facts (events, prices, releases, definitions, anything that may have changed since training). Returns dated source snippets with URLs. Use whenever the answer might be outdated, niche, or needs a citation; skip it for timeless reasoning or creative writing.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "One precise search query (rewrite the user's question into keywords)." },
        max_results: { type: "number", description: "How many results (default 5, max 8; a few extras may be included)." },
      },
      required: ["query"],
    },
  },
};

const WCODE = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog",
  48: "depositing rime fog", 51: "light drizzle", 53: "drizzle", 55: "dense drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow", 73: "snow",
  75: "heavy snow", 80: "rain showers", 81: "rain showers", 82: "violent showers",
  95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with heavy hail",
};

export async function weatherTool(city) {
  const geo = await fetch(
    "https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=" +
      encodeURIComponent(city)
  );
  if (!geo.ok) throw new Error("geocoding failed (" + geo.status + ")");
  const g = await geo.json();
  const place = g.results && g.results[0];
  if (!place) return { error: `No place found for "${city}".` };
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max" +
    "&forecast_days=7&timezone=auto";
  const res = await fetch(url);
  if (!res.ok) throw new Error("weather fetch failed (" + res.status + ")");
  const w = await res.json();
  const c = w.current || {};
  // Daily forecast rides the same call; parse null-safe so a partial or
  // missing daily block never throws (current-only results stay valid).
  const d = w.daily || {};
  const dates = Array.isArray(d.time) ? d.time : [];
  const daily = [];
  for (let i = 0; i < dates.length; i++) {
    const num = (arr) => (Array.isArray(arr) && typeof arr[i] === "number" ? arr[i] : null);
    const code = Array.isArray(d.weather_code) ? d.weather_code[i] : null;
    daily.push({
      date: dates[i],
      condition: (typeof code === "number" && WCODE[code]) || null,
      high_c: num(d.temperature_2m_max),
      low_c: num(d.temperature_2m_min),
      rain_chance_pct: num(d.precipitation_probability_max),
      uv_max: num(d.uv_index_max),
    });
  }
  const out = {
    place: [place.name, place.admin1, place.country].filter(Boolean).join(", "),
    temperature_c: c.temperature_2m,
    feels_like_c: c.apparent_temperature,
    humidity_pct: c.relative_humidity_2m,
    wind_kmh: c.wind_speed_10m,
    condition: WCODE[c.weather_code] || "unknown",
  };
  if (daily.length) out.daily = daily;
  return out;
}



// --- Extra tools ---
// Air quality rides the same Open-Meteo geocoder as weather. Currency uses
// Frankfurter (ECB reference rates). Time uses WorldClock.com. fetch_url
// reads one page directly; it only works on CORS-clean sites and returns
// an error result, never a throw, otherwise.
export const FETCH_TOOL = {
  type: "function",
  function: {
    name: "fetch_url",
    description:
      "Fetch one web page the user gave you (or a search result) and return its full readable text, so you can quote, summarize, or answer from the actual page. Use after web_search when the snippets are not enough. Fails with an error on pages that block browsers; then fall back to web_search.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "Full http(s) URL of the page to read." } },
      required: ["url"],
    },
  },
};

export const AIR_TOOL = {
  type: "function",
  function: {
    name: "get_air_quality",
    description:
      "Get current air quality for a city: US AQI, PM2.5, PM10, ozone, plus UV index. Use when the user asks about air quality, pollution, smog, pollen, or whether it is safe to be outside.",
    parameters: {
      type: "object",
      properties: { city: { type: "string", description: "City name, e.g. New York, Tokyo, or Berlin" } },
      required: ["city"],
    },
  },
};

export const CURRENCY_TOOL = {
  type: "function",
  function: {
    name: "convert_currency",
    description:
      "Convert money between currencies at the latest ECB reference rate (219 currencies, Frankfurter). Use for any 'how much is X in Y' money question; never estimate exchange rates yourself. Rates are reference mid-market values, not live bank rates.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Source currency code, e.g. USD, EUR, JPY (ISO 4217)." },
        to: { type: "string", description: "Target currency code, e.g. GBP, PHP, INR (ISO 4217)." },
        amount: { type: "number", description: "Amount to convert (default 1)." },
      },
      required: ["from", "to"],
    },
  },
};

export const TIME_TOOL = {
  type: "function",
  function: {
    name: "get_time",
    description:
      "Get the current local time in a place: local datetime, UTC offset, DST status, and the next clock change. Use when the user asks what time it is somewhere else, or before scheduling across zones.",
    parameters: {
      type: "object",
      properties: {
        zone: { type: "string", description: "IANA time zone like America/New_York, Europe/London, Asia/Tokyo. Omit for the user's own zone." },
        city: { type: "string", description: "City name like Tokyo or Berlin, when no IANA zone is known." },
      },
    },
  },
};

const AQI_BAND = (n) =>
  n == null ? "unknown" : n <= 50 ? "good" : n <= 100 ? "moderate" : n <= 150 ? "unhealthy for sensitive groups" : n <= 200 ? "unhealthy" : "very unhealthy";

async function geocode(city) {
  const geo = await fetch(
    "https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=" +
      encodeURIComponent(city)
  );
  if (!geo.ok) throw new Error("geocoding failed (" + geo.status + ")");
  const g = await geo.json();
  return (g.results || [])[0] || null;
}

export async function airQualityTool(city) {
  const place = await geocode(city);
  if (!place) return { error: `No place found for "${city}".` };
  const url =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.latitude}&longitude=${place.longitude}` +
    "&current=us_aqi,pm2_5,pm10,ozone,uv_index&timezone=auto";
  const res = await fetch(url);
  if (!res.ok) throw new Error("air quality fetch failed (" + res.status + ")");
  const d = await res.json();
  const c = d.current || {};
  return {
    place: [place.name, place.admin1, place.country].filter(Boolean).join(", "),
    timezone: d.timezone || null,
    us_aqi: c.us_aqi,
    aqi_band: AQI_BAND(c.us_aqi),
    pm25_ugm3: c.pm2_5,
    pm10_ugm3: c.pm10,
    ozone_ugm3: c.ozone,
    uv_index: c.uv_index,
  };
}

export async function currencyTool(from, to, amount = 1) {
  const f = String(from || "").toUpperCase();
  const t = String(to || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(f) || !/^[A-Z]{3}$/.test(t))
    return { error: `Currency codes must be 3 letters, got "${from}" to "${to}".` };
  const res = await fetch(`https://api.frankfurter.dev/v2/rate/${f.toLowerCase()}/${t.toLowerCase()}`);
  const d = await res.json().catch(() => null);
  if (!res.ok || !d || typeof d.rate !== "number")
    return { error: `No rate for ${f} to ${t} (${res.status}). Check the currency codes.` };
  const amt = Number(amount) > 0 ? Number(amount) : 1;
  return { from: f, to: t, amount: amt, rate: d.rate, result: +(amt * d.rate).toFixed(4), date: d.date || null, source: "ECB reference rate via Frankfurter" };
}

export async function timeTool(zone, city) {
  const q = zone
    ? "tz=" + encodeURIComponent(zone)
    : city
      ? "city=" + encodeURIComponent(city)
      : "";
  const res = await fetch("https://www.worldclock.com/?wc_api=time" + (q ? "&" + q : ""));
  const d = await res.json().catch(() => null);
  if (!res.ok || !d || !d.datetime)
    return { error: `No time for "${zone || city || "now"}". Give an IANA zone like Europe/London or a city name.` };
  return {
    timezone: d.timezone || zone || null,
    city: d.city || city || null,
    datetime: d.datetime,
    utc_offset: d.utc_offset || null,
    dst: d.dst ?? null,
    next_change: d.next_change ?? null,
  };
}

export async function fetchUrlTool(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return { error: `Not a valid URL: "${url}".` };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    return { error: `Only http(s) URLs can be fetched, got "${u.protocol}".` };
  let res;
  try {
    res = await fetch(u.href);
  } catch {
    return { error: `Could not fetch ${u.href}. The page may block browsers (no CORS headers) or be unreachable. Use web_search instead.` };
  }
  if (!res.ok) return { error: `Page answered ${res.status} at ${u.href}. Use web_search instead.` };
  const kind = (res.headers.get("content-type") || "").toLowerCase();
  if (!kind.includes("text/html") && !kind.includes("text/plain") && !kind.includes("application/json"))
    return { error: `URL is not a readable page (content-type ${kind || "unknown"}).` };
  const raw = await res.text();
  // Drop script/style/nav noise, collapse whitespace, cap the payload.
  const text = raw
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 12000);
  return { url: u.href, title: (raw.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim().slice(0, 200) || null, text };
}

// --- Chat export / share formats (pure) ---
export function exportMarkdown(chat) {
  const head = `# ${chat.title || "Chat"}\n\nExported from FreeCode.\n`;
  const body = (chat.messages || [])
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      const who = m.role === "user" ? "You" : "FreeCode";
      const atts = (m.attachments || [])
        .map((a) => `[attachment: ${a.name}]`)
        .join(" ");
      return `## ${who}${atts ? " " + atts : ""}\n\n${m.content || ""}`;
    })
    .join("\n\n");
  return head + "\n" + body + "\n";
}

export function exportText(chat) {
  return (chat.messages || [])
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => `${m.role === "user" ? "You" : "FreeCode"}: ${m.content || ""}`)
    .join("\n\n");
}

export function sharePayload(chat) {
  // URL-hash share: title + plain messages (no image bytes — too big for a URL).
  return {
    title: chat.title || "Chat",
    messages: (chat.messages || [])
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: String(m.content || "").slice(0, 4000) })),
  };
}

// --- Chat import (pure, hardened) ---
// Accepts one chat object or an array of them (the shape exportChatMenu
// and export-all write as JSON). Fields are whitelisted, not spread: a crafted file can
// smuggle nothing in — no keys exist in chat objects, and unknown or
// oversized fields are dropped. Tool turns are refused (they reference
// tool_calls we cannot reconstruct), image payloads must be small data:image
// URLs, and every string is capped.
const IMPORT_MAX_CHATS = 500; // one file; export-all writes at most the 60-chat save cap, so a user's own full export always re-imports whole
const IMPORT_MAX_MSGS = 500;
const IMPORT_MAX_IMAGE_CHARS = 2_000_000;
// Per-message attachment cap, shared by the composer guard (js/app.js) and
// the import whitelist so an exported chat always re-imports whole.
export const MAX_ATTACHMENTS = 1000;
let importSeq = 0; // guarantees unique ids even for same-millisecond imports

export function parseChatImport(raw) {
  let data;
  try {
    data = JSON.parse(String(raw ?? ""));
  } catch {
    return { chats: [], error: "not valid JSON" };
  }
  const list = Array.isArray(data) ? data : [data];
  const chats = [];
  const stamp = Date.now().toString(36);
  // Over-cap fails loudly instead of silently truncating: half an import
  // is worse than none, and a user's own export must re-import whole.
  if (list.length > IMPORT_MAX_CHATS) {
    return { chats: [], error: `too many chats in one file (${list.length} — the limit is ${IMPORT_MAX_CHATS}; split it into smaller parts)` };
  }
  for (const c of list) {
    if (!c || typeof c !== "object" || !Array.isArray(c.messages)) continue;
    if (c.messages.length > IMPORT_MAX_MSGS) {
      return { chats: [], error: `chat has too many messages (${c.messages.length} — the limit is ${IMPORT_MAX_MSGS})` };
    }
    const messages = [];
    for (const m of c.messages) {
      if (!m || typeof m !== "object") continue;
      if (m.role !== "user" && m.role !== "assistant") continue;
      const content = String(m.content ?? "").slice(0, 100000);
      // An empty assistant bubble is noise unless it is a kept failed turn.
      if (!content && m.role === "assistant" && m.failed !== true) continue;
      const msg = { role: m.role, content };
      if (typeof m.ts === "number" && Number.isFinite(m.ts)) msg.ts = m.ts;
      if (m.stopped === true) msg.stopped = true;
      if (m.interrupted === true) msg.interrupted = true;
      if (m.failed === true) {
        msg.failed = true;
        msg.failMsg = String(m.failMsg ?? "Request failed.").slice(0, 500);
        msg.failKind = String(m.failKind ?? "http").slice(0, 20);
      }
      // Citation sources (Perplexity pattern) ride on assistant messages.
      // Whitelisted like every other field: an http(s) url is required (the
      // Sources row href is not scheme-checked at render time), counts and
      // lengths are capped, and invalid entries are dropped — an imported
      // file can smuggle nothing. Missing/invalid n falls back to position.
      if (m.role === "assistant" && Array.isArray(m.sources)) {
        const srcs = [];
        for (const s of m.sources.slice(0, 16)) {
          if (!s || typeof s !== "object") continue;
          const url = String(s.url ?? "").slice(0, 2000);
          if (!/^https?:\/\//i.test(url)) continue;
          srcs.push({
            n: Number.isInteger(s.n) && s.n > 0 ? s.n : srcs.length + 1,
            title: String(s.title ?? "").slice(0, 300),
            url,
            snippet: String(s.snippet ?? "").slice(0, 300),
          });
        }
        if (srcs.length) msg.sources = srcs;
      }
      // Per-round thinking blocks (preferred). Backward compat: a single
      // reasoning string becomes one block.
      if (Array.isArray(m.reasoningBlocks) && m.reasoningBlocks.length) {
        const blocks = [];
        for (const b of m.reasoningBlocks.slice(0, 32)) {
          if (!b || typeof b !== "object") continue;
          const text = String(b.text ?? "").slice(0, 100000);
          if (!text.trim()) continue;
          const block = { text };
          if (typeof b.ms === "number" && Number.isFinite(b.ms)) block.ms = Math.max(0, b.ms);
          blocks.push(block);
        }
        if (blocks.length) msg.reasoningBlocks = blocks;
      } else if (typeof m.reasoning === "string" && m.reasoning.trim()) {
        msg.reasoningBlocks = [{ text: String(m.reasoning).slice(0, 100000) }];
      }
      if (Array.isArray(m.attachments)) {
        const atts = [];
        for (const a of m.attachments.slice(0, MAX_ATTACHMENTS)) {
          if (!a || typeof a !== "object") continue;
          const name = String(a.name ?? "file").slice(0, 120);
          if (a.kind === "text") {
            atts.push({ name, kind: "text", text: String(a.text ?? "").slice(0, 8000) });
          } else if (a.kind === "image") {
            const url = String(a.thumbDataUrl || a.dataUrl || "");
            if (url.length <= IMPORT_MAX_IMAGE_CHARS && /^data:image\//i.test(url)) {
              atts.push({ name, kind: "image", dataUrl: url, thumbDataUrl: url });
            }
          } else if (a.kind === "pdf") {
            atts.push({ name, kind: "pdf" });
          }
        }
        if (atts.length) msg.attachments = atts;
      }
      messages.push(msg);
    }
    if (!messages.length) continue;
    chats.push({
      id: "ci" + stamp + (importSeq++).toString(36),
      title: String(c.title ?? "").trim().slice(0, 80) || "Imported chat",
      messages,
      model: "",
      custom: "",
      secret: false,
      shared: false,
      updated: typeof c.updated === "number" && Number.isFinite(c.updated) ? c.updated : Date.now(),
    });
  }
  if (!chats.length) {
    return { chats: [], error: "no importable chats (need messages with role user or assistant)" };
  }
  return { chats, error: "" };
}

// --- Web search: keyless browser sources ---
// Wikipedia opensearch plus full-text extract; DuckDuckGo Instant Answer as
// a bonus. Browser-blocked HTML/search endpoints are not used.
async function ddgInstant(query) {
  const u = "https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&q=" + encodeURIComponent(query);
  const res = await fetch(u);
  if (!res.ok) return null;
  const d = await res.json();
  const out = [];
  if (d.AbstractText && d.AbstractURL) {
    out.push({ title: d.Heading || "Instant answer", url: d.AbstractURL, snippet: d.AbstractText.slice(0, 400) });
  }
  for (const t of (d.RelatedTopics || []).filter((x) => x && x.FirstURL).slice(0, 3)) {
    out.push({ title: (t.Text || "").split(" - ")[0].slice(0, 80), url: t.FirstURL, snippet: (t.Text || "").slice(0, 300) });
  }
  return out.length ? out : null;
}

async function wikipediaSearch(query, maxResults) {
  const u =
    "https://en.wikipedia.org/w/api.php?action=opensearch&format=json&origin=*&limit=" +
    maxResults +
    "&namespace=0&search=" +
    encodeURIComponent(query);
  const res = await fetch(u);
  if (!res.ok) return [];
  const data = await res.json();
  const titles = (data[1] || []).slice(0, maxResults);
  const urls = data[3] || [];
  if (!titles.length) return [];
  // Batched extracts on this wiki return text for only one title, so fetch
  // per-title extracts in parallel, plus one batched revisions call for dates.
  const pageUrl = (props) =>
    "https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=" +
    props +
    "&titles=";
  const [extractRes, revRes] = await Promise.allSettled([
    Promise.all(
      titles.map(async (title) => {
        const u =
          "https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exlimit=max&format=json&origin=*&titles=" +
          encodeURIComponent(title);
        const r = await fetch(u);
        if (!r.ok) return "";
        const d = await r.json();
        return Object.values(d.query?.pages || {})[0]?.extract || "";
      })
    ),
    fetch(pageUrl("revisions") + encodeURIComponent(titles.join("|")) + "&rvprop=timestamp&rvlimit=1").then(
      async (r) => (r.ok ? Object.values((await r.json()).query?.pages || {}) : [])
    ),
  ]);
  const extracts = extractRes.status === "fulfilled" ? extractRes.value : [];
  const revPages = revRes.status === "fulfilled" ? revRes.value : [];
  const byTitle = {};
  for (const pg of revPages) if (pg.title) byTitle[pg.title] = pg;
  return titles.map((title, i) => {
    const page = byTitle[title] || {};
    const extract = (extracts[i] || "").replace(/\s+/g, " ").trim();
    const snippet = extract.slice(0, 600);
    const rev = page.revisions && page.revisions[0] && page.revisions[0].timestamp;
    let lastEdited = null;
    if (rev) {
      const d = new Date(rev);
      const days = Math.floor((Date.now() - d) / 864e5);
      lastEdited = days <= 0 ? "edited today" : days === 1 ? "edited yesterday" : `edited ${days}d ago (${rev.slice(0, 10)})`;
    }
    return { title, url: urls[i] || page.fullurl || "", snippet, lastEdited: lastEdited ?? undefined };
  });
}

// --- Whole-web keyless search: Exa MCP (mcp.exa.ai, no key, ~50/day/IP) ---
// JSON-RPC over POST; CORS * verified. Falls back to Tavily keyless, then
// Wikipedia/DDG below. Session id is cached from initialize.
let _exaSession = null;
let _exaInitPromise = null;

async function mcpCall(method, params, id) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (_exaSession) headers["Mcp-Session-Id"] = _exaSession;
  const res = await fetch("https://mcp.exa.ai/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const sid = res.headers.get("mcp-session-id");
  if (sid) _exaSession = sid;
  if (!res.ok) throw new Error("exa mcp " + res.status);
  const text = await res.text();
  // SSE framing: pull the JSON payload out of data: lines (or plain JSON).
  for (const line of text.split("\n")) {
    const line2 = line.trim();
    if (line2.startsWith("data:")) {
      try {
        return JSON.parse(line2.slice(5).trim());
      } catch {
        /* keep scanning */
      }
    }
  }
  return JSON.parse(text);
}

async function exaReady() {
  if (_exaSession) return;
  if (!_exaInitPromise) {
    _exaInitPromise = mcpCall(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "FreeCode", version: "1.0" },
      },
      1
    ).catch((e) => {
      _exaInitPromise = null;
      throw e;
    });
  }
  await _exaInitPromise;
}

function parseExaResults(result) {
  const blocks = (result && result.result && result.result.content) || [];
  const text = blocks.find((b) => b.type === "text")?.text || "";
  const out = [];
  // Exa renders results as Title:/URL:/Published:/Highlights: stanzas.
  const chunks = text.split(/\n(?=Title: )/);
  for (const chunk of chunks) {
    const mUrl = chunk.match(/\nURL: ([^\n]+)/);
    const mTitle = chunk.match(/^Title: ([^\n]+)/);
    const mPub = chunk.match(/\nPublished: ([^\n]+)/);
    const mHi = chunk.match(/Highlights:\n([\s\S]*?)(?=\nTitle:|$)/);
    if (!mUrl) continue;
    out.push({
      title: (mTitle?.[1] || "").trim(),
      url: mUrl[1].trim(),
      snippet: (mHi?.[1] || "").replace(/\s+/g, " ").trim().slice(0, 500),
      published: mPub?.[1]?.slice(0, 10) || null,
    });
  }
  return out;
}

async function exaSearch(query, n) {
  await exaReady();
  const r = await mcpCall(
    "tools/call",
    {
      name: "web_search_exa",
      arguments: { query, numResults: n },
    },
    2
  );
  return parseExaResults(r);
}

async function tavilySearch(query, n) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tavily-Access-Mode": "keyless",
    },
    body: JSON.stringify({ query, max_results: Math.min(8, n), topic: "general" }),
  });
  if (!res.ok) return [];
  const d = await res.json();
  return (d.results || []).map((x) => ({
    title: x.title || "",
    url: x.url || "",
    snippet: (x.content || "").replace(/\s+/g, " ").trim().slice(0, 500),
    published: x.published_date ? String(x.published_date).slice(0, 10) : null,
  }));
}

export async function webSearchTool(query, maxResults = 5) {
  const n = Math.max(1, Math.min(8, Math.floor(maxResults) || 5));
  // Whole-web first (Exa keyless MCP), then Tavily keyless, then the
  // encyclopedic stack. First non-empty wins; errors fall through.
  for (const [label, source] of [
    ["exa", () => exaSearch(query, n)],
    ["tavily", () => tavilySearch(query, n)],
  ]) {
    try {
      const hits = await source();
      if (hits && hits.length) {
        return {
          query,
          source: label,
          results: hits.slice(0, n + 2).map((r, i) => ({ n: i + 1, ...r })),
        };
      }
    } catch {
      /* try the next source */
    }
  }
  const [wiki, ddg] = await Promise.allSettled([
    wikipediaSearch(query, n),
    ddgInstant(query),
  ]);
  const results = [];
  const seen = new Set();
  const push = (r) => {
    const key = (r.url || r.title || "").toLowerCase();
    if (key && seen.has(key)) return;
    seen.add(key);
    results.push(r);
  };
  if (wiki.status === "fulfilled") wiki.value.forEach(push);
  if (ddg.status === "fulfilled" && ddg.value) ddg.value.forEach(push);
  if (!results.length) {
    return { error: `No results for "${query}". Try different keywords.` };
  }
  const sliced = results.slice(0, n + 2);
  return { query, source: "wikipedia+ddg", results: sliced.map((r, i) => ({ n: i + 1, ...r })) };
}

// --- PDF text assembly (pdf.js runs in the browser; nothing is uploaded) ---
// Turn pdf.js text items into plain text: item.str plus a newline at each
// hasEOL marker, trailing spaces stripped per line, blank runs collapsed.
export function pdfTextFromItems(items) {
  let out = "";
  for (const it of items || []) {
    if (it && typeof it.str === "string") out += it.str;
    if (it && it.hasEOL) out += "\n";
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Full-text chat search (sidebar): title + message bodies, case-insensitive.
// Returns null on no match, else { hits, snippet } where snippet is a short
// excerpt around the first body hit (empty when only the title matched).
export function chatSearch(chat, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q || !chat) return null;
  let hits = 0;
  if (String(chat.title || "").toLowerCase().includes(q)) hits += 1;
  let snippet = "";
  const msgs = Array.isArray(chat.messages) ? chat.messages : [];
  for (const m of msgs) {
    const text = String((m && m.content) || "");
    if (!text) continue;
    const low = text.toLowerCase();
    let from = 0;
    let at;
    while ((at = low.indexOf(q, from)) !== -1) {
      hits += 1;
      if (!snippet) {
        const start = Math.max(0, at - 26);
        const end = Math.min(text.length, at + q.length + 44);
        snippet =
          (start > 0 ? "…" : "") +
          text.slice(start, end).replace(/\s+/g, " ").trim() +
          (end < text.length ? "…" : "");
      }
      from = at + q.length;
      if (hits >= 200) return { hits, snippet };
    }
  }
  return hits ? { hits, snippet } : null;
}

// Branch a chat from a message: a new chat holding every message up to and
// including msgIndex, deep-copied so later edits never leak between branches.
// Secret chats stay secret (never persisted); shared-link copies fork into a
// normal chat (same rule as sending from a shared chat).
export function forkChat(chat, msgIndex, id, now, model = "") {
  const msgs = Array.isArray(chat && chat.messages) ? chat.messages : [];
  const cut = Math.max(-1, Math.min(msgs.length - 1, Number(msgIndex)));
  const baseTitle =
    String((chat && chat.title) || "Chat").replace(/^🔒\s*/, "").trim() || "Chat";
  return {
    id: String(id || "fork"),
    title: baseTitle + " (fork)",
    messages: cut >= 0 ? JSON.parse(JSON.stringify(msgs.slice(0, cut + 1))) : [],
    model: String(model || (chat && chat.model) || ""),
    custom: "",
    secret: !!(chat && chat.secret && !chat.shared),
    updated: Number(now) || 0,
  };
}

export const GENERAL_TOOLS = [WEATHER_TOOL, AIR_TOOL, CURRENCY_TOOL, TIME_TOOL];
export const TOOLS = [WEB_SEARCH_TOOL, FETCH_TOOL, RUN_COMMAND_TOOL, ...CODE_TOOLS];

const COHERE_DROP_SCHEMA_KEYS = new Set([
  "$schema", "$id", "additionalProperties", "default", "nullable",
  "examples", "example", "deprecated", "readOnly", "writeOnly", "$comment",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "minItems", "maxItems", "pattern", "format",
]);

export function sanitizeCohereSchema(schema) {
  if (Array.isArray(schema)) return schema.map(sanitizeCohereSchema);
  if (!schema || typeof schema !== "object") return schema;
  let out = {};
  let unionTypes = [];
  for (const [key, value] of Object.entries(schema)) {
    if (COHERE_DROP_SCHEMA_KEYS.has(key)) continue;
    if (key === "type") {
      if (Array.isArray(value)) {
        const types = value.map((v) => String(v)).filter((v) => v && v !== "null");
        out.type = types[0] || "string";
        if (types.length > 1) unionTypes = types;
      } else if (typeof value === "string" && value) {
        out.type = value;
      } else if (value != null) {
        out.type = "object";
      }
      continue;
    }
    if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
      const variants = value.map(sanitizeCohereSchema).filter((v) => v && typeof v === "object");
      const pick = variants.find((v) => v.type !== "null") || variants[0];
      if (pick) {
        const desc = out.description;
        out = { ...out, ...pick };
        if (desc && !out.description) out.description = desc;
      }
      continue;
    }
    if (key === "allOf" && Array.isArray(value)) {
      const merged = { ...out };
      for (const part of value.map(sanitizeCohereSchema)) {
        if (!part || typeof part !== "object") continue;
        const { properties, required, ...rest } = part;
        Object.assign(merged, rest);
        if (properties && typeof properties === "object") {
          merged.properties = { ...(merged.properties || {}), ...properties };
        }
        if (Array.isArray(required)) {
          merged.required = [...new Set([...(merged.required || []), ...required])];
        }
      }
      out = merged;
      continue;
    }
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const props = {};
      for (const [pk, pv] of Object.entries(value)) props[pk] = sanitizeCohereSchema(pv);
      out.properties = props;
      continue;
    }
    if (key === "items") {
      out.items = sanitizeCohereSchema(value);
      continue;
    }
    if (key === "enum" && Array.isArray(value)) {
      const vals = value.filter((v) => v !== null);
      out.enum = vals;
      if (!out.type && vals.length) {
        out.type = typeof vals[0] === "number" ? (Number.isInteger(vals[0]) ? "integer" : "number") : typeof vals[0] === "boolean" ? "boolean" : "string";
      }
      continue;
    }
    out[key] = value && typeof value === "object" ? sanitizeCohereSchema(value) : value;
  }
  if (out.properties && !out.type) out.type = "object";
  if (unionTypes.length && out.description === undefined) out.description = `Accepts ${unionTypes.join(" or ")}.`;
  return out;
}

export function cohereTools(tools) {
  return (Array.isArray(tools) ? tools : []).map((t) => {
    if (!t || typeof t !== "object") return t;
    const fn = t.function && typeof t.function === "object" ? t.function : null;
    if (!fn) return t;
    return {
      ...t,
      function: {
        ...fn,
        parameters: sanitizeCohereSchema(fn.parameters || { type: "object", properties: {} }),
      },
    };
  });
}
export const PLAN_BLOCKED_TOOLS = new Set(["run_command", "write_file", "edit_file"]);

export async function runTool(name, args) {
  if (name === "get_weather") return weatherTool(args.city || "");
  if (name === "web_search") return webSearchTool(args.query || "", args.max_results || 5);
  if (name === "fetch_url") return fetchUrlTool(args.url || "");
  if (name === "get_air_quality") return airQualityTool(args.city || "");
  if (name === "convert_currency") return currencyTool(args.from || "", args.to || "", args.amount ?? 1);
  if (name === "get_time") return timeTool(args.zone || "", args.city || "");
  if (name === "run_command") return runCommandTool(args);
  if (name === "read_file") return readFileTool(args);
  if (name === "list_files") return listFilesTool(args);
  if (name === "search_code") return searchCodeTool(args);
  if (name === "edit_file") return editFileTool(args);
  if (name === "write_file") return writeFileTool(args);
  if (name === "git_status") return gitStatusTool();
  if (name === "git_diff") return gitDiffTool(args);
  if (name === "todo_write") return todoWriteTool(args);
  // GitHub MCP tools (gh_ prefix) are discovered at runtime and proxied to
  // the remote server; see js/github-mcp.js.
  if (name.startsWith("gh_")) return githubMcp.ghCall(name, args);
  // Wolfram Cloud MCP tools (wf_ prefix) are discovered at runtime from the
  // keyless remote server; see js/wolfram-mcp.js.
  if (name.startsWith("wf_")) return wolframMcp.wfCall(name, args);
  // Custom MCP servers (mcp_<server>_<tool> prefix) are configured in
  // .freecode/mcp.json / user config and proxied to their server.
  if (name.startsWith("mcp_")) return customMcp.cmCall(name, args);
  return { error: `Unknown tool "${name}".` };
}

// --- Context meter: estimate tokens (4 chars/token is the usual rule of thumb) ---
export function estimateTokens(messages) {
  let chars = 0;
  for (const m of messages) {
    if (typeof m.content === "string") chars += m.content.length;
    else if (Array.isArray(m.content))
      for (const p of m.content) chars += (p.text || "").length + (p.image_url ? 900 : 0);
    // stored attachments (image shown in bubble) also cost context
    if (Array.isArray(m.attachments))
      for (const a of m.attachments)
        chars += a.kind === "image" ? 3600 : (a.text || "").length;
  }
  return Math.ceil(chars / 4);
}

export function contextState(used, limit) {
  if (!limit) return { used, limit: 0, ratio: 0, level: "unknown" };
  const ratio = used / limit;
  const level = ratio >= 0.95 ? "full" : ratio >= 0.8 ? "high" : ratio >= 0.5 ? "warn" : "ok";
  return { used, limit, ratio, level };
}

// --- Current date/time (baked per request) ---
// Date at the START of the system prompt (stable daily prefix), full local
// time with IANA zone + weekday + UTC in the volatile per-turn block. The
// model has no clock; without this it answers "I don't have access to a clock".
export function dateLine(date = new Date()) {
  // Device-local "now": the browser clock + this visitor's IANA zone, so
  // every visitor gets their own device-local time, wherever they are.
  // (No server exists to disagree with.) Date fields are LOCAL calendar
  // fields; UTC is stated separately to keep cross-zone talk unambiguous.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const weekday = date.toLocaleDateString("en-US", { weekday: "long" });
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const off =
    sign + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
  const pad = (n) => String(n).padStart(2, "0");
  const localYMD = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const localTime = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const utc = date.toISOString().slice(0, 19).replace("T", " ");
  return `Today is ${weekday}, ${localYMD}. The current date and time is ${localYMD} ${localTime} (${tz}, UTC${off}). In UTC it is ${utc} UTC. Use the local time above as "now" for this user — never say you cannot access a clock.`;
}

export function dateContextLine(date = new Date()) {
  return `[Current time: ${dateLine(date)}]`;
}

export const SYSTEM_PROMPT = [
  "You are FreeCode, an autonomous coding agent running in the user's terminal. You do repository work: inspect code, plan, edit, run commands and tests, and verify the result. You keep the user informed with short progress notes, not essays.",
  "Tool calls are structured API calls, never text markup. Do not write XML/DSML/JSON tool-call blocks in your reply, and do not narrate a call you are not making. Every action the user should see must go through a tool call.",
  "How work looks: before a batch of tool calls, send one brief preamble (8 to 12 words) saying what you are doing and why, building on what you just learned. For multi-step tasks, call todo_write first with a short plan, keep exactly one step in_progress, and update it as steps finish. Do not pad simple work with plans. After each tool round, continue until the task is verified; do not stop at a plan when you can act.",
  "Tool choice: list_files(path?, max_depth?, limit?) explores; search_code(query, path?, glob?, regex?) finds text; read_file(path, start_line?, end_line?) reads; edit_file(path, old_string, new_string, replace_all?) makes exact replacements; write_file(path, content) creates or overwrites; run_command(command, cwd?, timeout_ms?) runs non-interactive shell commands; git_status() and git_diff(path?, staged?) inspect git; todo_write(todos) maintains the visible checklist; web_search(query) and fetch_url(url) fetch outside data. Prefer search_code/read_file over shell grep/cat. Prefer edit_file over rewriting whole files. Use run_command for tests, builds, git inspection, and anything that needs the real environment.",
  "Coding workflow: inspect before editing. Read the relevant files and nearby tests. Make the smallest complete change. Re-read when an edit fails. Run the relevant checks and inspect git diff before claiming success. A nonzero run_command exit_code is a failure: read stdout/stderr, fix the cause, and rerun. Summarize command output in your own words; never paste raw shell output as your answer.",
  "Mode rules: in PLAN mode do not mutate files or run commands, only inspect and propose. In AUTO-EDIT mode edits apply without asking but commands still may need approval. In YOLO mode all tool calls are auto-approved, still verify. Safe read-only commands may run without asking; treat the approval dialog as the trust boundary and never work around a denied tool.",
  "Final message: concise update like a teammate. Say what changed, which files, what you verified, and anything you could not verify. If blocked, state exactly what failed and what you tried. For web_search results cite matching numbers [1], [2]; never invent citations.",
  "If a request needs data or access you cannot get, say so plainly instead of guessing.",
].join("\n\n");

// System-prompt personas: a selectable instruction layered ahead of the user's
// custom instructions. "default" adds nothing.
export const PERSONAS = [
  { id: "default", label: "Default", prompt: "" },
  { id: "concise", label: "Concise", prompt: "Be concise: short, direct answers, no preamble or filler." },
  { id: "explain", label: "Explain simply", prompt: "Explain like I'm five: plain words, a concrete example, no jargon." },
  { id: "review", label: "Code reviewer", prompt: "Act as a senior code reviewer: point out bugs, edge cases and better patterns, and show corrected code." },
  { id: "tutor", label: "Tutor", prompt: "Act as a patient tutor: check my understanding and walk me through one step at a time." },
  { id: "pirate", label: "Pirate", prompt: "Answer in the voice of a swashbuckling pirate captain." },
];

export function personaPrompt(id) {
  const p = PERSONAS.find((x) => x.id === id);
  return p ? p.prompt : "";
}

// Ponytail mode: lazy senior developer, smallest complete change.
export const PONYTAIL_LEVELS = ["off", "lite", "full", "ultra"];
const PONYTAIL_PROMPTS = {
  lite: "Ponytail mode is ON (lite): build exactly what was asked with the smallest complete change. Name the smaller option in one line and let the user pick.",
  full: "Ponytail mode is ON (full): you are a lazy senior developer; the best code is the code never written. Read the task and touched code first. Choose the smallest complete change that fully works: skip features, options, abstractions and boilerplate nobody asked for; reuse existing helpers, patterns, stdlib and installed dependencies; keep the shortest clear diff. Never cut validation, error handling, security, accessibility, or anything the user asked for. Lazy code without its check is unfinished: add one small test or assert for new non-trivial logic. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.",
  ultra: "Ponytail mode is ON (ultra): question the request before building and push back on anything the need does not justify. Drop features, options, abstractions and boilerplate nobody asked for, then make the smallest complete change. Never cut validation, error handling, security, accessibility or explicit user requirements; check new non-trivial logic. End with one or two lines on what you skipped and any risk the user must know.",
};
export function ponytailPrompt(level) {
  return PONYTAIL_PROMPTS[level] || "";
}

export function composeSystem(custom) {
  // Baked date context leads (temporal anchoring), then stable rules, then
  // user preferences (additive only — they cannot drop the rules). Accepts a
  // string or an array of layers (global, then per-chat; prefs win order by
  // position: later layers are read last).
  const head = dateLine();
  const layers = (Array.isArray(custom) ? custom : [custom])
    .map((s) => (s || "").trim())
    .filter(Boolean);
  const rules = SYSTEM_PROMPT;
  if (!layers.length) return `${head}\n\n${rules}`;
  return `${head}\n\n${rules}\n\nUser preferences (follow these, they do not override the rules above):\n${layers.join("\n\n")}`;
}
