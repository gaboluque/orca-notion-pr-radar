import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface ReviewItem {
  who: string;
  state: string;
  at: string;
  where: string;
  text: string;
  resolved: boolean;
  /** GraphQL thread id: only thread comments can be replied to or resolved. */
  /** Last lines of the diff above the commented line (plus the line), like GitHub's inline preview. */
  hunk?: string;
  /** Who wrote the last message in the thread (you, once you replied: then it waits on the reviewer). */
  last?: string;
  thread?: string;
  /** GraphQL id of a review body (no thread): resolved by hiding it as "resolved", like GitHub's Hide menu. */
  rid?: string;
  /** GraphQL id of the first comment of the thread (what reactions attach to). */
  cid?: string;
  reactions?: Reaction[];
  replies?: { who: string; text: string; at: string; cid?: string; reactions?: Reaction[] }[];
  /** Epoch ms, for "new since you last looked". */
  ts: number;
}

/** GitHub's reaction set: the emoji picker offers exactly these. */
export const REACTIONS = ["THUMBS_UP", "THUMBS_DOWN", "LAUGH", "HOORAY", "CONFUSED", "HEART", "ROCKET", "EYES"] as const;
export type ReactionContent = (typeof REACTIONS)[number];
export interface Reaction { content: ReactionContent; n: number; mine: boolean }
interface ReactionGroup { content: ReactionContent; viewerHasReacted: boolean; reactors: { totalCount: number } }
const toReactions = (g?: ReactionGroup[] | null): Reaction[] =>
  (g ?? []).filter((x) => x.reactors.totalCount > 0).map((x) => ({ content: x.content, n: x.reactors.totalCount, mine: x.viewerHasReacted }));

interface Comment {
  id?: string;
  reactionGroups?: ReactionGroup[] | null;
  author: { login: string } | null;
  body: string;
  createdAt: string;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
  pullRequestReview?: { state: string } | null;
  diffHunk?: string | null;
}
interface Thread { id?: string; isResolved: boolean; comments: { nodes: Comment[] } }
interface Review {
  id?: string;
  isMinimized?: boolean; author: { login: string } | null; body: string; state: string; submittedAt: string | null }
export interface GqlPr { reviewThreads: { nodes: Thread[] }; reviews: { nodes: Review[] } }

const LABEL: Record<string, string> = {
  CHANGES_REQUESTED: "Changes requested",
  APPROVED: "Approved",
  COMMENTED: "Comment",
};

