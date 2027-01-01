// Model catalogs: runtime discovery per gateway + the models.dev gap-fill
// index, disk-cached under the XDG cache dir. No hardcoded model ids.
// Ported from FreeChat/js/app.js with two TUI differences: every listed
// model is kept (the free flag rides along instead of filtering the list),
// and connections are direct (a terminal has no CORS).

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as core from "./core.js";

export const GATE_TTL_MS = 5 * 60 * 1000;
const MODELDX_TTL_MS = 24 * 60 * 60 * 1000;
const GATE_TIMEOUT_MS = 8000;

export function cacheDir() {
  return (
    process.env.FREECODE_TUI_CACHE ||
    path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "freecode-tui")
  );
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch {
    /* cache writes are best-effort */
  }
}

function fetchWithTimeout(url, opts = {}, ms = GATE_TIMEOUT_MS) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  return fetch(url, { ...opts, signal: ac.signal }).finally(() => clearTimeout(timer));
}

const indexFile = () => path.join(cacheDir(), "models-index.json");
const gateCacheFile = () => path.join(cacheDir(), "gate-cache.json");

export function loadCachedIndex() {
  const saved = readJson(indexFile());
  if (saved && saved.at && saved.idx) {
    return { idx: saved.idx, fresh: Date.now() - saved.at < MODELDX_TTL_MS };
  }
  return { idx: null, fresh: false };
}

let indexRefresh = null;
export function refreshIndex() {
  if (indexRefresh) return indexRefresh;
  indexRefresh = (async () => {
    try {
      const res = await fetch("https://models.dev/api.json");
      if (!res.ok) throw new Error("models.dev " + res.status);
      const catalog = await res.json();
      const idx = core.buildModelIndex(catalog);
      writeJson(indexFile(), { at: Date.now(), idx });
      return idx;
    } catch {
      return null;
    } finally {
      indexRefresh = null;
    }
  })();
  return indexRefresh;
}

export function loadGateCache() {
  const saved = readJson(gateCacheFile());
  return saved && typeof saved === "object" ? saved : {};
}

export function saveGateCache(cache) {
  writeJson(gateCacheFile(), cache);
}

export function topUpCaps(gw, m, index) {
  let ctx = core.ctxLimit(m);
  let maxOut = core.maxOutputTokens(m);
  const caps = core.modelCapabilities(m);
  const hit = index
    ? core.providerIndexLookup(index, gw.id, m.id) || core.indexLookup(index, m.id)
    : null;
  if (hit) {
    if (!ctx && hit.ctx) ctx = hit.ctx;
    if (!maxOut && hit.maxOut) maxOut = hit.maxOut;
    for (const c of ["vision", "tools", "reasoning"]) {
      if (hit[c] && !caps.includes(c)) caps.push(c);
    }
  }
  if (!maxOut && gw.defaultMaxOut) maxOut = gw.defaultMaxOut;
  const efforts = core.effortOptions(m, gw);
  if (!efforts.length && hit?.reasoning) {
    for (const e of core.FALLBACK_EFFORTS) if (!efforts.includes(e)) efforts.push(e);
  }
  return { ctx, caps, maxOut, efforts };
}

const derivedGateways = new Set(["agnes", "zai"]);

export function sandbasePriceFree(price) {
  if (!price) return false;
  if (price.model === "free") return true;
  const tok = price.usd_per_million_tokens || {};
  return Number(tok.input) === 0 && Number(tok.output) === 0;
}

export function mapSandbaseCatalog(rows) {
  return rows
    .filter((m) => m && m.type === "llm" && Array.isArray(m.tags) && m.tags.includes("chat"))
    .filter((m) => sandbasePriceFree(m.price))
    .map((m) => ({
      id: m.name,
      limit: { context: Number(m.context_length) || 0 },
      supported_parameters: [
        ...(m.tags.includes("function_calling") || m.tags.includes("structured_output") ? ["tools"] : []),
        ...(m.tags.includes("reasoning") ? ["reasoning"] : []),
      ],
      capabilities: { vision: m.tags.includes("vision") === true },
      _sandbaseFree: true,
    }));
}

// Cloudflare Workers AI: Text Generation task only (no image/embedding/TTS
// rows) and the paid-plan-only ids excluded per the Workers AI pricing page.
const CF_PAID_ONLY = /^@cf\/(moonshotai\/kimi-k2\.[67]|zai-org\/glm-5\.[23]|deepseek-ai\/deepseek-v4(\.1)?-(flash|pro)|thinkingmachines\/inkling-2-small)/;

