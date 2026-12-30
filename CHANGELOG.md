# Changelog

All notable changes to FreeCode TUI are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [0.4.0] - 2026-12-30

### Added
- `subagent(task)` tool: delegates a self-contained read-only investigation to
  an isolated child context (read/search/git/web tools only) and returns a
  concise summary; no recursion, no mutating tools in the child.
- Six more themes: `kanagawa`, `everforest`, `catppuccin-frappe`,
  `ayu-mirage`, `rose-pine-moon`, `github-light` (41 total).

### Changed
- Compaction: `/compact [focus]` weights a user focus, merges the previous
  summary instead of stacking it, describes tool calls, and keeps a
  token-budgeted tail that starts on a user turn.

## [0.3.0] - 2026-12-30

### Added
- Prompt library: saved reusable prompts in the config (`prompts`, up to 50,
  deduped, validated on load). `/prompt save <name>` stores the composer text,
  `/prompts` opens a searchable picker, `/prompt <n|name>` loads one into the
  composer, and `/prompt rm <name>` deletes it. Palette actions: "Prompt
  library…" and "Save composer as prompt…".
- REPL parity: `/prompts`, `/prompt save <name>` (saves the last prompt sent),
  `/prompt <n|name>` (sends the saved prompt), `/prompt rm <name>`.

## [0.2.0] - 2026-12-27 ("Overhaul")

### Added
- In-session find (`Ctrl+F` / `/find`) over the current session's messages,
  with a read-only `MessagePeek` overlay to view matches.
- `/copy [last|user|N]` and palette actions to copy a message to the system
  clipboard (Termux, macOS, Wayland, X11 helpers, in that order).
- Prompt history: Up/Down in the composer recalls previously sent prompts.
- Cloudflare Workers AI gateway (keyed `account_id:token`, free Text
  Generation models only).

## [0.1.0] - 2026-12-24

First release.

### Added

- Workspace-aware coding agent built on the FreeChat TUI framework: every
  gateway, direct providers, themes, chats, MCP and settings, plus a coding
  harness.
- Local coding tools, confined to the workspace root: `list_files`,
  `search_code`, `read_file`, `edit_file` (exact, uniqueness-checked),
  `write_file`, `git_status`, `git_diff`, `todo_write`, plus `run_command`,
  `web_search` and `fetch_url`.
- Repo context in every system prompt: workspace root, top-level entries, git
  branch/dirty state, working-tree changes, and `AGENTS.md` / `CLAUDE.md` /
  `GEMINI.md` / `FREECODE.md`.
- Permission modes with diff previews: plan mode (read-only), auto-approve
  edits, YOLO (all auto-approved, header badge). Safe read-only commands
  auto-run by default through a conservative allowlist; everything else asks
  first. `/safe on|off` and a settings row control it.
- Coding tool set: read/list/search/edit/write/git/`todo_write`, `run_command`,
  `web_search`, `fetch_url`. General FreeChat chat tools are exported separately
  (`GENERAL_TOOLS`) and are left out of the coding agent's tool list.
- Visible agent activity: each tool call is a transcript card with status,
  duration and a one-line result; `todo_write` renders a live plan checklist
  above the answer.
- Coding-oriented screen: the welcome screen shows workspace/git/test/rules, the
  status bar shows mode chips plus live activity and elapsed time, the palette is
  reordered around coding actions, and user-facing language says sessions rather
  than chats.
- Workspace commands: `/pwd`, `/cd`, `/status`, `/diff`, `/plan`,
  `/autoedit`, `/yolo`; git branch + dirty marker in the header.
- Context/memory: `@path` attaches workspace files, `/remember` appends
  `.freecode/memory.md`, `/memory` shows/clears it, `/compact` summarizes older
  turns and can run automatically when context fills, and `/commit [message]`
  commits already-staged changes after confirmation.
- Ship/recover commands: `/init`, `/test`, `/review`, `/security-review`,
  `/doctor`, `/stats`, `/context`, `/rewind`, `/changes`.
- Real PTY terminal panel: `/term [command]` or `!command` opens a tmux-backed
  pseudo-terminal in the workspace, with keyboard forwarding, live screen
  capture, `Ctrl+Q` detach/reattach, and `/term kill`. No native node-pty build.
- Self-contained `install.sh` (copies the app to `$PREFIX/lib/freecode-tui`;
  deleting the checkout afterwards is safe) and an install smoke test.
- 241 checks + install test in `make check`.

### Carried over from FreeChat TUI 0.1.0

- Free-model-first runtime model discovery (no hardcoded model ids), free
  model auto-picked on first launch, keyless gateways work out of the box.
- Direct provider connections (no CORS relays), NVIDIA NIM / SambaNova /
  custom OpenAI-compatible endpoint.
- Streaming with reasoning display, failover, per-chat and global custom
  instructions, personas, generation parameters, attachments, chat export/import.
- 31 themes with live-preview picker, Powerline segment bars (styles + right
  caps), ASCII banner, Nerd Font icons, sidebar, command palette, search.
- GitHub MCP (PAT, read-only default) and Wolfram MCP (keyless), Exa/Tavily
  search ladder. Weather/air-quality/currency/time tools exist in core as
  `GENERAL_TOOLS` but stay out of the coding tool list.
