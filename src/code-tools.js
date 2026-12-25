// Local coding tools: read, list, search, edit, write, git status/diff.
// Every path is confined to the workspace root; mutations ask for approval
// through the shared approval gate.
import fs from "node:fs";
import path from "node:path";
import { requestApproval } from "./approval.js";
import { workspaceRoot, resolveInWorkspace, skipDir, runGit, gitSummary } from "./workspace.js";

const MAX_READ_CHARS = 24000;
const MAX_OUTPUT = 20000;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_CHANGES = 50;
const changeHistory = [];

function recordChange(entry) {
  changeHistory.push({ ...entry, at: Date.now() });
  if (changeHistory.length > MAX_CHANGES) changeHistory.shift();
}

export function listFileChanges() {
  return changeHistory.map((c, i) => ({
    index: i + 1,
    path: c.path,
    kind: c.kind,
    at: new Date(c.at).toISOString(),
    bytes: String(c.after || "").length,
  }));
}

export function clearFileHistory() {
  changeHistory.length = 0;
}

// Rewind only changes made through edit_file/write_file, not shell effects.
export function rewindLastChange() {
  const last = changeHistory.pop();
  if (!last) return { error: "No file changes to rewind." };
  const full = path.join(last.root, last.path);
  try {
    if (last.before === null) {
      fs.rmSync(full, { force: true });
      return { path: last.path, removed: true };
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, last.before, "utf8");
    return { path: last.path, restored: true };
  } catch (err) {
    changeHistory.push(last);
    return { error: `Could not rewind ${last.path}: ${err.message}` };
  }
}

function clip(text, max = MAX_OUTPUT) {
  const s = String(text || "");
  if (s.length <= max) return { text: s, truncated: false };
  return { text: s.slice(0, max) + `\n…[truncated ${s.length - max} chars]`, truncated: true };
}

export const READ_FILE_TOOL = {
  type: "function",
  function: {
    name: "read_file",
    description:
      "Read a UTF-8 text file inside the workspace. Use start_line/end_line (1-based, inclusive) for large files; output is capped.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root." },
        start_line: { type: "number", description: "First line to return (1-based, default 1)." },
        end_line: { type: "number", description: "Last line to return (inclusive)." },
      },
      required: ["path"],
    },
  },
};

export const LIST_FILES_TOOL = {
  type: "function",
  function: {
    name: "list_files",
    description:
      "List files and directories in the workspace (respecting common ignored dirs like .git and node_modules). Good for discovering project structure before reading files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory relative to the workspace root (default .)." },
        max_depth: { type: "number", description: "Recursion depth (default 3, max 6)." },
        limit: { type: "number", description: "Maximum entries (default 200, max 1000)." },
      },
    },
  },
};

export const SEARCH_CODE_TOOL = {
  type: "function",
  function: {
    name: "search_code",
    description:
      "Search text files in the workspace for a substring (or regex when regex=true). Returns matching file paths, line numbers, and lines.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to find (or a JavaScript regex when regex=true)." },
        path: { type: "string", description: "Directory relative to the workspace root (default .)." },
        glob: { type: "string", description: "Optional simple filename glob, e.g. *.js or src/*.ts." },
        max_results: { type: "number", description: "Maximum matches (default 40, max 200)." },
        regex: { type: "boolean", description: "Treat query as a regular expression." },
        case_sensitive: { type: "boolean", description: "Match case-sensitively (default false)." },
      },
      required: ["query"],
    },
  },
};

export const EDIT_FILE_TOOL = {
  type: "function",
  function: {
    name: "edit_file",
    description:
      "Replace an exact old_string with new_string in a workspace file. old_string must match exactly and uniquely unless replace_all=true; the user approves the edit first.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root." },
        old_string: { type: "string", description: "Exact text to replace (include enough context to be unique)." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace every occurrence instead of requiring a unique match." },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
};

export const WRITE_FILE_TOOL = {
  type: "function",
  function: {
    name: "write_file",
    description:
      "Create or overwrite a text file inside the workspace with the full given content. Parent directories are created; the user approves the write first.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace root." },
        content: { type: "string", description: "Complete file contents." },
      },
      required: ["path", "content"],
    },
  },
};

