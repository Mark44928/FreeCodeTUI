// Persistence for the TUI: config (keys, settings), chats, drafts.
// Files live under the XDG dirs (~/.config/freecode-tui, ~/.local/share/freecode-tui)
// and can be redirected with FREECODE_TUI_CONFIG / FREECODE_TUI_DATA (tests).
// Secret chats are never written to disk, matching the web app's invariant.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { THEME_NAMES } from "./theme.js";
import { DEFAULT_BANDS, normalizeBands, normalizeClock } from "./timed-themes.js";

export function configDir() {
  return (
    process.env.FREECODE_TUI_CONFIG ||
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "freecode-tui")
  );
}

export function dataDir() {
  return (
    process.env.FREECODE_TUI_DATA ||
    path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "freecode-tui")
  );
}

export const DEFAULT_CONFIG = {
  keys: {},
  prompts: [],
  custom: { base: "", models: [] },
  github: { token: "", readonly: true },
  settings: {
    theme: "midnight",
    // Timed themes: an opt-in schedule that re-themes by time of day. Bands are
    // { hour: 0-23, theme }; sanitized against THEME_NAMES on load.
    timedThemes: { enabled: false, bands: DEFAULT_BANDS, clock: "24h" },
    showBanner: true,
    showReasoning: true,
    showPaid: false,
    hideKeyedNoKey: true,
    icons: true,
    powerline: true,
    powerlineStyle: "angled",
    powerlineCap: "match",
    yolo: false,
    autoEdits: false,
    plan: false,
    safeCommands: true,
    autoCompact: true,
    autoRouteModel: false,
    effort: "",
    gateway: "",
    model: "",
    // 0 = auto: send the model's own output limit, omit max_tokens when the
    // catalog does not publish one (LibreChat/Open WebUI behavior). A positive
    // number is an explicit cap.
    maxTokens: 0,
    customInstructions: "",
    persona: "default",
    // Ponytail: lazy-senior-dev mode (off | lite | full | ultra).
    ponytail: "full",
    // Granular permission rules (Claude Code-style allow/deny). Deny wins over
    // allow. Empty = no restriction beyond the built-in modes (plan/autoEdits/
    // yolo/safeCommands). Patterns support leading "*" suffix/prefix wildcards.
    allowTools: [],
    denyTools: [],
    // Opt-in sampling parameters sent with every request. null/"" = leave the
    // field off the wire so the server uses its own default; nothing here is
    // sent unless the user sets it.
    generation: {
      temperature: null,
      topP: null,
      topK: null,
      frequencyPenalty: null,
      presencePenalty: null,
      repeatPenalty: null,
      stop: "",
      seed: null,
      responseFormat: "text",
    },
  },
};

const ENV_KEYS = {
  nvidia: ["NVIDIA_API_KEY", "NVAPI_KEY"],
  sambanova: ["SAMBANOVA_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  requesty: ["REQUESTY_API_KEY"],
  hanzo: ["HANZO_API_KEY"],
  agnes: ["AGNES_API_KEY"],
  meganova: ["MEGANOVA_API_KEY"],
  cohere: ["COHERE_API_KEY"],
  aether: ["AETHERCOMPUTEE_API_KEY", "AETHER_API_KEY"],
  synap: ["SYNAP_API_KEY", "SYNAP402_API_KEY"],
  vaaya: ["VAAYA_API_KEY"],
  dlnew: ["DL_API_KEY", "DLNEW_API_KEY"],
  sandbase: ["SANDBASE_API_KEY"],
  cloudflare: ["FREECHAT_CLOUDFLARE_KEY", "CLOUDFLARE_API_TOKEN"],
  zai: ["ZAI_API_KEY", "Z_AI_API_KEY"],
  custom: ["FREECODE_CUSTOM_KEY", "FREECHAT_CUSTOM_KEY"],
};

export function envKeys(env = process.env) {
  const out = {};
  for (const [id, names] of Object.entries(ENV_KEYS)) {
    for (const n of names) {
      const v = String(env[n] || "").trim();
      if (v) {
        out[id] = v;
        break;
      }
    }
  }
  return out;
}

export function envGithubToken(env = process.env) {
  return String(env.FREECODE_GITHUB_TOKEN || env.FREECHAT_GITHUB_TOKEN || "").trim();
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode });
  fs.renameSync(tmp, file);
}

const configFile = () => path.join(configDir(), "config.json");
const chatsFile = () => path.join(dataDir(), "chats.json");
const draftsFile = () => path.join(dataDir(), "drafts.json");

// Coerce a saved generation block into the canonical shape, dropping anything
// malformed so a hand-edited config can't put garbage on the wire.
export function normalizeGeneration(raw) {
  const g = { ...DEFAULT_CONFIG.settings.generation };
  if (!raw || typeof raw !== "object") return g;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  g.temperature = num(raw.temperature);
  g.topP = num(raw.topP);
  g.topK = num(raw.topK);
  g.frequencyPenalty = num(raw.frequencyPenalty);
  g.presencePenalty = num(raw.presencePenalty);
  g.repeatPenalty = num(raw.repeatPenalty);
  g.seed = num(raw.seed);
  g.stop = typeof raw.stop === "string" ? raw.stop : "";
  g.responseFormat = raw.responseFormat === "json" ? "json" : "text";
  return g;
}