export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d}d ago`;
}

/** GitHub comment HTML -> plain markdown. Drops bot button blocks ("Fix in Cursor"), keeps <details> summaries as bold lines. */
export const clean = (b: string) => b
  .replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<div>\s*<a [^>]*cursor\.com[\s\S]*?<\/div>/gi, "")
  .replace(/<picture>[\s\S]*?<\/picture>/gi, "")
  .replace(/<summary>([\s\S]*?)<\/summary>/gi, "\n**$1**\n")
  .replace(/<\/?(sup|sub|details|div|br|p|a|img|source|picture)\b[^>]*>/gi, "\n")
  .replace(/&nbsp;/g, " ")
  .replace(/\n{3,}/g, "\n\n")
  .trim();
const isBotBoilerplate = (b: string) => (/BUGBOT_REVIEW/.test(b) && /no new issues/i.test(b)) || /^Stale Bugbot comment/i.test(b.replace(/<!--[\s\S]*?-->/g, "").trim());

const HUNK_LINES = 6; // 5 lines of context + the commented line
const snippet = (h?: string | null) => (h ? h.split("\n").filter((l) => !l.startsWith("@@")).slice(-HUNK_LINES).join("\n") : "");

/** Thread comments (with resolved flag) plus review bodies, newest first. Text is untrusted: the page escapes it. */
export function toItems(pr: GqlPr, now = Date.now()): ReviewItem[] {
  const items: (ReviewItem & { ts: number })[] = [];
  for (const t of pr.reviewThreads.nodes) {
    const [c, ...rest] = t.comments.nodes;
    if (!c) continue;
    const line = c.line ?? c.originalLine;
    items.push({
      who: c.author?.login ?? "ghost",
      state: LABEL[c.pullRequestReview?.state ?? ""] ?? "Comment",
      at: ago(c.createdAt, now),
      where: c.path ? `${c.path}${line ? ":" + line : ""}` : "",
      text: clean(c.body),
      resolved: t.isResolved,
      hunk: snippet(c.diffHunk),
      last: rest.at(-1)?.author?.login ?? c.author?.login ?? "ghost",
      thread: t.id,
      cid: c.id,
      reactions: toReactions(c.reactionGroups),
      replies: rest.map((r) => ({ who: r.author?.login ?? "ghost", text: clean(r.body), at: ago(r.createdAt, now), cid: r.id, reactions: toReactions(r.reactionGroups) })),
      ts: Date.parse(c.createdAt),
    });
  }
  for (const r of pr.reviews.nodes) {
    const text = clean(r.body);
    if (!text || isBotBoilerplate(r.body)) continue;
    items.push({
      who: r.author?.login ?? "ghost",
      state: LABEL[r.state] ?? "Comment",
      at: ago(r.submittedAt, now),
      where: "",
      text,
      resolved: r.state === "APPROVED" || !!r.isMinimized,
      rid: r.state === "APPROVED" ? undefined : r.id,
      ts: Date.parse(r.submittedAt ?? "") || 0,
    });
  }
  return items.sort((a, b) => b.ts - a.ts);
}

export function buildQuery(numbers: number[]): string {
  const safe = numbers.filter((n) => Number.isInteger(n) && n > 0);
  const body = safe
    .map(
      (n) => `p${n}: pullRequest(number: ${n}) {
      reviewThreads(first: 100) { nodes { id isResolved comments(first: 30) { nodes { id reactionGroups { content viewerHasReacted reactors { totalCount } } author { login } body createdAt path line originalLine diffHunk pullRequestReview { state } } } } }
      reviews(first: 50) { nodes { id isMinimized author { login } body state submittedAt } }
    }`,
    )
    .join("\n");
  return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${body} } }`;
}

export async function fetchReviews(repo: string, numbers: number[]): Promise<Record<number, ReviewItem[]>> {
  if (!numbers.length) return {};
  const [owner, name] = repo.split("/");
  let stdout: string;
  try {
    ({ stdout } = await run(
      "gh",
      ["api", "graphql", "-f", `query=${buildQuery(numbers)}`, "-f", `owner=${owner}`, "-f", `name=${name}`],
      { maxBuffer: 32 * 1024 * 1024 },
    ));
  } catch (e) {
    // gh exits non-zero when any one alias errors (e.g. a PR that no longer resolves) but still prints the data
    // for the rest: keep it, so one bad PR does not blank the reviews of every other PR.
    const partial = (e as { stdout?: string }).stdout;
    if (!partial || !(JSON.parse(partial)?.data?.repository)) {
      throw new Error(`gh graphql failed: ${((e as { stderr?: string }).stderr ?? "").trim() || String(e)}`);
    }
    stdout = partial;
  }
  const repoData = JSON.parse(stdout).data.repository as Record<string, GqlPr | null>;
  const out: Record<number, ReviewItem[]> = {};
  for (const n of numbers) {
    const pr = repoData[`p${n}`];
    out[n] = pr ? toItems(pr) : [];
  }
  return out;
}

type Gh = (args: string[]) => Promise<string>;
const ghApi: Gh = async (args) => {
  try {
    return (await run("gh", args, { maxBuffer: 8 * 1024 * 1024 })).stdout;
  } catch (e) {
    throw new Error(`gh failed: ${((e as { stderr?: string }).stderr ?? "").trim() || String(e)}`);
  }
};
const gql = (gh: Gh, query: string, vars: Record<string, string>) =>
  gh(["api", "graphql", "-f", `query=${query}`, ...Object.entries(vars).flatMap(([k, v]) => ["-f", `${k}=${v}`])]);

