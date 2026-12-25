// Conservative classifier for commands that are safe to auto-approve.
// The shell still runs through `bash -lc`, so anything with control syntax
// (pipes, redirects, subshells, newlines) falls back to the confirmation
// dialog. The allowlist is deliberately read-only and small.
const SIMPLE = new Set([
  "pwd",
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "file",
  "stat",
  "du",
  "df",
  "tree",
  "grep",
  "rg",
  "ps",
  "uname",
  "whoami",
  "id",
  "date",
  "which",
  "echo",
  "printf",
  "true",
  "false",
]);

const GIT_READ = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "grep", "blame", "describe"]);
const VERSION_BINS = new Set(["node", "npm", "pnpm", "yarn", "bun", "python", "python3", "cargo", "go", "rustc", "deno", "java"]);

function tokens(command) {
  const out = String(command).match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  return out.map((t) => t.replace(/^["']|["']$/g, ""));
}

function unsafeMeta(command) {
  // Conservative: any quoting or control syntax falls back to the dialog.
  // Bash concatenates quoted segments, so quotes can hide sensitive paths or
  // git write options from the token checks below.
  return /[;&|<>`$(){}\n\r\\"']/.test(String(command));
}

function sensitivePath(token) {
  const t = String(token || "").toLowerCase();
  return (
    /(^|[/\\])(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|\.ssh|\.aws|\.kube|id_rsa|id_ed25519|credentials|secrets?|tokens?)([/\\]|$)/.test(t) ||
    t.includes("-----begin")
  );
}

function anySensitive(args) {
  return args.some(sensitivePath);
}

function safeGit(args) {
  if (!args.length) return false;
  const sub = args[0].toLowerCase();
  if (!GIT_READ.has(sub)) {
    if (sub === "branch") {
      if (args.length === 1) return true;
      return args.slice(1).every((a) => ["-a", "-r", "-v", "-vv", "--list", "--all", "--remotes", "--show-current", "--verbose"].includes(a));
    }
    if (sub === "remote") {
      return args.length === 1 || (args.length === 2 && ["-v", "--verbose"].includes(args[1]));
    }
    if (sub === "stash") {
      return args.length === 2 && ["list", "show"].includes(args[1].toLowerCase());
    }
    if (sub === "tag") {
      return args.length === 1 || args.slice(1).every((a) => ["-l", "--list", "-n", "--contains"].includes(a) || a.startsWith("--contains="));
    }
    return false;
  }
  const rest = args.slice(1);
  if (rest.some((a) => /^--?(output|ext-diff|textconv|paginate)$/.test(a) || a.startsWith("--output=") || a.startsWith("--ext-diff="))) {
    return false;
  }
  return !anySensitive(rest);
}

export function isSafeCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd || cmd.length > 400) return false;
  if (unsafeMeta(cmd)) return false;
  const parts = tokens(cmd);
  if (!parts.length) return false;
  const name = parts[0].toLowerCase().replace(/^.*[/\\]/, "");
  const args = parts.slice(1);
  if (anySensitive(args)) return false;
  if (name === "git") return safeGit(args);
  if (name === "rg" || name === "grep") {
    if (args.some((a) => /^--?(pre|pre-glob|hostname-bin)/.test(a))) return false;
    return true;
  }
  if (VERSION_BINS.has(name)) {
    return args.length === 1 && /^--?version$/i.test(args[0]);
  }
  return SIMPLE.has(name);
}
