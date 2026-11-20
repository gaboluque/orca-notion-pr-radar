import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, buildQuery, toItems, type GqlPr } from "./reviews.ts";

const NOW = Date.parse("2026-11-13T18:00:00Z");

const pr: GqlPr = {
  reviewThreads: {
    nodes: [
      { isResolved: false, comments: { nodes: [{ author: { login: "reviewer1" }, body: "Retry only on 5xx.", createdAt: "2026-11-13T15:00:00Z", path: "app/copay.rb", line: 48, pullRequestReview: { state: "CHANGES_REQUESTED" } }] } },
      { isResolved: true, comments: { nodes: [{ author: { login: "ant" }, body: "nit", createdAt: "2026-11-12T10:00:00Z", path: "a.rb", line: null, originalLine: 7, pullRequestReview: { state: "COMMENTED" } }] } },
      { isResolved: false, comments: { nodes: [] } },
    ],
  },
  reviews: {
    nodes: [
      { author: { login: "cursor" }, body: "<!-- BUGBOT_REVIEW -->\n✅ Bugbot reviewed your changes and found no new issues!", state: "COMMENTED", submittedAt: "2026-11-13T13:47:00Z" },
      { author: { login: "ant" }, body: "", state: "APPROVED", submittedAt: "2026-11-13T09:00:00Z" },
      { author: { login: "reviewer1" }, body: "Please see inline.", state: "CHANGES_REQUESTED", submittedAt: "2026-11-13T15:00:30Z" },
    ],
  },
};

test("toItems: thread comments carry resolved flag, file:line and review state", () => {
  const items = toItems(pr, NOW);
  const t = items.find((i) => i.where === "app/copay.rb:48")!;
  assert.deepEqual([t.who, t.state, t.resolved, t.at], ["reviewer1", "Changes requested", false, "3h ago"]);
  const r = items.find((i) => i.where === "a.rb:7")!; // falls back to originalLine
  assert.equal(r.resolved, true);
});

test("toItems: drops empty/bot reviews, keeps human review bodies, newest first", () => {
  const items = toItems(pr, NOW);
  assert.equal(items.length, 3);
  assert.equal(items.some((i) => i.who === "cursor"), false);
  assert.equal(items[0].text, "Please see inline.");
  assert.equal(items[0].where, "");
});

test("toItems: drops stale Bugbot review bodies", () => {
  const stale: GqlPr = { reviewThreads: { nodes: [] }, reviews: { nodes: [{ author: { login: "cursor" }, body: "Stale Bugbot comment from a previous run.", state: "COMMENTED", submittedAt: "2026-11-13T13:00:00Z" }] } };
  assert.deepEqual(toItems(stale, NOW), []);
});

test("ago", () => {
  assert.equal(ago("2026-11-13T17:59:30Z", NOW), "1m ago");
  assert.equal(ago("2026-11-12T10:00:00Z", NOW), "1d ago".replace("1d ago", "yesterday"));
  assert.equal(ago("2026-11-10T18:00:00Z", NOW), "3d ago");
  assert.equal(ago(null, NOW), "");
});

test("buildQuery aliases each PR and rejects non-integers", () => {
  const q = buildQuery([12, 34, NaN, -1]);
  assert.match(q, /p12: pullRequest\(number: 12\)/);
  assert.match(q, /p34: pullRequest\(number: 34\)/);
  assert.doesNotMatch(q, /NaN|-1/);
});

test("clean: bot HTML becomes markdown, Fix-in-Cursor buttons dropped", async () => {
  const { clean } = await import("./reviews.ts");
  const out = clean('### T\n<details>\n<summary>Extra (1)</summary>\n\n- [a](https://x.y)\n</details>\n<div><a href="https://cursor.com/open?x" target="_blank"><picture><img alt="Fix"></picture></a>&nbsp;<a href="https://cursor.com/agents?y"><picture></picture></a></div>\n<sup>x</sup>');
  assert.ok(!/<|&nbsp;|cursor\.com/.test(out), out);
  assert.match(out, /\*\*Extra \(1\)\*\*/);
  assert.match(out, /### T/);
});

test("replyToThread / setThreadResolved: variables go as separate argv entries", async () => {
  const { replyToThread, setThreadResolved } = await import("./reviews.ts");
  const calls: string[][] = [];
  const gh = async (a: string[]) => { calls.push(a); return "{}"; };
  await replyToThread("T1", ' "; $(x) ', gh);
  assert.ok(calls[0].includes("body=\"; $(x)") && calls[0].includes("id=T1"));
  await setThreadResolved("T1", true, gh);
  assert.match(calls[1].find((x) => x.startsWith("query="))!, /resolveReviewThread/);
  await assert.rejects(replyToThread("T1", "  ", gh), /empty/);
});

test("toItems: last = who spoke last in the thread; requestReview sends one reviewer", async () => {
  const { requestReview } = await import("./reviews.ts");
  const th = { id: "T", isResolved: false, comments: { nodes: [
    { author: { login: "jen" }, body: "q", createdAt: "2026-01-01T00:00:00Z" },
    { author: { login: "me" }, body: "a", createdAt: "2026-01-01T01:00:00Z" },
  ] } };
  const it = toItems({ reviewThreads: { nodes: [th] }, reviews: { nodes: [] } } as unknown as GqlPr, NOW)[0];
  assert.equal(it.last, "me");
  const calls: string[][] = [];
  await requestReview("o/r", 7, "jen", async (a) => { calls.push(a); return ""; });
  assert.ok(calls[0].includes("repos/o/r/pulls/7/requested_reviewers") && calls[0].includes("reviewers[]=jen"));
  await assert.rejects(requestReview("o/r", 7, "x;rm", async () => ""), /Bad reviewer/);
});

test("setReaction: add/remove mutation, rejects unknown content; toItems maps reaction groups", async () => {
  const { setReaction, toItems } = await import("./reviews.ts");
  const calls: string[][] = [];
  const gh = async (a: string[]) => { calls.push(a); return "{}"; };
  await setReaction("C1", "EYES", true, gh);
  await setReaction("C1", "EYES", false, gh);
  assert.match(calls[0].find((x) => x.startsWith("query="))!, /addReaction/);
  assert.match(calls[1].find((x) => x.startsWith("query="))!, /removeReaction/);
  assert.ok(calls[0].includes("c=EYES") && calls[0].includes("id=C1"));
  await assert.rejects(setReaction("C1", "BOOM", true, gh), /Unknown/);
  const g = (content: string, n: number, mine: boolean) => ({ content, viewerHasReacted: mine, reactors: { totalCount: n } });
  const [it] = toItems({
    reviews: { nodes: [] },
    reviewThreads: { nodes: [{ id: "T", isResolved: false, comments: { nodes: [{ id: "C1", author: { login: "a" }, body: "x", createdAt: new Date().toISOString(), reactionGroups: [g("HEART", 2, true), g("EYES", 0, false)] }] } }] },
  } as never);
  assert.equal(it.cid, "C1");
  assert.deepEqual(it.reactions, [{ content: "HEART", n: 2, mine: true }]);
});
