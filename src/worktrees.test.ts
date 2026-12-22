import { test } from "node:test";
import assert from "node:assert/strict";
import { pickWorktree, workspaceName, worktreeKey, type Worktree } from "./worktrees.ts";

const wt = (id: string, displayName: string, branch: string, o: Partial<Worktree> = {}): Worktree =>
  ({ id, path: `/w/${id}`, displayName, branch, isMainWorktree: false, isArchived: false, ...o });

const LIST = [
  wt("main", "main", "main", { isMainWorktree: true }),
  wt("a", "[backend] patient index optimization", "perf/provider-enrollment-cache"),
  wt("b", "ENGR-11990 labels", "pharmacy-labels"),
  wt("old", "old engr-11989 try", "x/old", { isArchived: true }),
];
const target = { pr: 1260, branch: "perf/provider-enrollment-cache", ticket: "ENGR-11989", siblingBranches: ["perf/provider-enrollment-cache", "perf/other"] };

test("worktreeKey: ticket, else pr-<n>", () => {
  assert.equal(worktreeKey({ pr: 5, ticket: "ENGR-1" }), "ENGR-1");
  assert.equal(worktreeKey({ pr: 5, ticket: null }), "pr-5");
});
test("pickWorktree: own head branch wins, refs/heads prefix tolerated", () => {
  assert.equal(pickWorktree(LIST, target)?.id, "a");
  assert.equal(pickWorktree([wt("z", "x", "refs/heads/perf/provider-enrollment-cache")], target)?.id, "z");
});
test("pickWorktree: a PR never borrows a sibling PR's worktree (stacked PRs)", () => {
  assert.equal(pickWorktree(LIST, { ...target, branch: "perf/preload" }), null);
});
test("pickWorktree: ticket row uses sibling branch, then key in name; ignores main and archived", () => {
  assert.equal(pickWorktree(LIST, { pr: null, branch: null, ticket: "ENGR-11989", siblingBranches: ["perf/provider-enrollment-cache"] })?.id, "a");
  assert.equal(pickWorktree(LIST, { pr: null, branch: null, ticket: "ENGR-11990", siblingBranches: [] })?.id, "b");
  assert.equal(pickWorktree(LIST, { pr: null, branch: null, ticket: "ENGR-11989", siblingBranches: [] }), null);
});
test("workspaceName: key first so the next lookup finds it", () => {
  const t = { pr: 1, branch: null, ticket: "ENGR-7", siblingBranches: [], label: "Fix thing  [ENGR-7]" };
  assert.equal(workspaceName(t), "ENGR-7 Fix thing");
  assert.equal(pickWorktree([wt("n", workspaceName(t), "feat/x")], t)?.id, "n");
});
test("pickWorktree: a stack takes the top PR's worktree, else any sibling's", () => {
  const stack = { ...target, branch: "perf/top", stack: true, siblingBranches: ["perf/top", "perf/provider-enrollment-cache"] };
  assert.equal(pickWorktree(LIST, stack)?.id, "a");
  assert.equal(pickWorktree([...LIST, wt("t", "x", "perf/top")], stack)?.id, "t");
});
