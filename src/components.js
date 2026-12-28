// pi-tui components for FreeCode TUI: the transcript message view, header/status
// lines, and the overlay dialogs (search picker, input dialog, confirm dialog,
// multiline dialog, help, info).

import {
  Box,
  Container,
  Editor,
  Input,
  Markdown,
  SelectList,
  Text,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { T, editorTheme, markdownTheme, selectListTheme } from "./theme.js";
import { THEME_NAMES } from "./theme.js";
import * as timed from "./timed-themes.js";
import { keyToTmux } from "./terminal.js";

// Reasoning blocks are collapsed after this many visible lines; longer
// blocks show a "...(N more lines)" overflow line, matching Claude Code /
// Cursor / Codex collapsed-thought UX.
const THINK_MAX_LINES = 4;

// Wrap text to `width`, collapsing to at most `maxLines` visible lines.
// When `tail` is true (live streaming thinking), show the LAST maxLines lines
// with a leading overflow indicator so the newest line stays visible — it
// looks like work is happening. When `tail` is false (completed blocks), show
// the FIRST maxLines lines with a trailing overflow count.
function wrapTruncated(text, width, maxLines, tail = false) {
  const lines = wrapTextWithAnsi(String(text).trim(), width);
  if (lines.length <= maxLines) return lines;
  if (tail) return [`…(${lines.length - maxLines} more lines)`].concat(lines.slice(-maxLines));
  return lines.slice(0, maxLines).concat(`…(${lines.length - maxLines} more lines)`);
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function formatThinkMs(ms) {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${Math.max(1, s)}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

// GFM task lists render as literal "- [ ]" / "- [x]" in the terminal. Swap the
// markers for ballot-box glyphs so they read as checkboxes. Fenced code blocks
// are left untouched (a "[ ]" inside code is code, not a task).
export function transformTaskLists(markdown) {
  const lines = String(markdown ?? "").split("\n");
  let inFence = false;
  return lines
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(/^(\s*[-*+]\s+)\[([ xX])\]\s?/, (_m, pre, mark) =>
        pre + (mark.toLowerCase() === "x" ? "☑ " : "☐ ")
      );
    })
    .join("\n");
}

// Empty-chat onboarding: a friendly orientation plus a few rolled starter
// prompts, so a new (or reopened blank) chat is never an empty void.
// Big figlet wordmark shown on the welcome/new-chat screen (figlet -f small
// FreeCode); Settings -> ASCII banner turns it off. Narrow terminals get the
// text title instead so every line still fits.
export const BANNER = [
  " ___             ___         _    ",
  "| __| _ ___ ___ / __|___  __| |___",
  "| _| '_/ -_) -_) (__/ _ \\/ _` / -_)",
  "|_||_| \\___\\___|\\___\\___/\\__,_\\___|",
];
const BANNER_WIDTH = Math.max(...BANNER.map((l) => l.length));

export class WelcomeView {
  constructor(opts = {}) {
    this.getModelLabel = opts.getModelLabel || (() => "");
    this.getSuggestions = opts.getSuggestions || (() => []);
    this.getWorkspace = opts.getWorkspace || (() => null);
    this.fresh = opts.fresh !== false;
    this.showBanner = opts.showBanner !== false;
    this.cached = null;
    this.cachedWidth = 0;
  }
  setShowBanner(on) {
    if (on !== this.showBanner) {
      this.showBanner = on;
      this.cached = null;
    }
  }
  invalidate() {
    this.cached = null;
  }
  render(width) {
    if (this.cached && this.cachedWidth === width) return this.cached;
    const model = this.getModelLabel();
    const sugs = this.getSuggestions() || [];
    const rows = [];
    if (this.showBanner) {
      if (width >= BANNER_WIDTH) {
        for (const line of BANNER) rows.push(T.accent(line));
      } else {
        rows.push(T.iconGap("wordmark", T.accent) + T.bold(T.accent("FreeCode TUI")));
      }
      rows.push("");
    }
    if (this.fresh) {
      rows.push(T.ink("FreeChat's coding sibling — an AI coding agent in your terminal, no account, no tracking."));
      rows.push("");
      rows.push(model ? T.muted("Your model is ready: ") + T.accent(model) : T.muted("Picking a free model…"));
      rows.push("");
    }
    const ws = this.getWorkspace();
    if (ws && ws.root) {
      rows.push(T.bold("Workspace"));
      const repo = ws.branch ? T.muted("git:") + (ws.dirty ? T.warn(ws.branch + "*") : T.ok(ws.branch)) : T.muted("not a git repo");
      rows.push(truncateToWidth("  " + T.ink(ws.root) + T.muted(" · ") + repo, width));
      if (ws.test) rows.push(truncateToWidth("  " + T.muted("tests: ") + T.ink(ws.test), width));
      if (ws.rules) rows.push(truncateToWidth("  " + T.muted("rules: ") + T.ink(ws.rules), width));
      rows.push("");
    }
    rows.push(T.bold("Get started"));
    rows.push(T.muted("  Ask about this repo, paste an idea, or say what to fix"));
    rows.push(T.muted("  Ctrl+K model  ·  Ctrl+P commands  ·  Ctrl+O ideas  ·  /help"));
    if (sugs.length) {
      rows.push("");
      rows.push(T.bold("Starter prompts") + T.muted("   Ctrl+O to pick one, or just type"));
      for (const s of sugs) rows.push(T.muted("  · ") + T.ink(s.label));
    }
    const out = rows.map((l) => (visibleWidth(l) > width ? truncateToWidth(l, width) : l));
    this.cached = out;
    this.cachedWidth = width;
    return out;
  }
}

export class MessageView {
  constructor(msg, opts = {}) {
    this.msg = msg;
    this.modelLabel = opts.modelLabel || "";
    this.showReasoning = opts.showReasoning !== false;
    this.md = new Markdown("", 1, 0, markdownTheme(), undefined, { transform: transformTaskLists });
    this.lastContent = null;
    this.cached = null;
    this.cachedWidth = 0;
  }

  setModelLabel(label) {
    if (label !== this.modelLabel) {
      this.modelLabel = label;
      this.cached = null;
    }
  }

  setShowReasoning(on) {
    if (on !== this.showReasoning) {
      this.showReasoning = on;
      this.cached = null;
    }
  }

  refresh() {
    this.cached = null;
  }

  invalidate() {
    this.md.invalidate();
    this.cached = null;
  }

  // A chip like the web's attachment pills: icon + kind + name.
  chip(width, kind, name) {
    const icon = kind === "image" ? "image" : kind === "text" ? "fileText" : "file";
    const text = `  ${T.iconGap(icon, T.accent)}${T.ink(kind)} ${T.muted(name)}`;
    return truncateToWidth(text, width);
  }

  render(width) {
    if (this.cached && this.cachedWidth === width) return this.cached;
    const m = this.msg;
    const lines = [];
    const inner = Math.max(10, width - 2);
    const right = (s) => " ".repeat(Math.max(0, width - visibleWidth(s))) + s;

    if (m.role === "user") {
      // Web look: the user's turn is a right-aligned card on --user-card.
      const head =
        T.iconGap("user", T.user) +
        T.user("You") +
        (m.ts ? T.muted(" · " + fmtTime(m.ts)) : "");
      lines.push(right(head));

      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      const bodyLines = wrapTextWithAnsi(String(m.content || ""), Math.max(8, width - 8));
      const widest = bodyLines.reduce((w, l) => Math.max(w, visibleWidth(l)), 0);
      const cardW = Math.min(width - 2, Math.max(widest + 4, 12));
      const padRight = (s) => s + " ".repeat(Math.max(0, cardW - 2 - visibleWidth(s)));
      const pushCard = (text) => {
        const padded = padRight(text);
        const left = Math.max(0, width - cardW);
        lines.push(" ".repeat(left) + T.card(padded));
      };
      for (const a of atts) {
        pushCard(this.chip(cardW, a.kind, a.name).replace(/^ {2}/, "  "));
      }
      for (const l of bodyLines) pushCard("  " + l);
      if (!m.content && !atts.length) pushCard("  ");
      return this.finish(lines, width);
    }

    // ── assistant turn ──
    const bits = [];
    if (this.modelLabel) bits.push(this.modelLabel);
    if (m.ts) bits.push(fmtTime(m.ts));
    lines.push(
      T.iconGap("robot", T.assistant) +
        T.assistant("FreeCode") +
        (bits.length ? T.muted(" · " + bits.join(" · ")) : "")
    );

    if (this.showReasoning && !(Array.isArray(m.toolCalls) && m.toolCalls.length)) {
      const text = m.currentReasoning || m.reasoning || "";
      if (text && String(text).trim()) {
        const chevron = T.icon("chevron");
        const thinkLabel = m.streaming && !m.content ? "Thinking…" : "Thought";
        lines.push(T.inkSoft((chevron ? chevron + " " : "") + thinkLabel));
        for (const l of wrapTruncated(String(text).trim(), inner - 2, THINK_MAX_LINES, m.streaming && !m.content)) {
          lines.push(T.border("▏") + T.reasoning(l));
        }
        lines.push("");
      }
    }

    if (Array.isArray(m.plan) && m.plan.length) {
      lines.push(T.inkSoft("Updated Plan"));
      for (const item of m.plan) {
        const mark = item.status === "completed" ? "✓" : item.status === "in_progress" ? "→" : "•";
        const color = item.status === "completed" ? T.ok : item.status === "in_progress" ? T.accent : T.muted;
        lines.push(truncateToWidth("  " + color(mark) + " " + T.ink(item.content), width));
      }
      lines.push("");
    }

    if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
      let renderedLegacyReasoning = false;
      for (const call of m.toolCalls) {
        // Render the reasoning block that preceded this tool call.
        if (call.reasoning && String(call.reasoning).trim() && this.showReasoning) {
          const b = { text: call.reasoning, ms: call.reasoningMs || 0 };
          const thinkLabel = b.ms ? `Thought for ${formatThinkMs(b.ms)}` : "Thought";
          const chevron = T.icon("chevron");
          lines.push(T.inkSoft((chevron ? chevron + " " : "") + thinkLabel));
          for (const l of wrapTruncated(String(b.text).trim(), inner - 2, THINK_MAX_LINES)) {
            lines.push(T.border("▏") + T.reasoning(l));
          }
          lines.push("");
        } else if (!renderedLegacyReasoning && !call.reasoning && m.reasoning && String(m.reasoning).trim() && this.showReasoning && call === m.toolCalls[0]) {
          // Legacy: single reasoning string renders once before the first tool.
          const chevron = T.icon("chevron");
          lines.push(T.inkSoft((chevron ? chevron + " " : "") + "Thought"));
          for (const l of wrapTruncated(String(m.reasoning).trim(), inner - 2, THINK_MAX_LINES)) {
            lines.push(T.border("▏") + T.reasoning(l));
          }
          lines.push("");
          renderedLegacyReasoning = true;
        }
        const running = call.status === "running";
        const failed = call.status === "error";
        const bullet = running ? T.muted("▸") : failed ? T.err("▸") : T.ok("▸");
        const status = running ? T.muted("running…") : failed ? T.err("failed") : T.ok("done");
        const ms = call.ms ? T.muted(` · ${call.ms}ms`) : "";
        const detail = call.detail ? " " + T.muted(call.detail) : "";
        lines.push(
          truncateToWidth(
            "  " + bullet + " " + T.ink(call.name) + detail + "  " + status + ms,
            width
          )
        );
        if (call.summary) {
          lines.push(
            truncateToWidth(
              "  " + T.muted("└") + " " + (failed ? T.err(call.summary) : T.muted(call.summary)),
              width
            )
          );
        }
      }
      lines.push("");
    }

    // Trailing reasoning (final answer's thinking) if not already shown.
    if (this.showReasoning && m.currentReasoning && String(m.currentReasoning).trim()) {
      const chevron = T.icon("chevron");
      lines.push(T.inkSoft((chevron ? chevron + " " : "") + "Thought"));
      for (const l of wrapTruncated(String(m.currentReasoning).trim(), inner - 2, THINK_MAX_LINES, true)) {
        lines.push(T.border("▏") + T.reasoning(l));
      }
      lines.push("");
    }

    if (m.content) {
      if (this.lastContent !== m.content) {
        this.md.setText(m.content);
        this.lastContent = m.content;
      }
      const mdLines = this.md.render(width);
      for (const l of mdLines) lines.push(l);
      if (m.streaming) {
        // The web's streaming caret: a blinking block after the text.
        const caret = T.accent(T.icon("caret"));
        const last = lines.length ? lines[lines.length - 1] : "";
        if (last && visibleWidth(last) + visibleWidth(caret) <= width) {
          lines[lines.length - 1] = last + caret;
        } else {
          lines.push(caret);
        }
      }
    } else if (m.streaming) {
      lines.push(T.muted("  " + T.iconGap("bolt", T.accent) + "generating…"));
    }

    if (Array.isArray(m.attachments) && m.attachments.length) {
      for (const a of m.attachments) lines.push(this.chip(width, a.kind, a.name));
    }

    if (Array.isArray(m.sources) && m.sources.length) {
      lines.push("  " + T.iconGap("link", T.muted) + T.muted("SOURCES"));
      for (const s of m.sources) {
        const n = T.accent(`[${s.n}]`);
        const title = T.ink(s.title || s.url || "");
        const url = s.url && s.title ? T.muted(" — " + s.url) : "";
        lines.push(truncateToWidth("  " + n + " " + title + url, width));
      }
    }

    if (m.stopped) lines.push(T.warn("  " + T.iconGap("info", T.warn) + "stopped"));
    if (m.interrupted) lines.push(T.warn("  " + T.iconGap("info", T.warn) + "interrupted"));
    if (m.failed) {
      const body = [];
      body.push(T.err(T.iconGap("err", T.err) + "Error: ") + T.err(truncateToWidth(String(m.failMsg || "Request failed."), inner)));
      if (m.failKind === "context") {
        body.push(T.muted("  Context full — start a new chat or switch to a bigger-context model."));
      }
      body.push(T.muted("  /retry regenerates · /del removes this turn"));
      lines.push(...this.errorCard(body, width));
    }

    lines.push("");
    return this.finish(lines, width);
  }

  // Wrap a failed turn in its own err-colored bordered panel so an error can't
  // be mistaken for a reply ("warp the errors": distinct, unmissable card).
  errorCard(lines, width) {
    const innerW = Math.max(8, width - 4);
    const pad = (s) => s + " ".repeat(Math.max(0, innerW - visibleWidth(s)));
    const top = T.err("┌" + "─".repeat(innerW) + "┐");
    const bot = T.err("└" + "─".repeat(innerW) + "┘");
    const out = [top];
    for (const l of lines) out.push(T.err("│ " + pad(l) + " │"));
    out.push(bot);
    return out;
  }

  finish(lines, width) {
    const out = lines.map((l) => (visibleWidth(l) > width ? truncateToWidth(l, width) : l));
    this.cached = out;
    this.cachedWidth = width;
    return out;
  }
}