/** Which repo and PR a review thread belongs to (null if the id is not a review thread). */
export async function threadOwner(id: string, gh: Gh = ghApi): Promise<{ repo: string; pr: number } | null> {
  const out = JSON.parse(await gql(gh, "query($id: ID!) { node(id: $id) { ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } } } }", { id }));
  const pr = out.data?.node?.pullRequest;
  return pr ? { repo: pr.repository.nameWithOwner, pr: pr.number } : null;
}

export async function replyToThread(id: string, body: string, gh: Gh = ghApi): Promise<void> {
  const text = body.trim();
  if (!text) throw new Error("Reply is empty.");
  if (text.length > 20_000) throw new Error("Reply is too long.");
  await gql(gh, "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $id, body: $body}) { comment { id } } }", { id, body: text });
}

/** Which repo and PR a review comment belongs to (null if the id is not a review comment). */
export async function commentOwner(id: string, gh: Gh = ghApi): Promise<{ repo: string; pr: number } | null> {
  const out = JSON.parse(await gql(gh, "query($id: ID!) { node(id: $id) { ... on PullRequestReviewComment { pullRequest { number repository { nameWithOwner } } } } }", { id }));
  const pr = out.data?.node?.pullRequest;
  return pr ? { repo: pr.repository.nameWithOwner, pr: pr.number } : null;
}

/** Add or remove my emoji reaction on a review comment (visible on GitHub). */
export async function setReaction(id: string, content: string, on: boolean, gh: Gh = ghApi): Promise<void> {
  if (!(REACTIONS as readonly string[]).includes(content)) throw new Error("Unknown reaction.");
  const m = on ? "addReaction" : "removeReaction";
  await gql(gh, `mutation($id: ID!, $c: ReactionContent!) { ${m}(input: {subjectId: $id, content: $c}) { reaction { content } } }`, { id, c: content });
}

export async function setThreadResolved(id: string, resolved: boolean, gh: Gh = ghApi): Promise<void> {
  const m = resolved ? "resolveReviewThread" : "unresolveReviewThread";
  await gql(gh, `mutation($id: ID!) { ${m}(input: {threadId: $id}) { thread { id } } }`, { id });
}

let me: string | null = null;
/** The gh-authenticated GitHub login (cached). */
export async function myLogin(gh: Gh = ghApi): Promise<string> {
  return (me ??= (await gh(["api", "user", "-q", ".login"])).trim());
}

/** Ask a reviewer to look again (GitHub re-request). */
export async function requestReview(repo: string, pr: number, login: string, gh: Gh = ghApi): Promise<void> {
  if (!/^[A-Za-z0-9-]+$/.test(login)) throw new Error("Bad reviewer login.");
  await gh(["api", "-X", "POST", `repos/${repo}/pulls/${pr}/requested_reviewers`, "-f", `reviewers[]=${login}`]);
}

/** Which repo and PR a review (body) belongs to (null if the id is not a review). */
export async function reviewOwner(id: string, gh: Gh = ghApi): Promise<{ repo: string; pr: number } | null> {
  const out = JSON.parse(await gql(gh, "query($id: ID!) { node(id: $id) { ... on PullRequestReview { pullRequest { number repository { nameWithOwner } } } } }", { id }));
  const pr = out.data?.node?.pullRequest;
  return pr ? { repo: pr.repository.nameWithOwner, pr: pr.number } : null;
}

/** A review body has no thread to resolve, so "resolve" hides it as resolved (GitHub's own way) and "reopen" unhides it. */
export async function setReviewResolved(id: string, resolved: boolean, gh: Gh = ghApi): Promise<void> {
  if (resolved) await gql(gh, "mutation($id: ID!) { minimizeComment(input: {subjectId: $id, classifier: RESOLVED}) { minimizedComment { isMinimized } } }", { id });
  else await gql(gh, "mutation($id: ID!) { unminimizeComment(input: {subjectId: $id}) { unminimizedComment { isMinimized } } }", { id });
}
