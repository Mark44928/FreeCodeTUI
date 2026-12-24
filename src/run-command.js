// Local shell command tool, TUI-only: the browser build cannot spawn processes.
// Every call is confirmed by the user in the app; core callers without a hook
// (tests/tools) still get the same timeout, cwd validation and output cap.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { requestApproval } from "./approval.js";
import { workspaceRoot } from "./workspace.js";

const MAX_OUTPUT = 12000;
const MAX_COMMAND = 8000;
const DEFAULT_TIMEOUT = 10000;
const MAX_TIMEOUT = 15000;

export const RUN_COMMAND_TOOL = {
  type: "function",
  function: {
    name: "run_command",
    description:
      "Run a non-interactive shell command on the user's local machine (TUI only). Use for inspecting files, git status, tests, or other terminal work the user asks for. The user confirms each command before it runs; output is capped and commands time out.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run. Non-interactive; stdin is not connected." },
        cwd: { type: "string", description: "Working directory (defaults to the TUI's current directory; ~ expands to home)." },
        timeout_ms: { type: "number", description: "Timeout in milliseconds (default 10000, max 15000)." },
      },
      required: ["command"],
    },
  },
};

function clip(text) {
  const s = String(text || "");
  if (s.length <= MAX_OUTPUT) return { text: s, truncated: false };
  return { text: s.slice(0, MAX_OUTPUT) + `\n…[truncated ${s.length - MAX_OUTPUT} chars]`, truncated: true };
}

function resolveCwd(input) {
  let cwd = String(input || "").trim() || workspaceRoot();
  const home = process.env.HOME || "";
  if (home) {
    if (cwd === "~") cwd = home;
    else if (cwd.startsWith("~/")) cwd = path.join(home, cwd.slice(2));
  }
  cwd = path.resolve(cwd);
  try {
    if (!fs.statSync(cwd).isDirectory()) return { error: `Not a directory: ${cwd}` };
  } catch {
    return { error: `Directory not found: ${cwd}` };
  }
  return { cwd };
}

export async function runCommandTool(args = {}) {
  const command = String(args.command || "").trim();
  if (!command) return { error: "No command provided." };
  if (command.length > MAX_COMMAND) return { error: `Command too long (max ${MAX_COMMAND} characters).` };
  const resolved = resolveCwd(args.cwd);
  if (resolved.error) return resolved;
  const cwd = resolved.cwd;
  const ok = await requestApproval({ kind: "command", command, cwd });
  if (!ok) return { error: "Command cancelled by user." };
  const timeout = Math.max(500, Math.min(MAX_TIMEOUT, Math.floor(Number(args.timeout_ms)) || DEFAULT_TIMEOUT));
  const shell = process.env.SHELL || "bash";
  const env = { ...process.env, TERM: "dumb" };
  return await new Promise((resolve) => {
    execFile(
      shell,
      ["-lc", command],
      {
        cwd,
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        encoding: "utf8",
        env,
        killSignal: "SIGKILL",
      },
      (err, stdout, stderr) => {
        const out = clip(stdout);
        const errOut = clip(stderr);
        if (err && err.killed) {
          resolve({
            error: `Command timed out after ${timeout}ms.`,
            command,
            cwd,
            stdout: out.text,
            stderr: errOut.text,
          });
          return;
        }
        if (err && err.code === "ENOENT") {
          resolve({ error: `Shell not found: ${shell}` });
          return;
        }
        if (err && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          resolve({ error: "Command output exceeded 4 MB.", command, cwd, stdout: out.text, stderr: errOut.text });
          return;
        }
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        const result = { command, cwd, exit_code: code, stdout: out.text, stderr: errOut.text };
        if (out.truncated || errOut.truncated) result.truncated = true;
        resolve(result);
      }
    );
  });
}