// One-line component whose text comes from a callback.
export class LineView {
  constructor(getLine) {
    this.getLine = getLine;
    this.cached = null;
    this.cachedWidth = 0;
  }
  invalidate() {
    this.cached = null;
  }
  render(width) {
    if (this.cached && this.cachedWidth === width) return this.cached;
    const line = truncateToWidth(String(this.getLine() || ""), width);
    this.cached = [line];
    this.cachedWidth = width;
    return this.cached;
  }
}

// ── Dialog plumbing ────────────────────────────────────────────────────────

function dialogTheme() {
  return {
    title: (s) => T.bold(T.accent(s)),
    hint: (s) => T.muted(s),
  };
}

// Searchable picker: an Input filter over a SelectList. Items are recomputed
// from the query via getItems(query), so chat full-text search and model
// fuzzy filtering both plug in here.
export class SearchPicker extends Container {
  constructor(opts) {
    super();
    this.opts = opts;
    this.maxVisible = opts.maxVisible || 10;
    this.query = "";
    this.baseTitle = opts.title || "";
    this.input = new Input({ placeholder: opts.placeholder || "Type to filter…" });
    this.title = new Text("", 1, 0);
    this.hint = new Text(dialogTheme().hint(opts.hint || "↑↓ choose · Enter select · Esc cancel"), 1, 0);
    this.list = null;
    this._focused = false;
    this.addChild(this.title);
    this.addChild(this.input);
    this._buildList();
    this.addChild(this.hint);
  }