export const GIT_STATUS_TOOL = {
  type: "function",
  function: {
    name: "git_status",
    description: "Show the current git branch, upstream/ahead/behind, working-tree changes, and a few recent commits.",
    parameters: { type: "object", properties: {} },
  },
};

export const GIT_DIFF_TOOL = {
  type: "function",
  function: {
    name: "git_diff",
    description: "Show the git diff for the workspace, optionally limited to a path or the staged index.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional path relative to the workspace root." },
        staged: { type: "boolean", description: "Show staged changes (git diff --cached)." },
      },
    },
  },
};

export const TODO_WRITE_TOOL = {
  type: "function",
  function: {
    name: "todo_write",
    description:
      "Set or update the visible task checklist for multi-step coding work. Keep 1-12 concrete steps and mark exactly one in_progress at a time.",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          description: "The full current checklist.",
          items: {
            type: "object",
            properties: {
              content: { type: "string", description: "Short step description." },
              status: { type: "string", enum: ["pending", "in_progress", "completed"] },
            },
            required: ["content", "status"],
          },
        },
      },
      required: ["todos"],
    },
  },
};

export const CODE_TOOLS = [
  READ_FILE_TOOL,
  LIST_FILES_TOOL,
  SEARCH_CODE_TOOL,
  EDIT_FILE_TOOL,
  WRITE_FILE_TOOL,
  GIT_STATUS_TOOL,
  GIT_DIFF_TOOL,
  TODO_WRITE_TOOL,
];

export async function readFileTool(args = {}) {
  const r = resolveInWorkspace(args.path);
  if (r.error) return r;
  let st;
  try {
    st = fs.statSync(r.path);
  } catch {
    return { error: `File not found: ${r.rel}` };
  }
  if (!st.isFile()) return { error: `Not a file: ${r.rel}` };
  if (st.size > 2 * 1024 * 1024) return { error: `File too large (${st.size} bytes): ${r.rel}` };
  let text;
  try {
    text = fs.readFileSync(r.path, "utf8");
  } catch (err) {
    return { error: `Could not read ${r.rel}: ${err.message}` };
  }
  if (text.includes("\u0000")) return { error: `Binary file: ${r.rel}` };
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const total = lines.length;
  const start = Math.max(1, Math.floor(Number(args.start_line)) || 1);
  const end = Math.min(total, Math.floor(Number(args.end_line)) || total);
  if (start > total) return { error: `start_line ${start} is past EOF (${total} lines)` };
  const content = lines.slice(start - 1, Math.max(start - 1, end)).join("\n");
  const out = clip(content, MAX_READ_CHARS);
  return {
    path: r.rel,
    start_line: start,
    end_line: Math.min(end, start - 1 + content.split("\n").length),
    total_lines: total,
    content: out.text,
    ...(out.truncated ? { truncated: true } : {}),
  };
}

function walkFiles(root, startRel, maxDepth, limit) {
  const out = [];
  const stack = [{ abs: startRel.abs, rel: startRel.rel, depth: 0 }];
  while (stack.length && out.length < limit) {
    const cur = stack.shift();
    let entries;
    try {
      entries = fs.readdirSync(cur.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= limit) break;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (skipDir(e.name)) continue;
        const rel = cur.rel === "." ? e.name : `${cur.rel}/${e.name}`;
        out.push({ rel: rel + "/", dir: true });
        if (cur.depth + 1 < maxDepth) stack.push({ abs: path.join(cur.abs, e.name), rel, depth: cur.depth + 1 });
      } else if (e.isFile()) {
        const rel = cur.rel === "." ? e.name : `${cur.rel}/${e.name}`;
        out.push({ rel, dir: false });
      }
    }
  }
  return out;
}

