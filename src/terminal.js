// Real PTY-backed terminal sessions via tmux. Chrome's Crush embeds a
// pseudo-terminal; this is the same idea with a tiny external dependency:
// tmux owns the PTY, we render `capture-pane` and forward keys with
// `send-keys`. No native node-pty build needed, which matters on Termux.
import { spawnSync } from "node:child_process";

let sessionCounter = 0;

function tmux(args, opts = {}) {
  return spawnSync("tmux", args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 4000,
    maxBuffer: opts.maxBuffer ?? 2 * 1024 * 1024,
  });
}

export function tmuxAvailable() {
  const res = tmux(["-V"]);
  return !res.error && res.status === 0;
}

export const KEY_TO_TMUX = {
  enter: "C-m",
  escape: "Escape",
  backspace: "BSpace",
  tab: "Tab",
  "shift+tab": "BTab",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  delete: "DC",
  insert: "IC",
  space: "Space",
};

// Single control bytes become tmux C-x keys; printable bytes go through -l.
export function keyToTmux(data) {
  if (!data) return null;
  if (Object.prototype.hasOwnProperty.call(KEY_TO_TMUX, data)) return KEY_TO_TMUX[data];
  if (data.length === 1) {
    const code = data.charCodeAt(0);
    if (code === 13) return "C-m";
    if (code === 27) return "Escape";
    if (code === 9) return "Tab";
    if (code === 127) return "BSpace";
    if (code >= 1 && code <= 26) return `C-${String.fromCharCode(code + 96)}`;
  }
  return null;
}

export class TerminalSession {
  constructor({ cwd, command = "", cols = 100, rows = 28 } = {}) {
    if (!tmuxAvailable()) {
      throw new Error("tmux not found. Install it with: pkg install tmux");
    }
    this.cwd = cwd || process.cwd();
    this.rows = rows;
    this.cols = cols;
    this.name = `freecode-${process.pid}-${++sessionCounter}`;
    const shell = process.env.SHELL || "bash";
    const args = [
      "new-session",
      "-d",
      "-s",
      this.name,
      "-x",
      String(cols),
      "-y",
      String(rows),
      "-c",
      this.cwd,
    ];
    if (command) args.push(command);
    else args.push(shell);
    const res = tmux(args);
    if (res.error) throw new Error(`Could not start tmux: ${res.error.message}`);
    if (res.status !== 0) throw new Error((res.stderr || "Could not start tmux session.").trim());
  }

  read() {
    const res = tmux(["capture-pane", "-p", "-t", this.name]);
    if (res.error || res.status !== 0) {
      return { text: "", alive: false };
    }
    return { text: res.stdout.replace(/\s+$/, ""), alive: true };
  }

  alive() {
    const res = tmux(["has-session", "-t", this.name]);
    return !res.error && res.status === 0;
  }

  write(text) {
    const s = String(text || "").replace(/\x00/g, "");
    if (!s) return true;
    // tmux send-keys takes one argument; chunk large pastes instead of dropping them.
    for (let i = 0; i < s.length; i += 8000) {
      const res = tmux(["send-keys", "-t", this.name, "-l", "--", s.slice(i, i + 8000)]);
      if (res.error || res.status !== 0) return false;
    }
    return true;
  }

  key(name) {
    const key = KEY_TO_TMUX[name] || name;
    const res = tmux(["send-keys", "-t", this.name, key]);
    return !res.error && res.status === 0;
  }

  resize(cols, rows) {
    const c = Math.max(20, Math.min(500, Math.floor(Number(cols)) || this.cols));
    const r = Math.max(5, Math.min(200, Math.floor(Number(rows)) || this.rows));
    if (c === this.cols && r === this.rows) return true;
    this.cols = c;
    this.rows = r;
    const res = tmux(["resize-window", "-t", this.name, "-x", String(c), "-y", String(r)]);
    return !res.error && res.status === 0;
  }

  kill() {
    const res = tmux(["kill-session", "-t", this.name]);
    return !res.error && res.status === 0;
  }
}