  get focused() {
    return this._focused;
  }
  set focused(v) {
    this._focused = !!v;
    this.input.focused = !!v;
  }

  _buildList() {
    if (this.list) this.removeChild(this.list);
    const items = this.opts.getItems(this.query) || [];
    this.title.setText(dialogTheme().title(this.baseTitle) + " " + dialogTheme().hint(`(${items.length})`));
    this.list = new SelectList(items, this.maxVisible, selectListTheme(), this.opts.layout);
    this.list.onSelect = (item) => this.opts.onSelect?.(item);
    this.list.onCancel = () => this.opts.onCancel?.();
    if (this.opts.onHighlight) this.list.onSelectionChange = (item) => this.opts.onHighlight(item);
    // Keep the hint last: insert the list just before it.
    const hintIdx = this.children.indexOf(this.hint);
    if (hintIdx >= 0) {
      this.children.splice(hintIdx, 0, this.list);
      this.list.invalidate?.();
    } else {
      this.addChild(this.list);
    }
    this.invalidate();
  }

  handleInput(data) {
    if (matchesKey(data, "escape")) {
      this.opts.onCancel?.();
      return;
    }
    if (
      matchesKey(data, "up") ||
      matchesKey(data, "down") ||
      matchesKey(data, "pageup") ||
      matchesKey(data, "pagedown") ||
      matchesKey(data, "enter")
    ) {
      this.list.handleInput(data);
      return;
    }
    this.input.handleInput(data);
    const q = this.input.getValue();
    if (q !== this.query) {
      this.query = q;
      this._buildList();
    }
  }

