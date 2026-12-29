# Contributing to FreeCodeTUI

Ground rules and setup for working on FreeCodeTUI.

## Ground rules

1. **No hardcoded model ids, ever.** Model lists come from each gateway's own
   `/models` plus the models.dev index, at runtime, and the free/paid flag from
   each gateway's own signal. Availability churns, so discover models at runtime
   and never pin them.
2. **Free models first, the rest still reachable.** The picker lists free models
   where a gateway exposes them, and the full catalog for bring-your-own-key
   gateways (NVIDIA NIM, SambaNova, Custom). "Show paid models" lifts the
   filter.
3. **No CORS relays.** A terminal is not a browser: every gateway is called
   directly. Never add proxy URLs back.
4. **Keys never leave the machine.** Stored in `~/.config/freecode-tui` (0600)
   or env vars and sent only to that gateway. The GitHub MCP token goes only to
   `api.githubcopilot.com`.
5. **Keep the workspace boundary.** Coding tools resolve paths through
   `resolveInWorkspace`; never let a tool read or write outside the root.
6. **Mutations ask first.** `edit_file`, `write_file` and `run_command` go
   through `src/approval.js`. Plan mode, auto-approve edits and YOLO are the
   only bypasses, and they are explicit settings shown in the header.
7. **Keep the dependency footprint tiny.** `@earendil-works/pi-tui` and
   highlight.js. If a feature needs a heavy new package, it probably belongs in
   the web app, not here.
8. **Mirror FreeChat's look and feel.** Theme tokens, layout, and behavior (open
   on a blank composer, never restore the last chat) follow FreeChat web/TUI.

## Getting started

1. `npm install`, then `node bin/freecode-tui` (or `make start`) from a repo you
   want to use as the workspace.
2. `make check` lints every source file, then runs `tests/test_core.mjs` and the
   install smoke test. All of it must pass.
3. `node tests/test_core.mjs` runs the main suite on its own.

## Pull requests

- One feature/fix per PR; keep the diff focused.
- Gateway, catalog or coding-tool changes need tests first.
- Commit style: short imperative subject (`fix: ...`, `feat: ...`, `docs: ...`).

## Reporting issues

Open an issue with your gateway/model, the command you ran, `node --version`,
and whether the gateway was reachable. Never paste secrets or API keys.
