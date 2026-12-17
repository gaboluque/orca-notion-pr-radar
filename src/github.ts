import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const FIELDS =
  "number,title,isDraft,reviewDecision,statusCheckRollup,reviewRequests,mergeable,headRefName,baseRefName,mergedAt";

export type Ci = "pass" | "fail" | "pending";
export type Review = "approved" | "changes" | "required" | "none" | "merged";
export type Merge = "clean" | "conflict" | "unknown" | "merged";

export interface PrRow {
  /** null for a ticket with no PR yet (a ticket-only row). */
  pr: number | null;
  branch: string | null;
  /** Branch this PR targets; chains stacked PRs. */
  base?: string | null;
  title: string;
  ticket: string | null;
  ttitle: string | null;
  icon: string | null;
  notion: string | null;
  status: string | null;
  sprint: string | null;
  sprints?: string[];
  priority: string | null;
  draft: boolean;
  ci: Ci;
  review: Review;
  reviewers: string[];
  merge: Merge;
  merged: boolean;
}

interface Check {
  __typename?: string;
  status?: string;
  conclusion?: string;
  state?: string;
}
export interface GhPr {
  number: number;
  title: string;
  isDraft: boolean;
  reviewDecision: string;
  statusCheckRollup: Check[] | null;
  reviewRequests: { login?: string; name?: string; slug?: string }[] | null;
  mergeable: string;
  headRefName: string;
  baseRefName?: string;
  mergedAt?: string | null;
}

const BAD = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

export function rollupCi(checks: Check[] | null): Ci {
  let pending = false;
  for (const c of checks ?? []) {
    if (c.__typename === "StatusContext") {
      if (c.state && BAD.has(c.state)) return "fail";
      if (c.state === "PENDING" || c.state === "EXPECTED") pending = true;
    } else {
      if (c.conclusion && BAD.has(c.conclusion)) return "fail";
      if (c.status && c.status !== "COMPLETED") pending = true;
    }
  }
  return pending ? "pending" : "pass";
}

export function mapReview(p: Pick<GhPr, "reviewDecision" | "isDraft" | "mergedAt">): Review {
  if (p.mergedAt) return "merged";
  if (p.reviewDecision === "APPROVED") return "approved";
  if (p.reviewDecision === "CHANGES_REQUESTED") return "changes";
  return p.isDraft ? "none" : "required";
}

export function mapMerge(p: Pick<GhPr, "mergeable" | "mergedAt">): Merge {
  if (p.mergedAt) return "merged";
  if (p.mergeable === "MERGEABLE") return "clean";
  if (p.mergeable === "CONFLICTING") return "conflict";
  return "unknown";
}

export function ticketFrom(...texts: string[]): string | null {
  for (const t of texts) {
    const m = /ENGR-\d+/i.exec(t);
    if (m) return m[0].toUpperCase();
  }
  return null;
}

export function toRow(p: GhPr): PrRow {
  return {
    pr: p.number,
    branch: p.headRefName,
    base: p.baseRefName ?? null,
    title: p.title,
    ticket: ticketFrom(p.title, p.headRefName),
    ttitle: null,
    icon: null,
    notion: null,
    status: null,
    sprint: null,
    priority: null,
    draft: p.isDraft,
    ci: rollupCi(p.statusCheckRollup),
    review: mapReview(p),
    reviewers: (p.reviewRequests ?? []).map((r) => r.login ?? r.slug ?? r.name ?? "").filter(Boolean),
    merge: mapMerge(p),
    merged: Boolean(p.mergedAt),
  };
}

async function gh(args: string[]): Promise<string> {
  try {
    const { stdout } = await run("gh", args, { maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } catch (e) {
    const err = e as { code?: string; stderr?: string };
    if (err.code === "ENOENT") throw new Error("gh CLI not found. Install it and run `gh auth login`.");
    throw new Error(`gh failed: ${(err.stderr ?? "").trim() || String(e)}`);
  }
}

export async function fetchMyPrs(repo: string, now = new Date()): Promise<PrRow[]> {
  const since = new Date(now.getTime() - 7 * 86400_000).toISOString().slice(0, 10);
  const base = ["pr", "list", "--repo", repo, "--author", "@me", "--json", FIELDS, "--limit", "100"];
  const [open, merged] = await Promise.all([
    gh([...base, "--state", "open"]),
    gh([...base, "--state", "merged", "--search", `merged:>=${since}`]),
  ]);
  return [...(JSON.parse(open) as GhPr[]), ...(JSON.parse(merged) as GhPr[])].map(toRow);
}
