import { test } from "node:test";
import assert from "node:assert/strict";
import { isDone, mismatch } from "./mismatch.ts";
import type { PrRow } from "./github.ts";

const row = (o: Partial<PrRow>): PrRow => ({
  pr: 1, branch: "b", base: "main", title: "t", ticket: "ENGR-1", ttitle: "x", icon: null, notion: "u", status: "In Review",
  sprint: null, priority: null, draft: false, ci: "pass", review: "required", reviewers: [], merge: "clean", merged: false, ...o,
});

test("open PR with no ticket is flagged", () => {
  const p = row({ ticket: null, status: null });
  assert.match(mismatch(p, [p])!, /No ENGR ticket/);
});

test("merged PR with no ticket is not flagged", () => {
  const p = row({ ticket: null, merged: true });
  assert.equal(mismatch(p, [p]), null);
});

test("merged PR, ticket not done: flagged", () => {
  const p = row({ pr: 1219, merged: true, status: "Ready for refinement", ticket: "ENGR-12110" });
  assert.match(mismatch(p, [p])!, /#1219 is merged but ENGR-12110 is still “Ready for refinement”/);
});

test("merged PR, ticket done: not flagged", () => {
  const p = row({ merged: true, status: "Live in prod 🚀" });
  assert.equal(mismatch(p, [p]), null);
});

test("merged PR with an open sibling on the same ticket: not flagged", () => {
  const merged = row({ pr: 1205, merged: true, status: "In Progress", ticket: "ENGR-11989" });
  const open = row({ pr: 1260, status: "In Progress", ticket: "ENGR-11989" });
  assert.equal(mismatch(merged, [merged, open]), null);
});

test("merged PR, sibling also merged: flagged", () => {
  const a = row({ pr: 1, merged: true, status: "Testing" });
  const b = row({ pr: 2, merged: true, status: "Testing" });
  assert.ok(mismatch(a, [a, b]));
});

test("open PR with ticket: not flagged", () => {
  const p = row({});
  assert.equal(mismatch(p, [p]), null);
});

test("isDone", () => {
  for (const s of ["Live in prod 🚀", "Complete", "Archived", "Won't do"]) assert.ok(isDone(s), s);
  for (const s of ["In Review", "Testing", "Ready for release", null]) assert.ok(!isDone(s), String(s));
});
