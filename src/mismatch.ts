import type { PrRow } from "./github.ts";

const DONE = /live|complete|done|closed|archived|won't/i;

export const isDone = (status: string | null) => Boolean(status && DONE.test(status));

/** One warning per PR, or null. `all` is every PR in the list (open and recently merged). */
const NEEDS_PR = /^(reviewing|in review|pending merge|testing|in testing|ready to test|ready for release)$/i;

export function mismatch(p: PrRow, all: PrRow[]): string | null {
  if (p.pr === null) {
    return p.status && NEEDS_PR.test(p.status) ? `${p.ticket} is “${p.status}” but has no PR.` : null;
  }
  if (!p.ticket) {
    return p.merged ? null : "No ENGR ticket linked. Add the ID to the PR title or link it in Notion.";
  }
  if (p.merged && p.status && !isDone(p.status)) {
    // Another open PR on the same ticket means the ticket is rightly not done yet.
    const openSibling = all.some((o) => o !== p && o.ticket === p.ticket && !o.merged);
    if (!openSibling) return `PR #${p.pr} is merged but ${p.ticket} is still “${p.status}”. Move the ticket.`;
  }
  return null;
}

export function withFlags(rows: PrRow[]): (PrRow & { flag: string | null })[] {
  return rows.map((p) => ({ ...p, flag: mismatch(p, rows) }));
}
