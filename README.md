# FreeCode TUI

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An AI coding agent for the terminal, built on the same TUI framework as [FreeChat TUI](https://github.com/Mark44928/FreeChatTUI): every FreeChat gateway, direct-only providers, themes, MCP and chats, plus a coding harness that stays inside your workspace. The agent reads, searches, edits and writes files, runs commands and inspects git, with confirmation dialogs, plan mode and YOLO. Node 24 + [pi-tui](https://github.com/earendil-works/pi-tui), no build step.

## What the coding harness adds

- **Workspace tools** (TUI-only, confined to the project directory): `list_files`, `search_code`, `read_file` (line ranges), `edit_file` (exact, uniqueness-checked replacements), `write_file`, `git_status`, `git_diff`, `todo_write`, plus `run_command`, `web_search` and `fetch_url`. The general chat tools (weather, currency, time) are not exposed to the coding agent.
- **Visible agent activity**: every tool call becomes a transcript card with status, timing and a one-line result. `todo_write` renders a live checklist (`✓ done`, `◐ active`, `○ pending`) above the answer.
- **Coding screen**: the welcome screen shows the workspace root, git branch and dirty state, the detected test command and the rules file. The status bar shows permission modes, live activity and elapsed time. The command palette leads with plan, test, review, init, git, diff, changes, rewind, terminal and doctor.
- **Repo awareness**: the system prompt is seeded with the workspace root, top-level entries, git branch and dirty state, working-tree changes, and your `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `FREECODE.md`. The header shows the git branch and a `*` when the tree is dirty.
- **Permission modes**: `plan` (read-only: mutating tools are hidden and refused), `auto-approve edits` (file writes without dialogs; commands still ask) and `YOLO` (everything auto-approved, red badge in the header). Safe read-only commands (`ls`, `cat`, `pwd`, `grep`/`rg`, `git status/diff/log/show`, version checks) auto-run by default; everything else asks with a diff or command preview. Turn the safe list off with `/safe off`.
- **Workspace commands**: `/pwd`, `/cd <path>` (switches roots), `/status`, `/diff`, `/plan on|off`, `/autoedit on|off`, `/yolo on|off`.
- **Setup, review and recovery**: `/init` writes a workspace-aware `AGENTS.md`; `/test` detects and runs the project's test command; `/review` and `/security-review` ask the model for prioritized diff reviews; `/doctor` checks Node, git, workspace, model, MCP and permissions; `/stats` and `/context` show session, token, tool and mode details; `/compact [focus]` merges older turns plus the previous summary into one handoff (token-budgeted tail, always split on a user turn; auto when context fills); `/rewind` restores the last file edit/write and `/changes` lists the session's agent file changes. Rewind tracks agent edits, not shell effects.
- **Sub-agents**: a `subagent(task)` tool delegates a self-contained read-only investigation (exploring files, reviewing a diff, research) to a fresh child context and returns only a summary. The child sees only read-only workspace/web tools, so parallel sub-agents cannot collide on edits or run commands. The main agent keeps editing and testing.
- **Memory and context**: `@path` in a message attaches a workspace file; `/remember <text>` appends `.freecode/memory.md`, and `/memory` shows or clears it; that memory is injected into every turn alongside `AGENTS.md`. `/commit [message]` commits already-staged changes with a confirmation dialog.
- **Real PTY terminal**: `/term [command]` or `!command` opens a tmux-backed pseudo-terminal in the workspace. Full-screen apps, prompts and passwords work; type freely, `Ctrl+Q` detaches and `/term` reattaches, `/term kill` ends it. There is no native `node-pty` build, so nothing has to compile on Termux.
- **Everything else from FreeChat TUI**: free-model-first runtime model discovery (no hardcoded model ids), live-preview themes (41 palettes incl. the web's), Powerline segment bars with selectable styles and right caps, ASCII banner toggle, Nerd Font icons toggle, streaming with reasoning display, per-chat instructions, personas, attachments (text/images/PDF), exported/importable chats, GitHub MCP and Wolfram MCP, custom OpenAI-compatible endpoints.

## Usage

```sh
cd ~/repos/FreeCodeTUI
npm install
node bin/freecode-tui          # or: make start
# or install it as a command on PATH (copies the app under
# ~/.local/lib/freecode-tui or $PREFIX/lib/freecode-tui; safe to delete the checkout after):
bash install.sh
freecode-tui                   # then run it from any directory (or cd into a repo first)
```

Run it from your project directory. That directory is the workspace. Point it elsewhere with `FREECODE_TUI_ROOT=/path/to/repo` or `/cd <path>` in the TUI.

```text
freecode-tui                   start the coding TUI
freecode-tui --repl            line-based REPL mode (plain stdin/stdout)
freecode-tui --list-gateways   show every gateway and whether it needs a key
freecode-tui --list-models     fetch live catalogs and print free models
freecode-tui --version
freecode-tui --help
```

### REPL mode

`freecode-tui --repl` runs the same sessions, keys, model catalogs, workspace
tools and streaming without the full-screen TUI — one line per prompt over
plain stdin/stdout. It keeps the TUI look: the active theme and icons, figlet
banner with model and workspace/git status, styled prompt, live thinking
spinner, thought summary, tool activity/result lines, source chips, boxed
error cards and colored command tables (piped output stays plain). Commands:
`/models`, `/model <gate|n>`, `/effort`, `/key <gateway> <key>`, `/new`,
`/chats`, `/switch`, `/clear`, `/tools`, `/prompts`, `/prompt`, `/refresh`,
`/pwd`, `/cd <path>`, `/status`, `/plan`, `/autoedit`, `/yolo`, `/changes`,
`/rewind`, `/help`, `/exit`. Ctrl+C stops a streaming reply (press twice when
idle to exit). Mutating tool calls ask for approval on the next input line
(`y`/`n`).

Saved prompts live in the config (`prompts`, up to 50, deduped by body).
`/prompt save <name>` stores the composer text, `/prompts` opens a searchable
picker (or `/prompt <n|name>` loads one straight into the composer), and
`/prompt rm <name>` deletes it. In REPL mode `/prompt save <name>` saves the
last prompt sent and `/prompt <n|name>` sends it. The command palette also
offers "Prompt library…" and "Save composer as prompt…".

## Keys

Set them in-app (`Ctrl+S → API keys`, or `/key <gateway> <key>`) or via env vars. Keys are stored in `~/.config/freecode-tui/config.json` (0600), sent only to their gateway, never to logs or exports. No key is required to run: keyless gateways (kilo, freeai, blockrun, …) work out of the box, free models are listed first, and a free model is auto-picked on first launch.

| Env var | For |
|---|---|
| `NVIDIA_API_KEY` | NVIDIA NIM direct |
| `SAMBANOVA_API_KEY` | SambaNova direct |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | Google |
| `OPENROUTER_API_KEY` | OpenRouter |
| `REQUESTY_API_KEY` | Requesty |
| `HANZO_API_KEY` | Hanzo |
| `AGNES_API_KEY` | Agnes |
| `MEGANOVA_API_KEY` | MegaNova |
| `COHERE_API_KEY` | Cohere |
| `AETHERCOMPUTEE_API_KEY` / `AETHER_API_KEY` | AetherComputee |
| `SYNAP_API_KEY` / `SYNAP402_API_KEY` | Synap |
| `VAAYA_API_KEY` | Vaaya |
| `DL_API_KEY` / `DLNEW_API_KEY` | dl.new |
| `SANDBASE_API_KEY` | Sandbase |
| `ZAI_API_KEY` / `Z_AI_API_KEY` | Z.AI |
| `FREECODE_CUSTOM_KEY` | Custom endpoint |
| `FREECODE_GITHUB_TOKEN` | GitHub MCP (`gh_*` tools, read-only by default) |

(`FREECHAT_CUSTOM_KEY` / `FREECHAT_GITHUB_TOKEN` still work as fallbacks.)

## The coding harness

- `list_files(path?, max_depth?, limit?)`: discover structure (skips `.git`, `node_modules`, …).
- `search_code(query, path?, glob?, regex?, case_sensitive?)`: grep-style search with file/line hits.
- `read_file(path, start_line?, end_line?)`: read UTF-8 files with line metadata, output capped.
- `edit_file(path, old_string, new_string, replace_all?)`: exact replacements; ambiguous matches are refused.
- `write_file(path, content)`: create or overwrite, parents created; diff preview before write.
- `run_command(command, cwd?, timeout_ms?)`: non-interactive shell; read-only commands auto-run, mutations ask, 15s cap, output capped.
- `git_status()` / `git_diff(path?, staged?)`: branch, upstream, changes, recent commits, diffs.

Every mutating call asks first with a preview (command line or edit diff). `n`/`Esc` cancels and the model sees the cancellation. Paths outside the workspace root are always refused.

## Themes

`Ctrl+T` opens a live-preview picker: arrowing through the list re-themes the whole UI instantly, `Enter` applies, `Esc` reverts. `mono-light` is the ported web stylesheet palette; the other 40 are terminal-native variants (gruvbox, catppuccin, tokyo-night, solarized, ayu, kanagawa, everforest, rose-pine, one-dark and friends). Powerline separators have their own styles (`flat`, `angled`, `round`, `slant`, `slant-alt`, `flame`, `pixel`) and an independently selectable right cap.

**Timed themes**: `Ctrl+S` → **Timed themes** opens a schedule editor. Switch auto themes on, drop in a preset (Day & night, Classic, Detailed) or hand-edit the bands, each a start hour and a theme, adding, removing and live-previewing them (`f` flips band times between 12-hour and 24-hour). The palette then follows the clock (dark at night, light in the morning); a manual pick holds until the next band.

## Storage

| Path | What |
|---|---|
| `~/.config/freecode-tui/config.json` | keys, settings, custom endpoint (0600) |
| `~/.local/share/freecode-tui/chats.json` | saved chats (never secret ones) |
| `~/.local/share/freecode-tui/drafts.json` | per-chat drafts |
| `~/.cache/freecode-tui/` | models.dev index + gateway catalogs |

Override with `FREECODE_TUI_CONFIG`, `FREECODE_TUI_DATA`, `FREECODE_TUI_CACHE`, or `FREECODE_TUI_ROOT` (workspace).

## Requirements

- Termux / Android or any Linux with **Node 24+** (`pkg install nodejs` on Termux)
- **tmux** for the PTY terminal: `pkg install tmux`
- Optional: a Nerd Font for the icons (toggle them off in `Settings → Icons` if your font lacks them)
- Optional: GitHub PAT for the GitHub MCP tools; Wolfram Alpha key never needed (keyless MCP)

## Development

```sh
make check   # lint (node --check every file, bash -n scripts) + the whole test suite + install check
make test    # node tests/test_core.mjs + tests/test_install.sh
make start   # run the TUI
```

Plain Node, no framework: `tests/test_core.mjs` mocks `fetch` and a fake terminal to cover core, catalog, store, chat, components, the app logic and the coding tools. Keep it framework-free.

## Related

- [FreeChat](https://github.com/Mark44928/FreeChat): the no-login web app
- [FreeChatTUI](https://github.com/Mark44928/FreeChatTUI): the terminal chat client this is based on
- [OhMyTux](https://github.com/Mark44928/OhMyTux): pipe anything to Tux, get roasted

## Star History

<a href="https://www.star-history.com/?repos=Mark44928%2FFreeCodeTUI&type=area&date=latest&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Mark44928/FreeCodeTUI&type=area&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Mark44928/FreeCodeTUI&type=area&theme=light" />
    <img width="100%" src="https://api.star-history.com/svg?repos=Mark44928/FreeCodeTUI&type=area" alt="Star history" />
  </picture>
</a>

## License

MIT