function cfProp(m, id) {
  const hit = (Array.isArray(m.properties) ? m.properties : []).find((p) => p && p.property_id === id);
  return hit ? hit.value : undefined;
}

export function mapCloudflareCatalog(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((m) => m && m.task && m.task.name === "Text Generation" && !m.deprecated)
    .map((m) => ({ m, id: String(m.name || m.id || "") }))
    .filter(({ id }) => id && !CF_PAID_ONLY.test(id))
    .map(({ m, id }) => ({
      id,
      limit: { context: Number(cfProp(m, "context_window")) || 0 },
      supported_parameters: [
        ...(String(cfProp(m, "function_calling")) === "true" ? ["tools"] : []),
        ...(cfProp(m, "reasoning_effort") || String(cfProp(m, "reasoning")) === "true" ? ["reasoning"] : []),
      ],
      capabilities: { vision: String(cfProp(m, "vision")) === "true" },
      _cfFree: true,
    }));
}

export function synthesizeDerivedRows(gw, rows, index) {
  if (!derivedGateways.has(gw.id) || !index) return rows;
  const have = new Set(rows.map((m) => String(m.id || "").replace(/^models\//, "")));
  const extra = core
    .providerFreeEntries(index, gw.id)
    .filter((e) => !have.has(e.id))
    .map((e) => ({
      id: e.id,
      limit: { context: e.ctx || 0, output: e.maxOut || 0 },
    }));
  return extra.length ? [...rows, ...extra] : rows;
}

// Every catalog row becomes a pickable model; the gateway's isFree decides
// only the badge, never listing (the TUI is not free-only).
export function mapCatalogRows(gw, rows, index) {
  return synthesizeDerivedRows(gw, rows, index)
    .map((m) => {
      let row = m;
      if (derivedGateways.has(gw.id) && index && m.id) {
        const hit = core.providerIndexLookup(index, gw.id, m.id);
        if (hit) {
          row = {
            ...m,
            _costKnown: true,
            _costFree: hit.freeCost === true,
            _indexText: hit.textOut === true,
            _indexActive: hit.active === true,
          };
        }
      }
      return row;
    })
    .filter((m) => m && m.id)
    .map((m) => {
      let free = false;
      try {
        free = !!gw.isFree(m);
      } catch {
        free = false;
      }
      const { ctx, caps, maxOut, efforts } = topUpCaps(gw, m, index);
      return {
        id: m.id,
        gate: gw.id,
        label: gw.label(m),
        ctx,
        maxOut,
        caps,
        reasoningOptions: efforts,
        supportedParams: m.supported_parameters || [],
        free,
      };
    });
}

function normRows(data) {
  let rows = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : Array.isArray(data)
        ? data
        : [];
  rows = rows.map((m) => (m && !m.id && m.name ? { ...m, id: m.name } : m));
  return rows.filter((m) => m && m.id);
}

// Best-effort capability enrichment for local OpenAI-compatible servers whose
// /v1/models is bare. Ollama exposes /api/tags and LM Studio /api/v1/models;
// both are probed with a short timeout and every failure is silent, so the
// plain model list always survives. Only empty gaps are filled — an existing
// fact is never overwritten — so a wrong probe cannot downgrade known info.
export async function enrichCustomRows(base, key, rows) {
  if (!rows.length) return rows;
  const origin = String(base || "").replace(/\/v\d+$/, "").replace(/\/+$/, "");
  if (!origin) return rows;
  const byId = new Map();
  for (const m of rows) byId.set(String(m.id), m);
  const empty = (v) => v === undefined || v === null || v === false || v === 0 || v === "";
  const fill = (id, patch) => {
    const m = byId.get(String(id || ""));
    if (!m) return;
    for (const [k, v] of Object.entries(patch)) {
      if (empty(v)) continue;
      if (empty(m[k])) m[k] = v;
    }
  };
  const headers = core.gatewayHeaders(core.GATEWAYS.custom, key);
  // LM Studio: /api/v1/models -> {models:[{key, capabilities:{vision,
  // trained_for_tool_use, reasoning:{allowed_options}}, max_context_length}]}
  try {
    const r = await fetchWithTimeout(origin + "/api/v1/models", { headers }, 4000);
    if (r.ok) {
      const data = await r.json();
      for (const m of Array.isArray(data?.models) ? data.models : []) {
        const id = m?.key || m?.id;
        if (!id) continue;
        const cap = m?.capabilities || {};
        const patch = {};
        if (typeof m?.max_context_length === "number" && m.max_context_length > 0) {
          patch.context_length = m.max_context_length;
        }
        const caps = {};
        if (cap.vision === true) caps.vision = true;
        if (cap.trained_for_tool_use === true) caps.tools = true;
        if (cap.reasoning && Array.isArray(cap.reasoning.allowed_options) && cap.reasoning.allowed_options.length) {
          caps.reasoning = true;
        }
        if (Object.keys(caps).length) patch.capabilities = caps;
        fill(id, patch);
      }
    }
  } catch {
    /* not LM Studio, or unreachable */
  }
  // Ollama: /api/tags -> {models:[{name, model, capabilities?: ["vision","tools"]}]}
  try {
    const r = await fetchWithTimeout(origin + "/api/tags", { headers }, 4000);
    if (r.ok) {
      const data = await r.json();
      for (const m of Array.isArray(data?.models) ? data.models : []) {
        const id = m?.name || m?.model;
        if (!id) continue;
        const caps = {};
        if (Array.isArray(m?.capabilities)) {
          if (m.capabilities.includes("vision")) caps.vision = true;
          if (m.capabilities.includes("tools")) caps.tools = true;
        }
        if (Object.keys(caps).length) fill(id, { capabilities: caps });
      }
    }
  } catch {
    /* not Ollama, or unreachable */
  }
  return rows;
}

// Fetch one gateway's raw catalog rows and cache them (TTL 5 min).
async function fetchGatewayRows(gw, key, force, gateCache, custom) {
  const cached = gateCache[gw.id];
  const fresh = !force && cached && cached.at && Date.now() - cached.at < GATE_TTL_MS;
  if (fresh && Array.isArray(cached.rows)) return { rows: cached.rows, stale: null };

  if (gw.id === "sandbase") {
    const catRes = await fetchWithTimeout(gw.catalogUrl, {});
    if (!catRes.ok) throw new Error("HTTP " + catRes.status);
    const cat = await catRes.json();
    const rows = mapSandbaseCatalog(Array.isArray(cat.models) ? cat.models : []);
    gateCache[gw.id] = { at: Date.now(), rows };
    return { rows, stale: null };
  }

  if (gw.id === "cloudflare") {
    const acct = core.cfCreds(key).account;
    const u = gw.catalogUrl.replace("{account}", encodeURIComponent(acct));
    const res = await fetchWithTimeout(u, { headers: core.gatewayHeaders(gw, key) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const rows = mapCloudflareCatalog(Array.isArray(data.result) ? data.result : Array.isArray(data.data) ? data.data : []);
    gateCache[gw.id] = { at: Date.now(), rows };
    return { rows, stale: null };
  }

  if (gw.id === "custom") {
    const base = String(custom?.base || "").replace(/\/+$/, "");
    if (!base) return { rows: [], stale: null };
    const list = Array.isArray(custom?.models) ? custom.models : [];
    if (list.length) {
      const rows = list
        .map((x) => (typeof x === "string" ? { id: x } : x && x.id ? x : null))
        .filter(Boolean);
      return { rows, stale: null };
    }
    const res = await fetchWithTimeout(base + "/models", { headers: core.gatewayHeaders(gw, key) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const rows = await enrichCustomRows(base, key, normRows(await res.json()));
    gateCache[gw.id] = { at: Date.now(), rows };
    return { rows, stale: null };
  }

  const res = await fetchWithTimeout(gw.base + gw.modelsPath, {
    headers: core.gatewayHeaders(gw, key),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  let rows = normRows(await res.json());
  let freeTierOk = !gw.freeTierUrl;
  if (gw.id === "tokenharbor") {
    try {
      const fr = await fetchWithTimeout("https://tokenharbor.ai/api/cli/free-tier", {
        headers: core.gatewayHeaders(gw, key),
      });
      if (fr.ok) {
        const fd = await fr.json();
        const ids = Array.isArray(fd.models) ? fd.models : [];
        for (const id of ids) {
          const sid = String(id || "");
          if (sid && !rows.some((m) => String((m && m.id) || "") === sid)) rows.push({ id: sid });
        }
      }
    } catch { /* keep the /models catalog */ }
  }
  if (gw.freeTierUrl) {
    try {
      const fr = await fetchWithTimeout(gw.freeTierUrl, {});
      if (fr.ok) {
        const ids = core.freeTierModelIds(await fr.json());
        if (ids.length) {
          freeTierOk = true;
          rows = rows.map((m) => (ids.includes(String((m && m.id) || "")) ? { ...m, _freeTier: true } : m));
        }
      }
    } catch { /* fail closed: no free rows without metadata */ }
  }
  if (freeTierOk) gateCache[gw.id] = { at: Date.now(), rows };

  // MegaNova: the authenticated per-user limits say which free-tagged rows
  // this account can actually call free (Tier-2 rows show 0/day on Tier 1).
  if (gw.id === "meganova" && key) {
    try {
      const limRes = await fetchWithTimeout(
        "https://api.meganova.ai/api/v1/user/model_limits",
        { headers: core.gatewayHeaders(gw, key) }
      );
      const limData = limRes.ok ? await limRes.json().catch(() => null) : null;
      const limits = (limData && limData.data && limData.data.model_limits) || [];
      if (limits.length) {
        const byId = new Map(limits.map((l) => [l.model_name, l.model_rpd]));
        rows = rows.map((m) =>
          byId.has(m.id) ? { ...m, _rpdKnown: true, _rpd: byId.get(m.id) } : m
        );
        gateCache[gw.id] = { at: Date.now(), rows };
      }
    } catch {
      /* limits are optional */
    }
  }
  return { rows, stale: null };
}

// Load every gateway's catalog. Calls onUpdate(perGate) whenever a gateway
// lands so the UI can repaint progressively. Returns the final perGate map.
export async function loadModels({ keys = {}, custom = null, force = false, onUpdate } = {}) {
  let index = loadCachedIndex().idx;
  if (!index) index = await refreshIndex();
  else {
    const { fresh } = loadCachedIndex();
    if (!fresh) refreshIndex().then((idx) => idx && onUpdate && onUpdate(perGate, idx));
  }

  // Apply the custom endpoint to the shared gateway object.
  const cgw = core.GATEWAYS.custom;
  if (cgw) cgw.base = String(custom?.base || "").replace(/\/+$/, "");

  const gateCache = loadGateCache();
  const perGate = {};
  for (const id of core.GATEWAY_ORDER) perGate[id] = [];

  const tasks = core.GATEWAY_ORDER.map(async (id) => {
    const gw = core.GATEWAYS[id];
    if (!gw) return;
    if (core.needsKey(gw, keys[gw.id]) && !gw.keylessCatalog) {
      perGate[gw.id] = [];
      return;
    }
    const cached = gateCache[gw.id];
    if (cached && Array.isArray(cached.rows)) {
      perGate[gw.id] = mapCatalogRows(gw, cached.rows, index);
      if (onUpdate) onUpdate(perGate, index);
    }
    try {
      const { rows } = await fetchGatewayRows(gw, keys[gw.id] || "", force, gateCache, custom);
      perGate[gw.id] = mapCatalogRows(gw, rows, index);
    } catch {
      if (!perGate[gw.id]) perGate[gw.id] = [];
    }
    if (onUpdate) onUpdate(perGate, index);
  });
  await Promise.all(tasks);
  saveGateCache(gateCache);
  return perGate;
}

export function flattenModels(perGate) {
  return core.GATEWAY_ORDER.flatMap((g) => perGate[g] || []);
}

// Auto-pick score (same ranking the web picker uses): tools + reasoning +
// big context, penalizing routers; free models get a bonus so a keyless
// start prefers something that actually answers.
export function scoreModel(m) {
  let s = 0;
  if (m.free) s += 3;
  if ((m.caps || []).includes("tools")) s += 4;
  if ((m.caps || []).includes("reasoning")) s += 1;
  if (m.ctx >= 262144) s += 2;
  else if (m.ctx >= 131072) s += 1;
  if (/(^|\/)(auto|router)([-/]|$)/i.test(m.id || "")) s -= 3;
  return s;
}

export function pickBest(models, preferGate) {
  const byScore = (list) =>
    list.length ? [...list].sort((a, b) => scoreModel(b) - scoreModel(a) || (b.ctx || 0) - (a.ctx || 0))[0] : null;
  return byScore(models.filter((m) => m.gate === preferGate)) || byScore(models) || models[0] || null;
}

// Default listing policy: free rows only, everywhere a gateway exposes a
// free flag. Gateways with no free rows at all (NVIDIA NIM, SambaNova, a
// custom endpoint) list their full catalog — those are the TUI-exclusive
// bring-your-own-key providers. showPaid lifts the filter entirely.
export function visibleModels(models, { showPaid = false } = {}) {
  if (showPaid) return models;
  const freeByGate = {};
  for (const m of models) if (m.free) freeByGate[m.gate] = (freeByGate[m.gate] || 0) + 1;
  return models.filter((m) => m.free || !freeByGate[m.gate]);
}