  invalidate() {
    super.invalidate();
    this.title?.invalidate?.();
    this.hint?.invalidate?.();
  }
}

export class InputDialog extends Container {
  constructor(opts) {
    super();
    this.opts = opts;
    this.input = new Input({ placeholder: opts.placeholder || "" });
    if (opts.initial) this.input.setValue(opts.initial);
    this.input.onSubmit = (value) => opts.onSubmit?.(value);
    this.input.onEscape = () => opts.onCancel?.();
    this._focused = false;
    this.addChild(new Text(dialogTheme().title(opts.title || ""), 1, 0));
    this.addChild(this.input);
    this.addChild(new Text(dialogTheme().hint(opts.hint || "Enter save · Esc cancel"), 1, 0));
  }

  get focused() {
    return this._focused;
  }
  set focused(v) {
    this._focused = !!v;
    this.input.focused = !!v;
  }

  handleInput(data) {
    if (matchesKey(data, "escape")) {
      this.opts.onCancel?.();
      return;
    }
    this.input.handleInput(data);
  }
}

export class ConfirmDialog extends Container {
  constructor(opts) {
    super();
    this.opts = opts;
    this.addChild(new Text(dialogTheme().title(opts.title || "Confirm"), 1, 0));
    if (opts.body) this.addChild(new Text(String(opts.body), 1, 0));
    this.addChild(new Text(dialogTheme().hint("y / Enter confirm · n / Esc cancel"), 1, 0));
  }

  handleInput(data) {
    if (matchesKey(data, "enter") || data === "y" || data === "Y") {
      this.opts.onYes?.();
    } else if (matchesKey(data, "escape") || data === "n" || data === "N") {
      this.opts.onNo?.();
    }
  }

  invalidate() {}
}

// FireBurn: the "clear saved chats" send-off. Each saved chat title ignites in
// turn with a multi-phase fire simulation: flicker → engulf → char → ash.
// Uses a heat-diffusion-inspired character palette and color gradient
// (white-hot → yellow → orange → red → ember → ash) for realistic burn.
// Secret chats are never listed.
const FIRE_CHARS = [" ", ".", ":", "-", "=", "+", "*", "#", "%", "@"];
const FLAME_FRAMES = [
  [" ", "^", "~", "^", " "],
  ["~", "^", "*", "^", "~"],
  ["*", "%", "#", "%", "*"],
  ["#", "@", "#", "@", "#"],
];
const EMBER_CHARS = [".", "*", "'", "."];

export class FireBurn {
  constructor(tui, opts = {}) {
    this.tui = tui;
    this.opts = opts;
    this.titles = opts.titles || [];
    this.frame = 0;
    this.done = false;
    this.container = new Container();
    this.container.addChild(new Text(dialogTheme().title(opts.title || "Burning the saved chats…"), 1, 0));
    this.rows = this.titles.map((t) => {
      const row = new Text("", 1, 0);
      this.container.addChild(row);
      return row;
    });
    this.emberRow = new Text("", 1, 0);
    this.container.addChild(this.emberRow);
    this.container.addChild(new Text(dialogTheme().hint("flames consume every saved chat…"), 1, 0));
    this.timer = setInterval(() => this.tick(), 80);
    setTimeout(() => this.stop(), (opts.ms || 2400));
  }
  tick() {
    this.frame++;
    this.renderRows();
    this.renderEmbers();
    this.tui.requestRender();
  }
  renderRows() {
    this.titles.forEach((t, i) => {
      const ignite = i * 3;
      const f = this.frame - ignite;
      const row = this.rows[i];
      if (f <= 0) {
        row.setText("  " + t);
        return;
      }
      if (f < 4) {
        const flicker = FLAME_FRAMES[f % FLAME_FRAMES.length];
        const flameStr = flicker.join("");
        row.setText(T.warn(flameStr) + T.err(" " + t));
        return;
      }
      if (f < 12) {
        const heat = Math.min(9, Math.floor((f - 4) * 9 / 8));
        const width = Math.min(t.length, 40);
        let line = "";
        for (let c = 0; c < width; c++) {
          const jitter = (this.frame * 7 + c * 13 + i * 3) % 5;
          line += jitter < 2 ? FIRE_CHARS[9] : FIRE_CHARS[Math.min(9, heat + (jitter % 3))];
        }
        const colorFn = heat > 6 ? T.err : T.warn;
        row.setText("  " + colorFn(line));
        return;
      }
      if (f < 20) {
        const cool = Math.min(9, Math.floor((f - 12) * 9 / 8));
        const width = Math.min(t.length, 40);
        let line = "";
        for (let c = 0; c < width; c++) {
          const jitter = (this.frame * 11 + c * 7 + i * 5) % 6;
          if (jitter === 0 && cool < 5) line += "*";
          else if (jitter < 3) line += ".";
          else line += FIRE_CHARS[Math.max(0, 3 - cool + (jitter % 2))];
        }
        row.setText("  " + T.muted(line));
        return;
      }
      // Phase 4: ash
      row.setText(T.muted("  " + "~".repeat(Math.min(24, Math.max(1, t.length)))));
    });
  }
  renderEmbers() {
    if (this.frame < 4) { this.emberRow.setText(""); return; }
    const n = Math.min(20, Math.floor((this.frame - 4) * 1.5));
    let line = "";
    for (let e = 0; e < n; e++) {
      const x = (this.frame * 17 + e * 31) % 50;
      const ch = EMBER_CHARS[(this.frame + e) % EMBER_CHARS.length];
      line += x === Math.floor((this.frame * 3 + e * 7) % 50) ? ch : " ";
    }
    this.emberRow.setText(T.warn("  " + line.trimEnd()));
  }
  stop() {
    if (this.done) return;
    this.done = true;
    clearInterval(this.timer);
    this.opts.onDone?.();
  }
}

