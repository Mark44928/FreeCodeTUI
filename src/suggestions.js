// Coding starter prompts: a pool across categories, rolled into a handful per
// empty chat (one per category), with GitHub prompts only when a token is set.
// Picking one fills the composer; the agent can then inspect the workspace.

export const SUGGESTION_POOL = [
  // repo understanding
  { label: "Explain this repo", prompt: "Inspect this repository and explain its architecture, main entry points, and how to run/test it.", cat: "repo" },
  { label: "Map the codebase", prompt: "List the main modules in this workspace, what each does, and how they connect.", cat: "repo" },
  { label: "Find the entry point", prompt: "Find the main entry point of this project and trace one request/command through the code.", cat: "repo" },
  { label: "Write AGENTS.md", prompt: "Inspect this repository and write a concise AGENTS.md with build/test/lint commands, architecture, and conventions.", cat: "repo" },
  { label: "Onboarding guide", prompt: "Create a short onboarding guide for a new developer joining this repository.", cat: "repo" },
  // bug fixes
  { label: "Find a bug to fix", prompt: "Inspect the code for likely bugs or edge cases, pick the safest real one, fix it, and run the relevant tests.", cat: "debug" },
  { label: "Fix failing tests", prompt: "Run the test suite, find the first failure, diagnose the root cause, and fix it.", cat: "debug" },
  { label: "Explain this error", prompt: "I'll paste an error or stack trace next. Find the relevant code in the workspace and explain the fix.", cat: "debug" },
  { label: "Harden an edge case", prompt: "Find an input/edge case in this repo that is not handled, add a focused test for it, and fix it.", cat: "debug" },
  // features
  { label: "Add a small feature", prompt: "Suggest one small useful feature for this project, then implement it with tests.", cat: "feature" },
  { label: "Add CLI flags", prompt: "Inspect the CLI entry point and add a useful flag with help text and a test.", cat: "feature" },
  { label: "Add a config option", prompt: "Find where config/settings live and add one small useful option with persistence and tests.", cat: "feature" },
  // tests
  { label: "Add missing tests", prompt: "Find the most important untested code path in this repo and add focused tests for it.", cat: "test" },
  { label: "Increase coverage safely", prompt: "Add meaningful tests for the core logic without over-mocking; run them and report results.", cat: "test" },
  { label: "Write regression test", prompt: "I'll describe a bug next. Write a failing regression test first, then fix the code.", cat: "test" },
  // refactor & review
  { label: "Review my changes", prompt: "Review the current git diff for bugs, edge cases, and maintainability issues. Do not edit yet; give a prioritized list.", cat: "review" },
  { label: "Refactor this file", prompt: "Pick the most tangled file in the workspace and propose/apply a small safe refactor with tests.", cat: "refactor" },
  { label: "Remove dead code", prompt: "Look for unused functions/imports in the workspace and remove only what is clearly dead, then run tests.", cat: "refactor" },
  { label: "Improve error handling", prompt: "Find a place where errors are swallowed or misreported and improve error handling with tests.", cat: "refactor" },
  // git
  { label: "Summarize uncommitted work", prompt: "Inspect git status and git diff, then summarize what changed and flag anything risky.", cat: "git" },
  { label: "Write commit message", prompt: "Inspect the staged/unstaged diff and suggest a clear commit message, then ask before committing.", cat: "git" },
  { label: "Check branch health", prompt: "Show git status, recent commits, and any merge/rebase risks in this repository.", cat: "git" },
  // docs & quality
  { label: "Update README", prompt: "Inspect the project and update README.md to match the current features and commands.", cat: "docs" },
  { label: "Add docstrings", prompt: "Find the most complex exported function and add concise documentation comments where they clarify behavior.", cat: "docs" },
  { label: "Check accessibility", prompt: "Inspect the UI code for accessibility issues (keyboard, labels, contrast) and fix the clearest one.", cat: "quality" },
  { label: "Performance pass", prompt: "Find one obvious performance issue in the workspace, explain it, and make a measured safe improvement.", cat: "quality" },
  // explore & shell
  { label: "List largest files", prompt: "Find the 10 largest tracked source files in this repository and give a one-line summary of each.", cat: "shell" },
  { label: "Audit dependencies", prompt: "Inspect package/dependency files and report outdated or risky dependencies without changing anything yet.", cat: "shell" },
  { label: "Find TODOs", prompt: "Search the workspace for TODO/FIXME/HACK comments, group them by file, and suggest the top 3 to tackle.", cat: "shell" },
  // github (only rolled when a GitHub MCP token is set)
  { label: "Triage open issues", prompt: "List the open issues in my most recently active GitHub repository and group them by theme. Use the GitHub tools.", cat: "github" },
  { label: "Summarize open PRs", prompt: "Summarize the open pull requests in my GitHub repos: title, age, and what's blocking each. Use the GitHub tools.", cat: "github" },
  { label: "Repo health check", prompt: "Check a GitHub repo's open issues and recent commits and flag anything stale. Use the GitHub tools.", cat: "github" },
];

// Fisher-Yates shuffle, then take `count` prompts from different categories so
// the starter set spans capabilities. GitHub prompts stay out unless a token
// is configured.
export function rollSuggestions({ github = false, count = 6 } = {}) {
  const pool = [...SUGGESTION_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const picked = [];
  const seen = new Set();
  for (const s of pool) {
    if (picked.length >= count) break;
    if (s.cat === "github" && !github) continue;
    if (seen.has(s.cat)) continue;
    seen.add(s.cat);
    picked.push(s);
  }
  return picked;
}
