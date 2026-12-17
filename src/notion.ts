const API = "https://api.notion.com/v1";
const VERSION = "2025-09-03";

export interface Ticket {
  ticket: string;
  ttitle: string;
  notion: string;
  status: string | null;
  sprint: string | null;
  /** Every sprint the ticket is in (carried-over tickets list several). */
  sprints: string[];
  /** "P0".."P5" (emoji stripped), or null. */
  priority: string | null;
  engineers: string[];
  /** Notion page icon: an emoji, or an image URL. */
  icon: string | null;
}

interface Page {
  url?: string;
  icon?: { type?: string; emoji?: string; external?: { url?: string }; file?: { url?: string }; custom_emoji?: { url?: string } } | null;
  properties?: Record<string, any>;
}

/** "Sprint 130 (11/11-11/24)" -> "Sprint 130". */
export function shortSprint(name: string | undefined): string | null {
  if (!name) return null;
  const m = /^Sprint \d+/.exec(name);
  return m ? m[0] : name;
}

export function parseTicket(page: Page): Ticket | null {
  const p = page.properties ?? {};
  const id = p.id?.unique_id;
  if (!id || typeof id.number !== "number" || !page.url) return null;
  const title = (p.Projects?.title ?? []).map((t: { plain_text?: string }) => t.plain_text ?? "").join("");
  const sprints: { name: string }[] = p.Sprint?.multi_select ?? [];
  // Latest sprint = highest number; carried-over tickets list several.
  const latest = [...sprints].sort((a, b) => num(b.name) - num(a.name))[0];
  return {
    ticket: `${id.prefix ?? "ENGR"}-${id.number}`,
    ttitle: title,
    icon: iconOf(page.icon),
    notion: page.url,
    status: p.Status?.select?.name ?? p.Status?.status?.name ?? null,
    sprint: shortSprint(latest?.name),
    sprints: sprints.flatMap((x) => shortSprint(x.name) ?? []),
    engineers: (p.Engineers?.people ?? []).map((u: { name?: string }) => u.name ?? "").filter(Boolean),
    priority: /^P\d/.exec(p.Priority?.select?.name ?? "")?.[0] ?? null,
  };
}
const num = (s: string) => Number(/\d+/.exec(s)?.[0] ?? -1);

export function ticketNumber(key: string): number {
  return Number(key.replace(/^\D+/, ""));
}

export async function fetchTickets(keys: string[], token: string, ds: string): Promise<Map<string, Ticket>> {
  const out = new Map<string, Ticket>();
  const numbers = [...new Set(keys.map(ticketNumber))].filter((n) => Number.isInteger(n));
  if (!numbers.length) return out;
  const filter =
    numbers.length === 1
      ? { property: "id", unique_id: { equals: numbers[0] } }
      : { or: numbers.map((n) => ({ property: "id", unique_id: { equals: n } })) };
  const res = await fetch(`${API}/data_sources/${ds}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": VERSION, "Content-Type": "application/json" },
    body: JSON.stringify({ filter, page_size: 100 }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(`Notion ${res.status}: ${body.message ?? res.statusText}`);
  }
  const body = (await res.json()) as { results: Page[] };
  for (const page of body.results) {
    const t = parseTicket(page);
    if (t) out.set(t.ticket, t);
  }
  return out;
}

async function notion(path: string, token: string, body?: unknown, method = body ? "POST" : "GET"): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": VERSION, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(`Notion ${res.status}: ${b.message ?? res.statusText}`);
  }
  return res.json();
}

/** A data source id from either kind of id: a database id (what the Notion URL and "Copy link" give) is mapped to its first data source. */
export async function resolveDataSource(id: string, token: string, viewId?: string): Promise<string> {
  try {
    await notion(`/data_sources/${id}`, token);
    return id;
  } catch (e) {
    let db: { object?: string; data_sources?: { id?: string }[] };
    try { db = await notion(`/databases/${id}`, token); } catch { throw e; } // neither: report the first error
    const ds = db.data_sources?.[0]?.id;
    if (ds) return ds;
    // The database answered without a data source: ask the saved view, which knows the one it shows.
    if (viewId) {
      const v = await notion(`/views/${viewId}`, token).catch(() => null);
      const fromView = v?.data_source_id ?? v?.parent?.data_source_id;
      if (typeof fromView === "string") return fromView;
    }
    throw new Error(`Notion returned no data source for that id (it answered as "${db.object ?? "unknown"}", keys: ${Object.keys(db).join(", ")}). Is it the board's database, not a page?`);
  }
}

/** The sprint a view is filtered to ("Sprint 130"), read from its Sprint quick filter, or null. */
export function sprintOfView(view: { quick_filters?: Record<string, any>; filter?: unknown }): string | null {
  const hit = Object.values(view.quick_filters ?? {}).find((f) => typeof f?.multi_select?.contains === "string");
  return hit ? shortSprint(hit.multi_select.contains) : null;
}

export async function viewSprint(viewId: string, token: string): Promise<string | null> {
  return sprintOfView(await notion(`/views/${viewId}`, token));
}

/** Page ids a saved view shows right now (the view applies its own filters, quick filters and sorts). */
export async function viewPageIds(viewId: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i++) {
    const r = await notion(`/views/${viewId}/queries`, token, { page_size: 100, start_cursor: cursor });
    ids.push(...(r.results as { id: string }[]).map((p) => p.id));
    if (!r.has_more) break;
    cursor = r.next_cursor;
  }
  return ids;
}

/** Run `fn` over `items` with a small concurrency cap (Notion allows about 3 requests per second). */
async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Tickets shown by the given views, de-duplicated, in view order. */
export async function fetchViewTickets(viewIds: string[], token: string): Promise<Ticket[]> {
  const perView = await Promise.all(viewIds.map((v) => viewPageIds(v, token)));
  const ids = [...new Set(perView.flat())];
  const pages = await pool(ids, 3, (id) => notion(`/pages/${id}`, token) as Promise<Page>);
  return pages.flatMap((p) => parseTicket(p) ?? []);
}

function iconOf(i: Page["icon"]): string | null {
  if (!i) return null;
  return i.emoji ?? i.external?.url ?? i.file?.url ?? i.custom_emoji?.url ?? null;
}

/** Page id (32 hex) at the end of a Notion page URL. */
export function pageIdOfUrl(url: string): string | null {
  return /([0-9a-f]{32})$/i.exec(url.split(/[?#]/)[0] ?? "")?.[1] ?? null;
}

/** Status names from a data source schema, in board order. */
export function statusOptionsOf(ds: { properties?: Record<string, any> }): string[] {
  const s = ds.properties?.Status;
  const opts: { name?: string }[] = s?.select?.options ?? s?.status?.options ?? [];
  return opts.flatMap((o) => (o.name ? [o.name] : []));
}

export async function fetchStatusOptions(token: string, ds: string): Promise<string[]> {
  return statusOptionsOf(await notion(`/data_sources/${ds}`, token));
}

/** Sets a ticket's Status (a select property). The caller validates `status` against the schema. */
export async function setTicketStatus(pageUrl: string, status: string, token: string): Promise<void> {
  const id = pageIdOfUrl(pageUrl);
  if (!id) throw new Error("Cannot read the Notion page id from the ticket URL.");
  await notion(`/pages/${id}`, token, { properties: { Status: { select: { name: status } } } }, "PATCH");
}