export class InfoDialog extends Container {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    const lines = String(opts.body || "").split("\n").slice(0, 80);
    this.addChild(new Text(dialogTheme().title(opts.title || "Info"), 1, 0));
    if (lines.length) this.addChild(new Text(lines.join("\n"), 1, 0));
    this.addChild(new Text(dialogTheme().hint("Enter / Esc close"), 1, 0));
  }
  handleInput(data) {
    if (matchesKey(data, "escape") || matchesKey(data, "enter")) this.opts.onClose?.();
  }
  invalidate() {}
}

// A real PTY panel backed by a tmux session. Keys go straight to the child;
// Ctrl+Q detaches (the session keeps running, /term reattaches).
export class TerminalPane {
  constructor(opts = {}) {
    this.session = opts.session;
    this.rows = Math.max(6, Math.floor(Number(opts.rows)) || 22);
    this.opts = opts;
    this.width = 0;
    this.cached = { text: "", alive: true };
    this.cachedAt = 0;
  }

  screen() {
    const now = Date.now();
    if (now - this.cachedAt < 80) return this.cached;
    try {
      this.cached = this.session.read();
    } catch {
      this.cached = { text: "", alive: false };
    }
    this.cachedAt = now;
    return this.cached;
  }

  render(width) {
    if (width !== this.width) {
      this.width = width;
      try {
        this.session.resize(width, this.rows);
      } catch {
        /* tmux may have exited */
      }
    }
    const scr = this.screen();
    const screen = scr.text ? scr.text.split("\n") : [];
    const room = Math.max(3, this.rows - 4);
    const body = screen.slice(-room);
    const lines = [
      T.iconGap("terminal", T.accent) +
        T.bold(T.accent("PTY terminal")) +
        T.muted(` · ${this.session.name}${scr.alive ? "" : " · exited"}`),
      T.muted("Type freely · Ctrl+Q detach · /term kill ends the session"),
      T.border("─".repeat(Math.max(0, width))),
      ...body,
    ];
    if (!scr.alive) lines.push(T.warn("Session ended. Ctrl+Q closes this panel."));
    while (lines.length < this.rows) lines.push("");
    return lines.slice(0, this.rows).map((l) => truncateToWidth(l, width));
  }

  handleInput(data) {
    if (matchesKey(data, "ctrl+q")) {
      this.opts.onClose?.();
      return;
    }
    const named = [
      "enter",
      "escape",
      "backspace",
      "tab",
      "shift+tab",
      "up",
      "down",
      "left",
      "right",
      "home",
      "end",
      "pageup",
      "pagedown",
      "delete",
      "insert",
      "space",
    ];
    for (const key of named) {
      if (matchesKey(data, key)) {
        this.session.key(key);
        this.cachedAt = 0;
        return;
      }
    }
    // F1–F12 arrive as multi-byte ESC sequences; tmux has no reliable named
    // key for them, so forward the raw bytes literally.
    for (let i = 1; i <= 12; i++) {
      if (matchesKey(data, `f${i}`)) {
        this.session.write(data);
        this.cachedAt = 0;
        return;
      }
    }
    const tmuxKey = keyToTmux(data);
    if (tmuxKey) {
      this.session.key(tmuxKey);
      this.cachedAt = 0;
      return;
    }
    if (data && !String(data).startsWith("\u001b")) {
      this.session.write(data);
      this.cachedAt = 0;
    }
  }

  invalidate() {
    this.cachedAt = 0;
  }
}

// Multiline dialog built on pi-tui's Editor (Shift+Enter for newlines,
// Enter submits).
export class EditorDialog {
  constructor(tui, opts) {
    this.opts = opts;
    this.editor = new Editor(tui, editorTheme());
    this.editor.onSubmit = (text) => opts.onSubmit?.(text);
    if (opts.initial) this.editor.setText(opts.initial);
    this._focused = false;
    // Title/hint are plain components wrapped by Container in the caller.
    this.container = new Container();
    this.container.addChild(new Text(dialogTheme().title(opts.title || ""), 0, 0));
    this.container.addChild(this.editor);
    this.container.addChild(new Text(dialogTheme().hint("Enter save · Shift+Enter newline · Esc cancel"), 0, 0));
  }

  get focused() {
    return this._focused;
  }
  set focused(v) {
    this._focused = !!v;
    this.editor.focused = !!v;
  }

