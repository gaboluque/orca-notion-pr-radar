/** Matching a PR or ticket to an existing Orca workspace. Pure: the worker feeds it `workspace.list` rows. */
export interface Worktree {
  id: string;
  path: string;
  displayName: string;
  branch: string;
  isMainWorktree: boolean;
  isArchived: boolean;
  comment?: string;
}
export interface Target {
  /** null for a ticket with no PR yet. */
  pr: number | null;
  branch: string | null;
  ticket: string | null;
  /** Head branches of every PR on the same ticket (this PR's included). */
  siblingBranches: string[];
  /** The whole stack: `branch` is the top PR's, and a worktree on any sibling will do (top first). */
  stack?: boolean;
  /** Human name for a new worktree: the PR title, else the ticket title. */
  label?: string;
}

export const worktreeKey = (t: Pick<Target, "pr" | "ticket">) => t.ticket ?? `pr-${t.pr}`; // a target always has a ticket or a PR

const bare = (b: string) => b.replace(/^refs\/heads\//, "");

/**
 * Existing worktree for this target, strongest evidence first:
 * A PR: only a worktree on its head branch. No PR (ticket row): 1. a sibling PR's branch (same ticket),
 * 2. the key (ENGR-n or pr-n) in its name or branch.
 */
export function pickWorktree(list: Worktree[], t: Target): Worktree | null {
  const live = list.filter((w) => !w.isMainWorktree && !w.isArchived && w.branch);
  const byBranch = (b: string) => live.find((w) => bare(w.branch) === b);
  const key = worktreeKey(t).toLowerCase();
  // A PR has its own branch, so only its own worktree counts: stacked PRs share a ticket but not a worktree.
  if (t.branch && !t.stack) return byBranch(t.branch) ?? null;
  return (
    t.siblingBranches.map(byBranch).find(Boolean) ??
    live.find((w) => `${w.displayName} ${w.branch} ${w.comment ?? ""}`.toLowerCase().includes(key)) ??
    null
  );
}

/** Name for a new workspace. It starts with the key so `pickWorktree` finds it again (workspace.create has no comment field). */
export function workspaceName(t: Target): string {
  const key = worktreeKey(t);
  const title = (t.label ?? "").replace(/\s*\[ENGR-\d+\]\s*$/i, "").replace(/\s+/g, " ").trim().slice(0, 80);
  return title ? `${key} ${title}` : key;
}
