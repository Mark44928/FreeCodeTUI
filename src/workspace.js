// Workspace awareness for the coding agent: root directory, path boundary,
// git summary (cached briefly for the header), and project instructions.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const SKIP_DIRS = new Set([".git", "node_modules", ".crush", ".cache", "dist", "build", "coverage"]);
const RULE_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", "FREECODE.md"];
const SKILL_FILES = ["SKILL.md", "SKILLS.md"];

// Reusable agent skill instructions loaded from SKILL.md / SKILLS.md, the same
// convention Claude Code, Codex and Cursor use for skill files. Injected into
// the system prompt on every turn so the model knows which skills apply to
// this workspace.
export function readSkillFile() {
  const root = workspaceRoot();
  for (const name of SKILL_FILES) {
    try {
      const text = fs.readFileSync(path.join(root, name), "utf8").trim();
      if (text) return { name, text };
    } catch {
      /* try the next convention */
    }
  }
  return null;
}

let activeRoot = "";
let gitCache = { root: "", at: 0, value: null };

export function workspaceRoot() {
  if (activeRoot) return activeRoot;
  if (process.env.FREECODE_TUI_ROOT) return path.resolve(process.env.FREECODE_TUI_ROOT);
  return process.cwd();
}

export function setWorkspaceRoot(dir) {
  const full = path.resolve(String(dir || ""));
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    return { error: `Directory not found: ${full}` };
  }
  if (!st.isDirectory()) return { error: `Not a directory: ${full}` };
  activeRoot = full;
  gitCache = { root: "", at: 0, value: null };
  return { root: full };
}

export function clearWorkspaceOverride() {
  activeRoot = "";
  gitCache = { root: "", at: 0, value: null };
}

// Resolve a path inside the workspace. Absolute paths are allowed only if
// they stay inside the root; relative paths resolve from the root. Symlinks are
// followed and must not escape the real root, including dangling links.
function realpathInside(root, full) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return null;
  }
  const missing = [];
  let current = full;
  for (let hops = 0; hops < 64; hops++) {
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st) {
      const parent = path.dirname(current);
      if (parent === current) return null;
      missing.unshift(path.basename(current));
      current = parent;
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = fs.readlinkSync(current);
      current = path.isAbsolute(target) ? target : path.resolve(path.dirname(current), target);
      continue;
    }
    const real = fs.realpathSync(current);
    const rel = path.relative(realRoot, real);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) return null;
    return missing.length ? path.join(real, ...missing) : real;
  }
  return null;
}

export function resolveInWorkspace(input, fallback = ".") {
  const root = workspaceRoot();
  let raw = String(input || "").trim();
  if (!raw) raw = fallback;
  if (raw === "~") raw = process.env.HOME || raw;
  else if (raw.startsWith("~/")) raw = path.join(process.env.HOME || "", raw.slice(2));
  const full = path.resolve(root, raw);
  const rel = path.relative(root, full);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    return { error: `Path is outside the workspace: ${raw}` };
  }
  const resolved = realpathInside(root, full);
  if (!resolved) return { error: `Path is outside the workspace: ${raw}` };
  const realRoot = fs.realpathSync(root);
  const resolvedRel = path.relative(realRoot, resolved);
  if (resolvedRel === ".." || resolvedRel.startsWith(".." + path.sep) || path.isAbsolute(resolvedRel)) {
    return { error: `Path is outside the workspace: ${raw}` };
  }
  return { path: resolved, rel: resolvedRel || "." };
}

export function skipDir(name) {
  return SKIP_DIRS.has(name);
}

export function runGit(args, opts = {}) {
  const res = spawnSync("git", args, {
    cwd: opts.cwd || workspaceRoot(),
    encoding: "utf8",
    timeout: opts.timeout ?? 3000,
    maxBuffer: opts.maxBuffer ?? 2 * 1024 * 1024,
  });
  if (res.error) return { error: res.error.message };
  return { ok: res.status === 0, status: res.status ?? 1, stdout: res.stdout || "", stderr: res.stderr || "" };
}