  handleInput(data) {
    if (matchesKey(data, "escape")) {
      this.opts.onCancel?.();
      return;
    }
    this.editor.handleInput(data);
  }

  render(width) {
    return this.container.render(width);
  }

  invalidate() {
    this.container.invalidate();
  }
}

export class HelpDialog extends Container {
  constructor(onClose) {
    super();
    this.onClose = onClose;
    const row = (icon, key, desc) => `  ${T.iconGap(icon, T.accent)}${T.bold(key.padEnd(16))}${T.muted(desc)}`;
    this.addChild(
      new Text(
        [
          T.iconGap("wordmark", T.accent) + T.bold(T.accent("FreeCode TUI")) + T.muted(" — coding agent keys & commands"),
          "",
          row("terminal", "Enter", "send (Shift+Enter newline)"),
          row("cube", "Ctrl+K", "model picker (free models by default)"),
          row("comments", "Ctrl+L", "sessions picker (full-text search)"),
          row("search", "Ctrl+F", "find in this session"),
          row("comments", "Ctrl+B", "toggle the session sidebar"),
          row("bulb", "Ctrl+O", "starter prompts (ready-made questions)"),
          row("terminal", "Ctrl+P", "command palette"),
          row("bolt", "Ctrl+E", "reasoning effort"),
          row("cog", "Ctrl+S", "settings (keys, icons, powerline, GitHub MCP, instructions)"),
          row("paint", "Ctrl+T", "choose theme (live preview)"),
          row("refresh", "Ctrl+R", "regenerate last reply"),
          row("power", "Ctrl+C", "stop streaming, or quit when idle"),
          row("undo", "Esc", "stop streaming"),
          row("search", "PgUp / PgDn", "scroll transcript"),
          "",
          T.iconGap("branch", T.accent) + T.bold("Slash commands"),
          T.muted("  /new /temp /chats /models /settings /key <gateway> <key> /persona <id> /stats"),
          T.muted("  /ideas  pick a starter prompt  ·  /attach <path>  attach a file"),
          T.muted("  /detach  /effort <level>  /export md|json|txt [path]  /import <path>"),
          T.muted("  /fork  /rename <title>  /pin  /retry  /edit  /del  /clear  /undo"),
          T.muted("  /copy [last|user|N]  copy a message  ·  /find  search this session"),
          T.muted("  /clearall  delete every saved chat (secret chats stay)"),
          T.muted("  /pwd  /cd <path>  /status  /diff  /plan on|off  /autoedit on|off"),
          T.muted("  /init  create AGENTS.md  ·  /test  run tests  ·  /review  review the diff"),
          T.muted("  /term [cmd]  PTY terminal (Ctrl+Q detach)  ·  !cmd  opens a terminal too"),
          T.muted("  /security-review  security pass  ·  /doctor  setup check  ·  /context  context + tools"),
          T.muted("  /stats  session stats  ·  /rewind  undo the last agent edit  ·  /changes  list edits"),
          T.muted("  /remember  save memory  ·  /compact  summarize older turns  ·  /commit  commit staged"),
          T.muted("  /reasoning  /icons on|off  /powerline on|off|<style>  /yolo on|off  /safe on|off"),
          T.muted("  /theme <name> (" + THEME_HINT() + ")  /refresh  /help  /quit"),
        ].join("\n"),
        1,
        0
      )
    );
  }

  handleInput(data) {
    if (matchesKey(data, "escape") || matchesKey(data, "enter")) this.onClose?.();
  }

  invalidate() {}
}

function THEME_HINT() {
  return THEME_NAMES.join(" | ");
}

// MessagePeek — read-only full message viewer used by in-chat find. Esc or
// Enter closes it back to the transcript.
export class MessagePeek extends Container {
  constructor(msg, onClose) {
    super();
    this.onClose = onClose;
    this.view = new MessageView(msg, {});
    this.hint = new Text(T.muted("Esc or Enter closes"), 1, 0);
    this.addChild(this.view);
    this.addChild(this.hint);
  }
  get focused() {
    return true;
  }
  set focused(_v) {}
  handleInput(data) {
    if (matchesKey(data, "escape") || matchesKey(data, "enter") || data === "q") this.onClose?.();
  }
  invalidate() {
    this.view.invalidate();
    this.hint.invalidate?.();
    super.invalidate();
  }
}

// Panel wraps a dialog in a padded, full-width background Box so the
// overlay never lets transcript text bleed through on the sides. It forwards
// focus, input, mouse and viewport-capture flags to the wrapped component.
export class Panel {
  constructor(child) {
    this.child = child;
    this.box = new Box(1, 1, (text) => T.panelBg(text));
    this.box.addChild(child);
  }
  get focused() {
    return !!this.child.focused;
  }
  set focused(v) {
    this.child.focused = !!v;
  }
  get capturesViewportInput() {
    return !!this.child.capturesViewportInput;
  }
  render(width) {
    return this.box.render(width);
  }
  handleInput(data) {
    this.child.handleInput?.(data);
  }
  handleMouse(event) {
    return this.box.handleMouse?.(event);
  }
  invalidate() {
    this.box.invalidate();
  }
}

// Persistent left sidebar mirroring the web app's session list: a "New session"
// row, the saved sessions (pinned first, then recent), and a "Settings" row. Typing
// filters by title/message (via matchFn); Up/Down move, Enter activates,
// Esc closes. The App owns the data and decides what each row does.
export class ChatSidebar {
  constructor(opts = {}) {
    this.opts = opts;
    this.items = [];
    this.matchFn = opts.matchFn || (() => true);
    this.hasDraft = opts.hasDraft || (() => false);
    this.query = "";
    this.index = 0;
    this.height = 24;
    this._focused = false;
    this.cached = null;
    this.cachedWidth = 0;
    this.cachedHeight = 0;
  }