export async function listFilesTool(args = {}) {
  const r = resolveInWorkspace(args.path, ".");
  if (r.error) return r;
  let st;
  try {
    st = fs.statSync(r.path);
  } catch {
    return { error: `Directory not found: ${r.rel}` };
  }
  if (!st.isDirectory()) return { error: `Not a directory: ${r.rel}` };
  const maxDepth = Math.max(1, Math.min(6, Math.floor(Number(args.max_depth)) || 3));
  const limit = Math.max(1, Math.min(1000, Math.floor(Number(args.limit)) || 200));
  const entries = walkFiles(workspaceRoot(), { abs: r.path, rel: r.rel }, maxDepth, limit + 1);
  const truncated = entries.length > limit;
  return {
    path: r.rel,
    entries: entries.slice(0, limit).map((e) => e.rel),
    truncated,
  };
}

function globMatcher(glob) {
  if (!glob) return () => true;
  const pat = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  const re = new RegExp(`(^|/)${pat}$`);
  return (rel) => re.test(rel);
}

export async function searchCodeTool(args = {}) {
  const query = String(args.query || "");
  if (!query) return { error: "No search query provided." };
  const r = resolveInWorkspace(args.path, ".");
  if (r.error) return r;
  let st;
  try {
    st = fs.statSync(r.path);
  } catch {
    return { error: `Path not found: ${r.rel}` };
  }
  if (!st.isDirectory()) return { error: `Not a directory: ${r.rel}` };
  let matcher;
  if (args.regex) {
    try {
      matcher = new RegExp(query, args.case_sensitive ? "" : "i");
    } catch (err) {
      return { error: `Invalid regex: ${err.message}` };
    }
  } else {
    const needle = args.case_sensitive ? query : query.toLowerCase();
    matcher = (line) => (args.case_sensitive ? line : line.toLowerCase()).includes(needle);
  }
  const matchPath = globMatcher(args.glob || "");
  const maxResults = Math.max(1, Math.min(200, Math.floor(Number(args.max_results)) || 40));
  const files = walkFiles(workspaceRoot(), { abs: r.path, rel: r.rel }, 8, 5000).filter((e) => !e.dir);
  const matches = [];
  let truncated = false;
  for (const f of files) {
    if (!matchPath(f.rel)) continue;
    let s;
    try {
      s = fs.statSync(path.join(workspaceRoot(), f.rel));
    } catch {
      continue;
    }
    if (!s.isFile() || s.size > MAX_SEARCH_FILE_BYTES) continue;
    let text;
    try {
      text = fs.readFileSync(path.join(workspaceRoot(), f.rel), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // Bound the matched slice so a pathological model-supplied regex cannot
      // block the event loop; display only shows the first 300 chars anyway.
      if (matcher(lines[i].slice(0, 2000))) {
        matches.push({ path: f.rel, line: i + 1, text: lines[i].slice(0, 300) });
        if (matches.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    }
    if (truncated) break;
  }
  return { query, matches, truncated };
}

export async function editFileTool(args = {}) {
  const r = resolveInWorkspace(args.path);
  if (r.error) return r;
  const oldString = String(args.old_string ?? "");
  const newString = String(args.new_string ?? "");
  if (!oldString) return { error: "old_string must not be empty." };
  if (oldString === newString) return { error: "old_string and new_string are identical." };
  let text;
  try {
    text = fs.readFileSync(r.path, "utf8");
  } catch {
    return { error: `File not found: ${r.rel}` };
  }
  const first = text.indexOf(oldString);
  if (first < 0) return { error: `old_string not found in ${r.rel}. Read the file and copy the exact text.` };
  const occurrences = text.split(oldString).length - 1;
  if (occurrences > 1 && !args.replace_all) {
    return { error: `old_string appears ${occurrences} times in ${r.rel}; include more context or pass replace_all=true.` };
  }
  const next = args.replace_all ? text.split(oldString).join(newString) : text.slice(0, first) + newString + text.slice(first + oldString.length);
  const approved = await requestApproval({
    kind: "edit",
    path: r.rel,
    old_string: oldString,
    new_string: newString,
    oldText: text,
    newText: next,
    occurrences: args.replace_all ? occurrences : 1,
  });
  if (!approved) return { error: "Edit cancelled by user." };
  try {
    fs.writeFileSync(r.path, next, "utf8");
  } catch (err) {
    return { error: `Could not write ${r.rel}: ${err.message}` };
  }
  recordChange({ root: workspaceRoot(), kind: "edit", path: r.rel, before: text, after: next });
  return {
    path: r.rel,
    replacements: args.replace_all ? occurrences : 1,
    bytes: Buffer.byteLength(next),
  };
}

export async function writeFileTool(args = {}) {
  const r = resolveInWorkspace(args.path);
  if (r.error) return r;
  const content = String(args.content ?? "");
  let oldText = "";
  let exists = false;
  try {
    const st = fs.statSync(r.path);
    if (st.isDirectory()) return { error: `Path is a directory: ${r.rel}` };
    exists = true;
  } catch (err) {
    if (err.code !== "ENOENT") return { error: `Could not stat ${r.rel}: ${err.message}` };
  }
  if (exists) {
    try {
      oldText = fs.readFileSync(r.path, "utf8");
    } catch (err) {
      return { error: `Could not read ${r.rel}: ${err.message}` };
    }
  }
  const approved = await requestApproval({ kind: "write", path: r.rel, oldText, newText: content, exists });
  if (!approved) return { error: "Write cancelled by user." };
  try {
    fs.mkdirSync(path.dirname(r.path), { recursive: true });
    fs.writeFileSync(r.path, content, "utf8");
  } catch (err) {
    return { error: `Could not write ${r.rel}: ${err.message}` };
  }
  recordChange({ root: workspaceRoot(), kind: "write", path: r.rel, before: exists ? oldText : null, after: content });
  return { path: r.rel, bytes: Buffer.byteLength(content), created: !exists };
}

export async function gitStatusTool() {
  const git = gitSummary();
  if (!git) return { error: "Not a git repository." };
  const log = runGit(["log", "--oneline", "-5"]);
  return {
    branch: git.branch,
    upstream: git.upstream || null,
    ahead: git.ahead,
    behind: git.behind,
    clean: !git.dirty,
    changes: git.changes,
    recent_commits: log.ok ? log.stdout.split(/\r?\n/).filter(Boolean) : [],
  };
}

export async function gitDiffTool(args = {}) {
  const gitArgs = ["diff"];
  if (args.staged) gitArgs.push("--cached");
  if (args.path) {
    const r = resolveInWorkspace(args.path);
    if (r.error) return r;
    gitArgs.push("--", r.rel);
  }
  const res = runGit(gitArgs, { timeout: 5000 });
  if (res.error) return { error: res.error };
  if (!res.ok) return { error: res.stderr.trim() || "git diff failed." };
  const out = clip(res.stdout);
  return { diff: out.text, truncated: out.truncated };
}

export function todoWriteTool(args = {}) {
  const raw = Array.isArray(args.todos) ? args.todos : [];
  if (!raw.length) return { error: "todos must be a non-empty array." };
  if (raw.length > 12) return { error: "Keep the checklist to 12 steps or fewer." };
  const allowed = new Set(["pending", "in_progress", "completed"]);
  const todos = [];
  let inProgress = 0;
  for (const item of raw) {
    const content = String((item && item.content) || "").trim();
    const status = String((item && item.status) || "pending");
    if (!content) return { error: "Every todo needs content." };
    if (!allowed.has(status)) return { error: `Invalid todo status "${status}".` };
    if (status === "in_progress") inProgress += 1;
    todos.push({ content: content.slice(0, 200), status });
  }
  if (inProgress > 1) return { error: "Only one todo may be in_progress at a time." };
  return {
    todos,
    total: todos.length,
    completed: todos.filter((t) => t.status === "completed").length,
  };
}
