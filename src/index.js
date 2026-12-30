#!/data/data/com.termux/files/usr/bin/env node
import process from "node:process";
import { App } from "./app.js";
import { runRepl } from "./repl.js";
import * as core from "./core.js";
import * as store from "./store.js";
import * as catalog from "./catalog.js";

export const VERSION = "0.2.0";

const HELP = `FreeCode TUI ${VERSION} — FreeChat's coding sibling in the terminal,
with direct-only providers: NVIDIA NIM, SambaNova and any custom OpenAI-compatible endpoint.

Usage:
  freecode-tui                       start the coding TUI
  freecode-tui --repl                line-based REPL mode (no full-screen UI)
  freecode-tui --list-gateways       show every gateway and whether it needs a key
  freecode-tui --list-models [gw]    fetch live catalogs and print free models
  freecode-tui --list-models --all   include paid models (gateways without a free flag always show all)
  freecode-tui --version
  freecode-tui --help

Keys:
  Set in-app (Ctrl+S → API keys, or /key <gateway> <key>) or via environment:
  NVIDIA_API_KEY, SAMBANOVA_API_KEY, GEMINI_API_KEY, GROQ_API_KEY,
  OPENROUTER_API_KEY, REQUESTY_API_KEY, HANZO_API_KEY, AGNES_API_KEY,
  MEGANOVA_API_KEY, SANDBASE_API_KEY, ZAI_API_KEY, FREECODE_CUSTOM_KEY,
  FREECODE_GITHUB_TOKEN (GitHub MCP).

Workspace: run from a project directory, or set FREECODE_TUI_ROOT.
Config: ~/.config/freecode-tui/config.json (0600)
Chats:  ~/.local/share/freecode-tui/chats.json
Cache:  ~/.cache/freecode-tui/ (models.dev index + per-gateway catalogs)
`;

async function cli(argv) {
  const args = argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }
  if (args.includes("--list-gateways")) {
    for (const id of core.GATEWAY_ORDER) {
      const gw = core.GATEWAYS[id];
      if (!gw) continue;
      const key = gw.keyed ? (gw.optionalKey ? "key: optional" : "key: required") : "keyless";
      const cat = gw.keyed && gw.keylessCatalog ? " · keyless catalog" : "";
      console.log(`${id.padEnd(10)} ${gw.name.padEnd(18)} ${key}${cat} — ${gw.note || ""}`);
    }
    return;
  }
  if (args.includes("--list-models")) {
    const idx = args.indexOf("--list-models");
    const next = args[idx + 1] || "";
    const only = next && !next.startsWith("--") ? next.toLowerCase() : "";
    const cfg = store.loadConfig();
    const keys = store.effectiveKeys(cfg);
    const perGate = await catalog.loadModels({
      keys,
      custom: { base: cfg.custom.base, models: cfg.custom.models },
    });
    for (const id of core.GATEWAY_ORDER) {
      if (only && only !== id) continue;
      const gw = core.GATEWAYS[id];
      if (!gw) continue;
      const rows = perGate[id] || [];
      const shown = catalog.visibleModels(rows, { showPaid: args.includes("--all") });
      const freeCount = rows.filter((m) => m.free).length;
      const needs = core.needsKey(gw, keys[id]) ? " · needs key" : "";
      console.log(`\n${id} — ${gw.name} — ${shown.length} shown (${freeCount} free / ${rows.length} total)${needs}`);
      const limit = Number(process.env.FREECODE_TUI_LIST_LIMIT || 80);
      for (const m of shown.slice(0, limit)) {
        const tag = m.free ? "free" : "    ";
        const ctx = m.ctx ? `  [${m.ctx} ctx]` : "";
        const caps = m.caps && m.caps.length ? `  [${m.caps.join(",")}]` : "";
        console.log(`  ${tag} ${id}/${m.id}${ctx}${caps}`);
      }
      if (shown.length > limit) console.log(`  … ${shown.length - limit} more`);
    }
    return;
  }
  if (args.includes("--repl")) {
    await runRepl();
    return;
  }
  const app = new App();
  app.start();
}

cli(process.argv).catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