  setItems(items) {
    const list = Array.isArray(items) ? items : [];
    const sig =
      list
        .map((c) => `${c.id}:${c.updated || 0}:${c.pinned ? 1 : 0}:${this.hasDraft(c.id) ? 1 : 0}`)
        .join("|") + "|" + this.query;
    if (sig === this._sig) return;
    this._sig = sig;
    this.items = list;
    this.clamp();
    this.cached = null;
  }
  setHeight(h) {
    const n = Math.max(3, h | 0);
    if (n !== this.height) {
      this.height = n;
      this.cached = null;
    }
  }
  setQuery(q) {
    this.query = String(q || "");
    this.index = 0;
    this.cached = null;
  }
  get focused() {
    return this._focused;
  }
  set focused(v) {
    this._focused = !!v;
    this.cached = null;
  }
  get capturesViewportInput() {
    return this._focused;
  }
  invalidate() {
    this.cached = null;
  }

  visible() {
    const q = this.query.trim().toLowerCase();
    let list = this.items;
    if (q) list = list.filter((c) => this.matchFn(c, q));
    return [...list].sort(
      (a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updated || 0) - (a.updated || 0)
    );
  }
  rows() {
    return [{ type: "new" }, ...this.visible().map((c) => ({ type: "chat", c })), { type: "settings" }];
  }
  clamp() {
    const n = this.rows().length;
    this.index = Math.max(0, Math.min(this.index, n - 1));
  }
  listRows() {
    return Math.max(1, this.height - 4);
  }

  activate(row) {
    if (!row) return;
    if (row.type === "new") this.opts.onNew?.();
    else if (row.type === "settings") this.opts.onSettings?.();
    else if (row.type === "chat") this.opts.onOpen?.(row.c.id);
  }

  handleInput(data) {
    const rows = this.rows();
    if (matchesKey(data, "up")) {
      this.index = (this.index - 1 + rows.length) % rows.length;
      this.cached = null;
    } else if (matchesKey(data, "down")) {
      this.index = (this.index + 1) % rows.length;
      this.cached = null;
    } else if (matchesKey(data, "pageup")) {
      this.index = Math.max(0, this.index - this.listRows());
      this.cached = null;
    } else if (matchesKey(data, "pagedown")) {
      this.index = Math.min(rows.length - 1, this.index + this.listRows());
      this.cached = null;
    } else if (matchesKey(data, "enter")) {
      this.activate(rows[this.index]);
    } else if (matchesKey(data, "escape")) {
      this.opts.onClose?.();
    } else if (matchesKey(data, "backspace") || data === "\x7f" || data === "\b") {
      this.setQuery(this.query.slice(0, -1));
    } else if (data && data.length === 1 && data >= " " && data !== "\x7f") {
      this.setQuery(this.query + data);
    }
  }

  rowText(row, selected, width) {
    const pad = selected ? T.accent("› ") : "  ";
    if (row.type === "new") {
      const t = T.iconGap("plus", selected ? T.accent : T.muted) + "New session";
      return pad + (selected ? T.accent(t) : T.ink(t));
    }
    if (row.type === "settings") {
      const t = T.iconGap("cog", selected ? T.accent : T.muted) + "Settings ›";
      return pad + (selected ? T.accent(t) : T.muted(t));
    }
    const c = row.c;
    let title = (c.pinned ? T.iconGap("star", T.warn) : "") + (c.title || "Chat");
    if (this.hasDraft(c.id)) {
      const pen = T.iconOf("pencil", T.muted);
      if (pen) title += " " + pen;
    }
    const t = truncateToWidth(title, Math.max(4, width - 2));
    return pad + (selected ? T.accent(t) : T.ink(t));
  }

  // One sidebar line: content on the theme's panel background, a hairline
  // border on the right so the panel reads as separate from the transcript.
  side(s, width) {
    const body = truncateToWidth(s, Math.max(1, width - 1));
    const padded = body + " ".repeat(Math.max(0, width - 1 - visibleWidth(body)));
    return T.panelBg(padded) + T.border("│");
  }

  render(width) {
    if (this.cached && this.cachedWidth === width && this.cachedHeight === this.height) return this.cached;
    const rows = this.rows();
    const listRows = this.listRows();
    let start = 0;
    if (this.index >= listRows) {
      start = Math.min(this.index - listRows + 1, Math.max(0, rows.length - listRows));
    }
    const win = rows.slice(start, start + listRows);
    const lines = [];
    lines.push(this.side(T.iconGap("wordmark", T.accent) + T.accent("FreeCode"), width));
    const q = this.query;
    lines.push(this.side(T.muted(" Search: ") + (q ? T.accent(q) : T.muted("…")), width));
    lines.push(this.side(T.border("─".repeat(Math.max(0, width - 1))), width));
    for (let i = 0; i < win.length; i++) {
      const idx = start + i;
      lines.push(this.side(this.rowText(win[i], idx === this.index, width - 1), width));
    }
    while (lines.length < this.height) lines.push(this.side("", width));
    const out = lines
      .slice(0, this.height)
      .map((l) => (visibleWidth(l) > width ? truncateToWidth(l, width) : l));
    this.cached = out;
    this.cachedWidth = width;
    this.cachedHeight = this.height;
    return out;
  }
}