export function gitSummary() {
  const root = workspaceRoot();
  const now = Date.now();
  if (gitCache.root === root && now - gitCache.at < 2000) return gitCache.value;
  const res = runGit(["status", "--porcelain=v1", "-b"], { cwd: root });
  if (res.error || !res.ok || !res.stdout) {
    gitCache = { root, at: now, value: null };
    return null;
  }
  const lines = res.stdout.split(/\r?\n/).filter(Boolean);
  const head = lines.find((l) => l.startsWith("## ")) || "## ";
  const info = head.slice(3);
  const branchPart = info.split("...")[0].replace(/\s+\[.*$/, "").trim();
  const unborn = /^No commits yet on (.+)$/.exec(branchPart);
  const branch = unborn ? unborn[1] : branchPart || "HEAD";
  const upstreamPart = info.includes("...") ? info.split("...")[1] || "" : "";
  const up = upstreamPart.match(/\[([^\]]+)\]/);
  const ahead = up && /ahead (\d+)/.exec(up[1]) ? Number(/ahead (\d+)/.exec(up[1])[1]) : 0;
  const behind = up && /behind (\d+)/.exec(up[1]) ? Number(/behind (\d+)/.exec(up[1])[1]) : 0;
  const changes = lines.slice(1).map((line) => ({ status: line.slice(0, 2), path: line.slice(3).trim() }));
  const value = {
    branch,
    upstream: upstreamPart.split(/\s+\[/)[0] || "",
    ahead,
    behind,
    dirty: changes.length > 0,
    changedCount: changes.length,
    changes: changes.slice(0, 30),
  };
  gitCache = { root, at: now, value };
  return value;
}

export function readRuleFile() {
  const root = workspaceRoot();
  for (const name of RULE_FILES) {
    try {
      const text = fs.readFileSync(path.join(root, name), "utf8").trim();
      if (text) return { name, text };
    } catch {
      /* try the next convention */
    }
  }
  return null;
}

export function topLevelEntries() {
  const root = workspaceRoot();
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => !e.name.startsWith(".") || e.name === ".github" || e.name === ".gitignore")
      .filter((e) => !skipDir(e.name))
      .slice(0, 60)
      .map((e) => (e.isDirectory() ? e.name + "/" : e.name))
      .sort();
  } catch {
    return [];
  }
}

// Injected into the system prompt on every turn so the model knows where it
// is, what git state the repo is in, and what AGENTS.md says.
export function workspaceContext() {
  const root = workspaceRoot();
  const git = gitSummary();
  const top = topLevelEntries();
  const rules = readRuleFile();
  const memory = readMemory();
  const lines = [`Workspace root: ${root}`];
  if (top.length) lines.push(`Top-level entries: ${top.join(", ")}`);
  if (git) {
    lines.push(
      `Git: branch ${git.branch}${git.upstream ? ` -> ${git.upstream}` : ""}` +
        `${git.ahead ? `, ahead ${git.ahead}` : ""}${git.behind ? `, behind ${git.behind}` : ""}` +
        `${git.dirty ? `, ${git.changedCount} changed file(s)` : ", clean"}`
    );
    if (git.changes.length) {
      lines.push("Working tree changes:\n" + git.changes.map((c) => `${c.status} ${c.path}`).join("\n"));
    }
  } else {
    lines.push("Git: not a git repository");
  }
  const test = detectTestCommand();
  if (test) lines.push(`Test command: ${test.command} (${test.source})`);
  if (rules) lines.push(`Repository instructions (${rules.name}):\n${rules.text.slice(0, 8000)}`);
  const skill = readSkillFile();
  if (skill) lines.push(`Agent skills (${skill.name}):\n${skill.text.slice(0, 4000)}`);
  if (memory) lines.push(`Persistent memory (.freecode/memory.md):\n${memory.slice(0, 4000)}`);
  lines.push(
    "Coding workflow: inspect with read_file/list_files/search_code before editing; keep edits focused; run relevant tests/commands and check git diff before claiming success."
  );
  return lines.join("\n");
}

