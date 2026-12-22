import { test } from "node:test";
import assert from "node:assert/strict";
import { mapMerge, mapReview, rollupCi, ticketFrom, toRow, type GhPr } from "./github.ts";

test("rollupCi: fail beats pending beats pass", () => {
  assert.equal(rollupCi([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "SKIPPED" }]), "pass");
  assert.equal(rollupCi([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "SUCCESS" }]), "pending");
  assert.equal(rollupCi([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }]), "fail");
  assert.equal(rollupCi([{ __typename: "StatusContext", state: "PENDING" }]), "pending");
  assert.equal(rollupCi([{ __typename: "StatusContext", state: "ERROR" }]), "fail");
  assert.equal(rollupCi(null), "pass");
});

test("mapReview", () => {
  const b = { isDraft: false, mergedAt: null };
  assert.equal(mapReview({ ...b, reviewDecision: "APPROVED" }), "approved");
  assert.equal(mapReview({ ...b, reviewDecision: "CHANGES_REQUESTED" }), "changes");
  assert.equal(mapReview({ ...b, reviewDecision: "REVIEW_REQUIRED" }), "required");
  assert.equal(mapReview({ ...b, isDraft: true, reviewDecision: "" }), "none");
  assert.equal(mapReview({ ...b, mergedAt: "2026-11-12T00:00:00Z", reviewDecision: "APPROVED" }), "merged");
});

test("mapMerge", () => {
  assert.equal(mapMerge({ mergeable: "MERGEABLE", mergedAt: null }), "clean");
  assert.equal(mapMerge({ mergeable: "CONFLICTING", mergedAt: null }), "conflict");
  assert.equal(mapMerge({ mergeable: "UNKNOWN", mergedAt: null }), "unknown");
  assert.equal(mapMerge({ mergeable: "UNKNOWN", mergedAt: "x" }), "merged");
});

test("ticketFrom: title first, then branch, case-insensitive", () => {
  assert.equal(ticketFrom("docs: x [ENGR-11115]", "main"), "ENGR-11115");
  assert.equal(ticketFrom("no id", "feat/engr-12-thing"), "ENGR-12");
  assert.equal(ticketFrom("none", "none"), null);
});

test("toRow maps a PR", () => {
  const p: GhPr = {
    number: 1260, title: "perf: cache", isDraft: true, reviewDecision: "REVIEW_REQUIRED",
    statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
    reviewRequests: [{ login: "reviewer1" }, { name: "Team", slug: "backend" }],
    mergeable: "MERGEABLE", headRefName: "perf/enrollment", baseRefName: "perf/base",
  };
  const r = toRow(p);
  assert.deepEqual([r.pr, r.ticket, r.ci, r.review, r.merge, r.merged], [1260, null, "pass", "none", "clean", false]);
  assert.deepEqual(r.reviewers, ["reviewer1", "backend"]);
});