// TimedThemeEditor: a self-contained schedule editor for timed themes. The user
// toggles auto themes, picks a preset, then hand-edits bands (start hour +
// theme), adding/removing rows. Every edit calls onPreview with the working
// schedule so the host can live-preview the resolved theme; Enter saves
// (onSave) and Esc cancels (onCancel). Pure state + keys — no App coupling —
// so it unit-tests without a terminal.
export class TimedThemeEditor extends Container {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.themeNames = opts.themeNames || THEME_NAMES;
    this.working = {
      enabled: !!opts.enabled,
      bands: (opts.bands || []).map((b) => ({ hour: b.hour, theme: b.theme })),
    };
    this.sel = 0;
    this.presetIdx = -1;
    this.clock = opts.clock === "12h" ? "12h" : "24h";
    this._focused = false;
    this.title = new Text(dialogTheme().title(T.iconGap("clock", T.accent) + "Timed themes"), 1, 0);
    this.status = new Text("", 1, 0);
    this.hint = new Text(
      dialogTheme().hint(
        opts.hint || "↑↓ band · ←→ theme · +- hour · a add · d del · p preset · t auto · f 12/24h · Enter save · Esc back",
      ),
      1,
      0,
    );
    this.bandTexts = [];
    this.addChild(this.title);
    this.addChild(this.status);
    this.addChild(this.hint);
    this._rebuild();
  }

  get focused() {
    return this._focused;
  }
  set focused(v) {
    this._focused = !!v;
  }

  _resolvedNow() {
    return timed.resolveTheme(this.working.bands, new Date(), (t) => this.themeNames.includes(t));
  }

  _rebuild() {
    for (const t of this.bandTexts) this.removeChild(t);
    this.bandTexts = [];
    this.working.bands.sort((a, b) => a.hour - b.hour);
    if (this.sel >= this.working.bands.length) this.sel = Math.max(0, this.working.bands.length - 1);
    if (this.sel < 0) this.sel = 0;

    const now = this._resolvedNow();
    this.status.setText(
      this.working.enabled
        ? T.ok("Auto themes: ON") + (now ? T.muted(`   now → ${now}`) : "")
        : T.muted("Auto themes: off"),
    );

    const rows = this.working.bands.map((band, i) => {
      const selected = i === this.sel;
      const marker = selected ? T.accent("▸ ") : T.muted("  ");
      const body = `${timed.hourLabel(band.hour, this.clock === "12h")} → ${band.theme}`;
      const txt = selected ? marker + T.bold(T.ink(body)) : marker + T.inkSoft(body);
      return new Text(txt, 1, 0);
    });
    this.bandTexts = rows;
    const hintIdx = this.children.indexOf(this.hint);
    rows.forEach((r, k) => this.children.splice(hintIdx + k, 0, r));
    this.invalidate();
  }

  _snapshot() {
    return {
      enabled: this.working.enabled,
      bands: this.working.bands.map((b) => ({ ...b })),
      clock: this.clock,
    };
  }

  _changed() {
    this._rebuild();
    this.opts.onPreview?.(this._snapshot());
  }

  _cycleTheme(dir) {
    const band = this.working.bands[this.sel];
    if (!band) return;
    const i = this.themeNames.indexOf(band.theme);
    const next = ((i < 0 ? 0 : i) + dir + this.themeNames.length) % this.themeNames.length;
    band.theme = this.themeNames[next];
    this._changed();
  }

  _adjustHour(dir) {
    const band = this.working.bands[this.sel];
    if (!band) return;
    band.hour = timed.clampHour(band.hour + dir);
    this._changed();
  }

  _addBand() {
    if (this.working.bands.length >= timed.MAX_BANDS) return;
    const theme = this.working.bands[this.sel]?.theme || this.themeNames[0];
    const nb = { hour: 12, theme };
    this.working.bands.push(nb);
    this.working.bands.sort((a, b) => a.hour - b.hour);
    this.sel = this.working.bands.indexOf(nb);
    this._changed();
  }

  _removeBand() {
    if (this.working.bands.length <= 1) return;
    this.working.bands.splice(this.sel, 1);
    if (this.sel >= this.working.bands.length) this.sel = this.working.bands.length - 1;
    this._changed();
  }

  _cyclePreset() {
    const names = timed.PRESET_NAMES;
    this.presetIdx = (this.presetIdx + 1) % names.length;
    this.working.bands = timed.PRESETS[names[this.presetIdx]].map((b) => ({ ...b }));
    this.sel = 0;
    this._changed();
  }

  handleInput(data) {
    const n = this.working.bands.length;
    if (matchesKey(data, "escape")) {
      this.opts.onCancel?.();
      return;
    }
    if (matchesKey(data, "enter")) {
      this.opts.onSave?.(this._snapshot());
      return;
    }
    if (matchesKey(data, "up") || data === "k") {
      if (n) {
        this.sel = (this.sel - 1 + n) % n;
        this._rebuild();
      }
      return;
    }
    if (matchesKey(data, "down") || data === "j") {
      if (n) {
        this.sel = (this.sel + 1) % n;
        this._rebuild();
      }
      return;
    }
    if (matchesKey(data, "left") || data === "h") {
      this._cycleTheme(-1);
      return;
    }
    if (matchesKey(data, "right") || data === "l") {
      this._cycleTheme(1);
      return;
    }
    if (data === "-" || data === ",") {
      this._adjustHour(-1);
      return;
    }
    if (data === "+" || data === "=" || data === ".") {
      this._adjustHour(1);
      return;
    }
    if (data === "a") {
      this._addBand();
      return;
    }
    if (data === "d" || matchesKey(data, "delete")) {
      this._removeBand();
      return;
    }
    if (data === "p") {
      this._cyclePreset();
      return;
    }
    if (data === "f") {
      this.clock = this.clock === "12h" ? "24h" : "12h";
      this._changed();
      return;
    }
    if (data === "t") {
      this.working.enabled = !this.working.enabled;
      this._changed();
    }
  }
}