// Validate a persisted timedThemes blob: keep only bands whose theme still
// exists, and fall back to the default schedule when none survive.
function normalizeTimedThemes(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const valid = (t) => THEME_NAMES.includes(t);
  let bands = normalizeBands(src.bands, valid);
  if (!bands.length) bands = normalizeBands(DEFAULT_BANDS, valid);
  return { enabled: src.enabled === true, bands, clock: normalizeClock(src.clock) };
}

// Saved prompt library: {title, text} rows only, trimmed, deduped by body,
// capped. Malformed blobs read as [] — the same fail-closed shape as chats.
export const PROMPT_CAP = 50;
export function normalizePrompts(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const title = String(p.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const text = String(p.text || "").trim().slice(0, 20000);
    if (!title || !text || seen.has(text)) continue;
    seen.add(text);
    out.push({ title, text });
    if (out.length >= PROMPT_CAP) break;
  }
  return out;
}

export function loadConfig() {
  const saved = readJson(configFile());
  const cfg = structuredClone(DEFAULT_CONFIG);
  if (saved && typeof saved === "object") {
    if (saved.keys && typeof saved.keys === "object") {
      for (const [k, v] of Object.entries(saved.keys)) if (k !== "__proto__" && typeof v === "string") cfg.keys[k] = v;
    }
    cfg.prompts = normalizePrompts(saved.prompts);
    if (saved.custom && typeof saved.custom === "object") {
      cfg.custom.base = String(saved.custom.base || "");
      cfg.custom.models = Array.isArray(saved.custom.models)
        ? saved.custom.models.map(String).filter(Boolean)
        : [];
    }
    if (saved.github && typeof saved.github === "object") {
      cfg.github.token = String(saved.github.token || "");
      cfg.github.readonly = saved.github.readonly !== false;
    }
    if (saved.settings && typeof saved.settings === "object") {
      for (const [k, v] of Object.entries(saved.settings)) {
        if (Object.hasOwn(cfg.settings, k) && typeof v === typeof cfg.settings[k]) cfg.settings[k] = v;
      }
      // generation is an object, so the generic loop copies it raw; re-coerce.
      cfg.settings.generation = normalizeGeneration(cfg.settings.generation);
      // timedThemes is an object too; re-validate bands against live themes.
      cfg.settings.timedThemes = normalizeTimedThemes(cfg.settings.timedThemes);
      // 2048 was the old hard default; 0 now means auto (model's own limit).
      // 2048 is no longer a selectable value, so this migration is unambiguous.
      if (cfg.settings.maxTokens === 2048) cfg.settings.maxTokens = 0;
    }
  }
  return cfg;
}

export function saveConfig(cfg) {
  try {
    writeJson(configFile(), cfg, 0o600);
  } catch {
    // A failed config write must not crash a settings toggle; the in-memory
    // cfg stays usable and the next successful save will persist it.
  }
}

// Keys actually used for requests: config values win, env vars fill gaps.
export function effectiveKeys(cfg, env = process.env) {
  return { ...envKeys(env), ...cfg.keys };
}

export function newChat(secret = false, model = "") {
  return {
    id: "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    title: secret ? "Temporary session" : "New session",
    messages: [],
    model,
    custom: "",
    secret: !!secret,
    updated: Date.now(),
  };
}

export function loadChats() {
  const saved = readJson(chatsFile());
  const out = { activeId: "", chats: [] };
  if (!saved || typeof saved !== "object") return out;
  if (Array.isArray(saved.chats)) {
    for (const c of saved.chats) {
      if (!c || typeof c !== "object" || typeof c.id !== "string") continue;
      if (c.secret) continue; // secret chats never come back from disk
      out.chats.push({
        id: c.id,
        title: String(c.title || "New session"),
        summary: typeof c.summary === "string" ? c.summary : "",
        messages: Array.isArray(c.messages) ? c.messages : [],
        model: String(c.model || ""),
        custom: String(c.custom || ""),
        secret: false,
        pinned: c.pinned === true,
        updated: Number(c.updated) || Date.now(),
        servedBy: typeof c.servedBy === "string" ? c.servedBy : "",
      });
    }
  }
  out.activeId = out.chats.some((c) => c.id === saved.activeId) ? saved.activeId : "";
  return out;
}

export function saveChats(chats, activeId) {
  const storable = chats.filter((c) => c && !c.secret).map((c) => ({
    id: c.id,
    title: c.title,
    summary: c.summary || "",
    messages: c.messages || [],
    model: c.model || "",
    custom: c.custom || "",
    secret: false,
    pinned: c.pinned === true,
    updated: c.updated || Date.now(),
    servedBy: c.servedBy || "",
  }));
  const active = storable.some((c) => c.id === activeId) ? activeId : "";
  writeJson(chatsFile(), { activeId: active, chats: storable }, 0o600);
}

export function loadDrafts() {
  const saved = readJson(draftsFile());
  const out = {};
  if (saved && typeof saved === "object") {
    for (const [k, v] of Object.entries(saved)) if (typeof v === "string" && v.trim()) out[k] = v;
  }
  return out;
}

export function saveDrafts(mem, chats) {
  const out = {};
  for (const [id, text] of Object.entries(mem || {})) {
    if (!text || !text.trim()) continue;
    const c = (chats || []).find((x) => x.id === id);
    if (c && !c.secret) out[id] = text; // secret/unknown chats stay in memory
  }
  try {
    writeJson(draftsFile(), out, 0o600);
  } catch {
    /* a failed draft write never interrupts typing */
  }
}