// Pure helper for /compact and automatic compaction: keep the most recent
// turns verbatim up to `keep` messages AND a token budget (chars/4 estimate),
// always keep the final message, and when messages carry roles, start the
// kept tail on a user message so a tool turn is never split from its request.
export function splitForCompaction(messages, keep = 6, maxRecentTokens = 6000) {
  const k = Math.max(2, Math.min(20, Math.floor(Number(keep)) || 6));
  const budget = Math.max(200, Math.floor(Number(maxRecentTokens)) || 6000);
  const list = Array.isArray(messages) ? messages : [];
  if (list.length <= k) {
    const tokens = list.reduce((n, m) => n + Math.ceil((String((m && m.content) || "").length + 20) / 4), 0);
    if (tokens <= budget) return { older: [], recent: list };
  }
  let start = list.length;
  let tokens = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    const est = Math.ceil((String((m && m.content) || "").length + 20) / 4);
    if (start < list.length && (list.length - i > k || tokens + est > budget)) break;
    start = i;
    tokens += est;
  }
  const hasRoles = list.some((m) => m && typeof m === "object" && typeof m.role === "string");
  if (hasRoles) {
    const original = start;
    while (start < list.length - 1 && list[start].role !== "user") start++;
    if (start >= list.length) start = Math.max(0, original);
  }
  return { older: list.slice(0, start), recent: list.slice(start) };
}

export function memoryPath() {
  return path.join(workspaceRoot(), ".freecode", "memory.md");
}

export function readMemory() {
  try {
    return fs.readFileSync(memoryPath(), "utf8").trim();
  } catch {
    return "";
  }
}

export function appendMemory(text) {
  const value = String(text || "").trim();
  if (!value) return { error: "Nothing to remember." };
  const dir = path.dirname(memoryPath());
  const entry = `## ${new Date().toISOString()}\n${value}\n\n`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(memoryPath(), entry, "utf8");
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
  return { path: ".freecode/memory.md", bytes: Buffer.byteLength(entry) };
}

export function clearMemory() {
  try {
    fs.rmSync(memoryPath(), { force: true });
    return { removed: true };
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) };
  }
}

// Small view-model for the welcome screen and doctor.
export function workspaceSummary() {
  const git = gitSummary();
  const test = detectTestCommand();
  const rules = readRuleFile();
  return {
    root: workspaceRoot(),
    branch: git ? git.branch : "",
    dirty: git ? git.dirty : false,
    changed: git ? git.changedCount : 0,
    test: test ? test.command : "",
    testSource: test ? test.source : "",
    rules: rules ? rules.name : "",
  };
}

// Best-effort test command discovery, used by `/test` and `/init`.
export function detectTestCommand() {
  const root = workspaceRoot();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const test = pkg && pkg.scripts && pkg.scripts.test;
    if (test && !/no test specified/i.test(String(test))) {
      return { command: "npm test", source: "package.json scripts.test" };
    }
  } catch {
    /* not a node project */
  }
  try {
    if (/^test:/m.test(fs.readFileSync(path.join(root, "Makefile"), "utf8"))) {
      return { command: "make test", source: "Makefile test target" };
    }
  } catch {
    /* no Makefile */
  }
  for (const f of ["pyproject.toml", "pytest.ini", "setup.cfg"]) {
    try {
      const text = fs.readFileSync(path.join(root, f), "utf8");
      if (f === "pytest.ini" || /\[tool\.pytest|pytest/.test(text)) {
        return { command: "python -m pytest", source: f };
      }
    } catch {
      /* try the next one */
    }
  }
  try {
    fs.statSync(path.join(root, "Cargo.toml"));
    return { command: "cargo test", source: "Cargo.toml" };
  } catch {
    /* not Rust */
  }
  try {
    fs.statSync(path.join(root, "go.mod"));
    return { command: "go test ./...", source: "go.mod" };
  } catch {
    /* not Go */
  }
  return null;
}

// Starter AGENTS.md, filled with real workspace facts so `/init` is useful
// before the user has written any project instructions.
export function initAgentsTemplate() {
  const root = workspaceRoot();
  const git = gitSummary();
  const top = topLevelEntries();
  const test = detectTestCommand();
  const lines = [
    `# AGENTS.md — ${path.basename(root)}`,
    "",
    "## What this is",
    "",
    "Describe the project in one or two sentences.",
    "",
    "## Commands",
    "",
    "```sh",
    test ? test.command : "# test command (fill in)",
    "# build command",
    "# lint command",
    "```",
    "",
    "## Layout",
    "",
    ...(top.length ? top.slice(0, 40).map((e) => `- \`${e}\``) : ["- (list the important directories here)"]),
    "",
    "## Conventions",
    "",
    "- Add project-specific rules here; the agent reads this file on every turn.",
    "- Keep edits focused and run the relevant checks before claiming success.",
  ];
  if (git) lines.push("", `Git branch at init: \`${git.branch}\``);
  return lines.join("\n") + "\n";
}
