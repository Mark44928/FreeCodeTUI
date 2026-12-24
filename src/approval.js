// Shared tool approval gate. The TUI installs a hook that prompts the user;
// tests and headless callers run without a hook and are auto-approved.
let approvalHook = null;

export function setApprovalHook(fn) {
  approvalHook = typeof fn === "function" ? fn : null;
}

export async function requestApproval(request) {
  if (!approvalHook) return true;
  try {
    return (await approvalHook(request)) === true;
  } catch {
    return false;
  }
}
