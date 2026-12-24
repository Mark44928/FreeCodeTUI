# AGENTS.md — FreeCodeTUI

## What this is

**FreeChat's coding sibling — an AI coding agent in the terminal**, built on the
FreeChat TUI framework: every FreeChat gateway, direct-only providers, themes,
chats, MCP and settings, plus a workspace-aware coding harness. Node 24 +
[`@earendil-works/pi-tui`](https://github.com/earendil-works/pi-tui), no build
step. Run: `node bin/freecode-tui` (or `make start`). Gate: `make check`.

## Invariants

- **No hardcoded model ids, ever.** Model lists come from each gateway's
  `/models` plus the models.dev index, at runtime. Free rows only where a
  gateway exposes them; `Settings → Show paid models` lifts the filter; the
  picker hides keyed providers with no key set by default.
- **No CORS relays.** A terminal is not a browser: every gateway is called
  directly. Never add proxy URLs back.
- **Coding-first tools.** `core.TOOLS` is code/search/edit/git/plan plus
  `run_command`, `web_search`, `fetch_url`. FreeChat's weather/currency/time
  tools live in `core.GENERAL_TOOLS` and must stay out of the coding tool list
  unless a feature explicitly re-enables them.
- **The transcript must show the work.** Every tool call is stored as
  `assistant.toolCalls` (`name`, `detail`, `status`, `ms`, `summary`); the app
  updates it from `onTool`/`onToolResult`, and `MessageView` renders the cards.
  `todo_write` results also become `assistant.plan` and render as a checklist.
- **Welcome/status are coding dashboards**, not chat chrome: `WelcomeView`
  gets `getWorkspace()` (`workspaceSummary`) for root/git/test/rules, and the
  status bar shows permission modes plus live activity/elapsed while
  `streaming` (`workTimer` repaints every 500 ms). Keep palette actions
  coding-first.
- **Keys never leave the machine they belong to.** Stored in
  `~/.config/freecode-tui/config.json` (0600) or env vars, sent only to that
  gateway. The GitHub MCP token goes only to `api.githubcopilot.com`.
- **Secret chats never hit disk.** `store.saveChats` filters them; drafts for
  secret chats stay in memory.
- **Workspace boundary is absolute.** `resolveInWorkspace` in
  `src/workspace.js` refuses any path outside the workspace root (absolute or
  `..`). The coding tools must never gain an escape hatch; `run_command` is a
  separate, approval-gated tool with its own cwd rules.
- **Mutating tools always ask.** `edit_file`, `write_file` and `run_command`
  route through `src/approval.js`. Safe read-only commands auto-run through
  `src/safe-command.js` only when the allowlist and no-shell-metacharacter
  checks pass; `safeCommands` can turn that off. Only `plan` (block),
  `autoEdits` (edits) and `yolo` (everything) may skip more, and the header or
  status bar shows those modes.
- **Repo context is additive.** `workspaceContext()` is appended after the
  persona/custom instructions and can never override them.
- **FreeChat web/TUI stay the reference for look and feel.** Theme tokens in
  `src/theme.js` are copied from FreeChat's `css/styles.css`; the vendored
  `core.js`/`chat.js`/MCP files diverge on purpose (direct gateways,
  generation parameters, coding tools) — port web fixes deliberately.

## Layout

| File | Role |
|---|---|
| `src/app.js` | App class: layout, keybindings, overlays, send/regenerate/failover, slash commands, permission modes, approval dialogs |
| `src/components.js` | pi-tui components: `MessageView`, `LineView`, `SearchPicker`, dialogs (incl. `InfoDialog`), `Panel`, `ChatSidebar`, `WelcomeView` |
| `src/theme.js` | palette tokens + role functions (`T.*`) + component themes + icon/powerline toggles |
| `src/icons.js`, `src/powerline.js` | Nerd Font glyph map; Powerline separator styles (`POWERLINE_STYLES`, right-cap independent) |
| `src/highlight.js` | code-block syntax highlighting (highlight.js tokens → ANSI) |
| `src/catalog.js` | gateway catalog fetch/cache, models.dev index, `visibleModels`, `pickBest` |
| `src/store.js` | config/chats/drafts persistence, env key mapping (`FREECODE_TUI_*`) |
| `src/core.js` | gateways, coding-focused tools, system prompt, export/import |
| `src/chat.js` | streaming client, error taxonomy, tool loop, onTool/onToolResult callbacks, narration nudges, tool summaries |
| `src/code-tools.js` | coding tools: read/list/search/edit/write/git; workspace-confined, approval-gated; in-memory change history for `/rewind` |
| `src/workspace.js` | workspace root, path resolution, git summary (cached), repo context injection, test detection, `/init` template, persistent memory, compaction splitting |
| `src/approval.js` | shared tool-approval gate (`setApprovalHook` / `requestApproval`) |
| `src/run-command.js` | `run_command` tool: shell execution, cwd validation, timeout, output cap |
| `src/safe-command.js` | conservative read-only command allowlist for no-confirm execution |
| `src/terminal.js` | tmux-backed real PTY sessions: create, capture screen, send keys/text, resize, kill |
| `src/mcp.js`, `src/github-mcp.js`, `src/wolfram-mcp.js` | MCP transport + clients |
| `src/suggestions.js` | coding starter prompts (rolled per empty chat) |
| `tests/test_core.mjs` | the whole suite; plain node, mocked fetch, fake terminal, no framework |
| `tests/test_install.sh` | install smoke test: install from a temp checkout, delete it, run `freecode-tui --version` |

## Gotchas

- **pi-tui renders every line ≤ width.** Custom components must truncate or
  pad; `Panel` wraps dialogs in a full-width background Box.
- **Overlays are `Panel(child)`**; input, focus and `capturesViewportInput`
  are forwarded by `Panel`. If an overlay stops taking keys, check forwarding.
- **Theme changes mutate `T`**; after `applyTheme`, call `invalidateAll()`.
- **`store.saveChats` takes the whole chats array** and drops secret chats;
  never write chats with your own `fs.writeFileSync`.
- **Tests set `FREECODE_TUI_*` env dirs AND `FREECODE_TUI_ROOT` to temp paths**
  before importing the app (the root is a temp workspace with `AGENTS.md` and
  `src/math.js`), and clear provider env keys for App-level tests. Keep that
  pattern when adding tests.
- **`gitSummary()` is cached ~2s** for header renders; tool-level git calls go
  through `runGit` directly.
- **Approval hook signature**: `{kind: "command"|"edit"|"write", ...}`. Tests
  install hooks via `setApprovalHook` from `src/approval.js` and must reset
  with `setApprovalHook(null)`.
- **`/rewind` is file-only**: `code-tools.js` records the last 50 successful
  `edit_file`/`write_file` changes in memory (root + before/after). It never
  reverts shell effects or conversation; `/cd` clears the history.
- **The PTY terminal is tmux-backed** (`src/terminal.js`), not node-pty (no
  native build on Termux). `TerminalPane` renders `capture-pane` and forwards
  keys via `send-keys`; `Ctrl+Q` detaches without killing the session, `/term
  kill` or quitting the app kills it. tmux is optional at runtime; fail with a
  clear `pkg install tmux` message.
- Node test files import `@earendil-works/pi-tui` for `visibleWidth`;
  `node tests/test_core.mjs` must stay framework-free.

## Commands

```sh
make check   # node --check every source + test suite + install smoke test
make test    # tests/test_core.mjs + tests/test_install.sh
make start   # run the coding TUI
```
