/** The radar's HTTP routes, as plain functions: the panel's fetch shim sends {method, path, query, body} here. */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchMyPrs } from "./github.ts";
import { fetchStatusOptions, resolveDataSource, fetchTickets, fetchViewTickets, setTicketStatus, viewSprint } from "./notion.ts";
import { withFlags } from "./mismatch.ts";
import { commentOwner, fetchReviews, myLogin, replyToThread, requestReview, reviewOwner, setReaction, setReviewResolved, setThreadResolved, threadOwner } from "./reviews.ts";
import { readChat, readChatStatus } from "./chat.ts";
import { pickWorktree, workspaceName, worktreeKey, type Target, type Worktree } from "./worktrees.ts";

/** Raw plugin settings: "" when unset. `need()` falls back to what the setup box saved. */
export interface Settings { engineerName: string; viewIds: string; project: string; agent: string; repo: string; notionDb: string }
export interface Env {
  host: (method: string, params?: Record<string, unknown>) => Promise<any>;
  /** The `orca` CLI. Used to start agents: the host `agent.launch` loses the prompt when Orca cannot tell the agent is up. */
  cli: (args: string[]) => Promise<string>;
  /** `git -C <dir> <args>`. */
  git: (dir: string, args: string[]) => Promise<string>;
  settings: () => Promise<Settings>;
  token: () => Promise<string | null>;
  setToken: (t: string) => Promise<void>;
  /** Values saved by the setup box (plugin storage). */
  saved: (key: string) => Promise<string | null>;
  save: (key: string, value: string) => Promise<void>;
}
export interface Req { method: string; path: string; query: Record<string, string>; body?: any }
export interface Res { status: number; body: unknown }

const TTL_MS = 60_000;
const MAX_MESSAGE = 20_000;

export const NO_TOKEN = "Notion token missing: paste it into the setup box.";
/** Settings with no default: the panel asks for each one the first time it is missing. */
export const SETUP_FIELDS = {
  repo: "GitHub repo whose PRs are listed (owner/name).",
  engineerName: "Your name as it appears under Engineers in Notion.",
  project: "Name of the Orca project (repository) where workspaces are created.",
  notionDb: "Notion id or URL of the Kanban board (database or data source).",
} as const;
export type SetupField = keyof typeof SETUP_FIELDS;
/** Saved by the same box, but empty is fine: your saved Notion views (their tickets without a PR are listed, and the first sets the sprint). */
const OPTIONAL_FIELDS = ["viewIds"] as const;
const isSaveable = (k: string): k is SetupField | (typeof OPTIONAL_FIELDS)[number] => k in SETUP_FIELDS || (OPTIONAL_FIELDS as readonly string[]).includes(k);
export const NEED_SETUP = "Setup needed";
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** Cleans and checks a value from the setup box; throws a message the box can show. */
const dashed = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toLowerCase();

export function parseSetup(key: SetupField | "viewIds", raw: string): string {
  let v = raw.trim();
  if (key === "viewIds") {
    // Ids or view URLs (`...?v=<id>`), comma-separated. Empty clears them.
    return v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
      const hex = (/[?&]v=([0-9a-f-]{32,36})/i.exec(x)?.[1] ?? x).replace(/-/g, "").match(/^[0-9a-f]{32}$/i)?.[0];
      if (!hex) throw new Error(`"${x.slice(0, 40)}" is not a Notion view id or URL (copy the view link).`);
      return dashed(hex);
    }).join(",");
  }
  if (key === "repo") {
    v = v.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (!REPO_RE.test(v)) throw new Error("Use the form owner/name, e.g. acme/app.");
  } else if (key === "notionDb") {
    const hex = v.replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0];
    if (!hex) throw new Error("That does not look like a Notion id: expect 32 hex characters.");
    v = dashed(hex);
  } else if (!v) throw new Error("Cannot be empty.");
  return v;
}

/** Plain JSON only: drops `undefined` fields (the host's request channel rejects the whole reply otherwise). */
export const plain = (body: unknown): unknown => (body === undefined ? null : JSON.parse(JSON.stringify(body)));

export function createApi(env: Env) {
  let cache: { at: number; data: unknown } | null = null;
  let reviewCache: { at: number; data: unknown } | null = null;

  async function token() {
    const t = await env.token();
    if (!t) throw new Error(NO_TOKEN);
    return t;
  }

  /** The plugin setting wins, else the value saved by the setup box, else ask. */
  async function need(key: SetupField) {
    const v = (await env.settings())[key].trim() || (await env.saved(key))?.trim();
    if (!v) throw new Error(`${NEED_SETUP} (${key}): ${SETUP_FIELDS[key]}`);
    return v;
  }
  const repo = () => need("repo");

  async function prs(force: boolean) {
    if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.data as any[];
    const s = await env.settings();
    const rp = await repo();
    const me = (await need("engineerName")).toLowerCase();
    const ds = await need("notionDb");
    const data = await fetchMyPrs(rp);
    const tk = await token();
    const tickets = await fetchTickets(data.flatMap((p) => (p.ticket ? [p.ticket] : [])), tk, ds);
    const mine = data.filter((p) => {
      const t = p.ticket ? tickets.get(p.ticket) : undefined;
      return !t || t.engineers.some((e) => e.toLowerCase() === me); // no-ticket PRs are mine by GitHub author
    });
    data.length = 0;
    data.push(...mine);
    for (const p of data) {
      const t = p.ticket ? tickets.get(p.ticket) : undefined;
      if (t) Object.assign(p, { ttitle: t.ttitle, icon: t.icon, notion: t.notion, status: t.status, sprint: t.sprint, sprints: t.sprints, priority: t.priority });
      else p.ticket = null;
    }
    const have = new Set(data.flatMap((p) => (p.ticket ? [p.ticket] : [])));
    const views = (s.viewIds.trim() || (await env.saved("viewIds")) || "").split(",").map((v) => v.trim()).filter(Boolean);
    const sprint = views.length ? await viewSprint(views[0], tk) : null;
    if (sprint) {
      const keep = data.filter((p) => !p.ticket || p.sprint === sprint || p.sprints?.includes(sprint));
      data.length = 0;
      data.push(...keep);
    }
    for (const t of await fetchViewTickets(views, tk)) {
      if (have.has(t.ticket)) continue;
      data.push({
        pr: null, branch: null, title: t.ttitle, ticket: t.ticket, ttitle: t.ttitle, icon: t.icon, notion: t.notion,
        status: t.status, sprint: t.sprint, sprints: t.sprints, priority: t.priority, draft: false, ci: "pass", review: "none",
        reviewers: [], merge: "unknown", merged: false,
      });
    }
    for (const p of data) if (p.pr !== null) Object.assign(p, { url: `https://github.com/${rp}/pull/${p.pr}` });
    const flagged = withFlags(data);
    cache = { at: Date.now(), data: flagged };
    return flagged as any[];
  }

  async function reviews(force: boolean) {
    if (!force && reviewCache && Date.now() - reviewCache.at < TTL_MS) return reviewCache.data as Record<number, { who: string }[]>;
    const list = await prs(false);
    const data = await fetchReviews(await repo(), list.flatMap((p) => (p.pr !== null && !p.merged ? [p.pr] : [])));
    reviewCache = { at: Date.now(), data };
    return data as Record<number, { who: string }[]>;
  }

  async function projectWorkspaces(): Promise<{ project: { id: string; name: string }; trees: Worktree[] }> {
    const name = await need("project");
    const { projects } = await env.host("project.list");
    const project = (projects as { id: string; name: string; kind: string }[]).find((p) => p.kind === "git" && p.name.toLowerCase() === name.toLowerCase());
    if (!project) throw new Error(`No Orca project named "${name}". Fix the Orca project setting.`);
    const { workspaces } = await env.host("workspace.list");
    const trees = (workspaces as { id: string; kind: string; name: string; path: string; branch: string | null; projectId?: string | null }[])
      .filter((w) => w.kind === "worktree" && w.projectId === project.id && w.branch)
      .map((w): Worktree => ({
        id: w.id, path: w.path, displayName: w.name, branch: w.branch as string,
        isMainWorktree: /^(main|master)$/.test((w.branch as string).replace(/^refs\/heads\//, "")),
        isArchived: false,
      }));
    return { project, trees };
  }

  /** `id` is a PR number ("1260") or, for a ticket with no PR, its key ("ENGR-12000"). */
  async function targetFor(id: string): Promise<Target> {
    const list = await prs(false);
    const p = list.find((x) => String(x.pr ?? x.ticket) === id);
    if (!p) throw new Error(`${id} not found in the current list.`);
    const siblingBranches = (p.ticket ? list.filter((x: any) => x.ticket === p.ticket) : [p]).flatMap((x: any) => (x.branch ? [x.branch] : []));
    return { pr: p.pr, branch: p.branch, ticket: p.ticket, siblingBranches, label: (p.pr != null ? p.title : p.ttitle) || p.ttitle || p.title || undefined };
  }

  /** `agent launch` types into the workspace's first terminal and refuses when it is already live: then open a fresh terminal tab and start the agent there. */
  async function launchAgent(agent: string, path: string, text: string) {
    const check = (out: string) => {
      let r: any;
      try { r = JSON.parse(out); } catch { return; }
      if (r && r.ok === false) throw new Error(`Orca refused: ${r.error?.message ?? out.slice(0, 300)}`);
    };
    try {
      check(await env.cli(["agent", "launch", "--agent", agent, "--worktree", `path:${path}`, "--prompt", text, "--surface", "terminal", "--focus", "--json"]));
    } catch (e) {
      if (!String((e as Error)?.message ?? e).includes("agent_launch_pane_already_live")) throw e;
      const dir = await mkdtemp(join(tmpdir(), "pr-radar-"));
      const file = join(dir, "prompt.md");
      await writeFile(file, text, "utf8");
      check(await env.cli(["terminal", "create", "--worktree", `path:${path}`, "--title", agent, "--command", `${agent} "$(cat '${file}')"`, "--focus", "--keep-open", "--json"]));
    }
  }

  async function sendToOrca(t: Target, message: string) {
    const text = message.trim();
    if (!text) throw new Error("Message is empty.");
    if (text.length > MAX_MESSAGE) throw new Error("Message is too long.");
    const s = await env.settings();
    const { trees } = await projectWorkspaces();
    const existing = pickWorktree(trees, t);
    const check = (out: string) => {
      let r: any;
      try { r = JSON.parse(out); } catch { return; }
      if (r && r.ok === false) throw new Error(`Orca refused: ${r.error?.message ?? out.slice(0, 300)}`);
    };
    if (existing) {
      await launchAgent(s.agent, existing.path, text);
      return { action: "reused", worktree: existing.displayName };
    }
    const name = workspaceName(t);
    const key = worktreeKey(t);
    // Never let Orca pick the branch: it suffixes "-2" when the name exists on origin. Create plain, then check the PR branch out.
    const out = await env.cli(["worktree", "create", "--repo", `name:${await need("project")}`, "--name", name, "--comment", key, "--no-parent", "--json"]);
    check(out);
    const made = JSON.parse(out)?.result?.worktree as { path?: string; branch?: string } | undefined;
    if (!made?.path) throw new Error("Orca created the workspace but returned no path.");
    // Orca also suffixes when the folder name is taken (e.g. an archived worktree). Refuse that: undo and say why.
    const base = made.path.split("/").pop() ?? "";
    const slug = name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (base.startsWith(slug) && /^-\d+$/.test(base.slice(slug.length))) {
      await env.cli(["worktree", "rm", "--worktree", `path:${made.path}`, "--force", "--delete-branch", "--json"]).catch(() => {});
      throw new Error(`A workspace folder named "${slug}" already exists (archived?). Remove it in Orca, then retry.`);
    }
    if (t.branch) {
      await env.git(made.path, ["fetch", "origin", t.branch]);
      await env.git(made.path, ["checkout", "-B", t.branch, `origin/${t.branch}`]);
      const temp = made.branch?.replace(/^refs\/heads\//, "");
      if (temp && temp !== t.branch) await env.git(made.path, ["branch", "-D", temp]).catch(() => {});
    }
    await launchAgent(s.agent, made.path, text);
    return { action: "created", worktree: name };
  }

  async function terminalFor(w: Worktree) {
    const { terminals } = await env.host("terminal.list", { workspaceId: w.id });
    const t = (terminals as { id: string }[])[0];
    if (!t) throw new Error("No live terminal in that workspace. Open it in Orca first.");
    return t.id;
  }

  async function mineOpen(pr: number) {
    return (await prs(false)).some((p) => p.pr === pr && !p.merged);
  }

  // The host's request channel only carries plain JSON: an `undefined` field (e.g. `rid` on an approval) fails the whole reply.
  const ok = (body: unknown): Res => ({ status: 200, body: plain(body) });

  async function route(r: Req): Promise<Res> {
    const { method, path, query, body } = r;
    const POST = method === "POST";
    if (path === "/api/prs") return ok(await prs("refresh" in query));
    if (path === "/api/reviews") return ok(await reviews("refresh" in query));
    if (path === "/api/setup" && !POST) {
      const s = await env.settings();
      const values: Record<string, string> = {}, locked: string[] = [];
      for (const k of [...Object.keys(SETUP_FIELDS), ...OPTIONAL_FIELDS] as (SetupField | "viewIds")[]) {
        if (s[k].trim()) { values[k] = s[k].trim(); locked.push(k); } // a plugin setting wins over the saved value
        else values[k] = (await env.saved(k))?.trim() ?? "";
      }
      return ok({ values, locked, token: Boolean(await env.token()) });
    }
    if (path === "/api/me") return ok({ login: await myLogin() });
    if (path === "/api/statuses") return ok({ statuses: await fetchStatusOptions(await token(), await need("notionDb")) });
    if (path === "/api/orca/worktree") {
      const t = await targetFor(String(query.id));
      const w = pickWorktree((await projectWorkspaces()).trees, t);
      return ok({ key: worktreeKey(t), existing: w ? { name: w.displayName, branch: w.branch.replace(/^refs\/heads\//, "") } : null });
    }
    if (path === "/api/orca/send" && POST) return ok(await sendToOrca(await targetFor(String(body?.id)), String(body?.message ?? "")));
    if (path === "/api/chat") {
      const w = pickWorktree((await projectWorkspaces()).trees, await targetFor(String(query.id)));
      return ok(w ? { worktree: w.displayName, chat: await readChat(w.path) } : { worktree: null, chat: null });
    }
    if (path === "/api/chats") {
      const list = await prs(false);
      const { trees } = await projectWorkspaces();
      const chats: Record<string, unknown> = {};
      const workspaces: string[] = [];
      for (const p of list) {
        const sib = (p.ticket ? list.filter((x: any) => x.ticket === p.ticket) : [p]).flatMap((x: any) => (x.branch ? [x.branch] : []));
        const w = pickWorktree(trees, { pr: p.pr, branch: p.branch, ticket: p.ticket, siblingBranches: sib });
        if (w) workspaces.push(String(p.pr ?? p.ticket));
        const status = w && (await readChatStatus(w.path));
        if (status) chats[String(p.pr ?? p.ticket)] = status;
      }
      return ok({ chats, workspaces });
    }
    // Route Orca's window to this row's workspace. No agent is started and nothing is typed.
    if (path === "/api/orca/open" && POST) {
      const w = pickWorktree((await projectWorkspaces()).trees, await targetFor(String(body?.id)));
      if (!w) throw new Error("No workspace for this row yet.");
      await env.host("workspace.open", { workspaceId: w.id });
      return ok({ ok: true, worktree: w.displayName });
    }
    if (path === "/api/chat/send" && POST) {
      const text = String(body?.message ?? "").trim();
      if (!text) throw new Error("Message is empty.");
      if (text.length > MAX_MESSAGE) throw new Error("Message is too long.");
      const w = pickWorktree((await projectWorkspaces()).trees, await targetFor(String(body?.id)));
      if (!w) throw new Error("No worktree for this row yet.");
      await env.host("terminal.sendText", { terminalId: await terminalFor(w), text, enter: true });
      return ok({ ok: true });
    }
    if (path === "/api/notion/status" && POST) {
      const tk = await token();
      const row = (await prs(false)).find((x) => x.ticket && x.ticket === String(body?.ticket));
      if (!row?.notion) throw new Error(`${body?.ticket} is not in the current list.`);
      const status = String(body?.status ?? "");
      if (!(await fetchStatusOptions(tk, await need("notionDb"))).includes(status)) throw new Error(`Unknown status "${status}".`);
      await setTicketStatus(row.notion, status, tk);
      cache = null;
      return ok({ ticket: row.ticket, from: row.status, to: status });
    }
    if ((path === "/api/reviews/reply" || path === "/api/reviews/resolve") && POST) {
      const rid = String(body?.review ?? "");
      if (rid && path.endsWith("/resolve")) { // a review body: no thread, resolved by hiding it
        const owner = await reviewOwner(rid);
        if (!owner || owner.repo.toLowerCase() !== (await repo()).toLowerCase() || !(await mineOpen(owner.pr))) throw new Error("That review is not on one of your open PRs.");
        await setReviewResolved(rid, body?.resolved !== false);
        reviewCache = null;
        return ok({ ok: true });
      }
      const id = String(body?.thread ?? "");
      const owner = id ? await threadOwner(id) : null;
      if (!owner || owner.repo.toLowerCase() !== (await repo()).toLowerCase() || !(await mineOpen(owner.pr))) throw new Error("That thread is not on one of your open PRs.");
      if (path.endsWith("/reply")) await replyToThread(id, String(body?.body ?? ""));
      if (path.endsWith("/resolve") || body?.resolve === true) await setThreadResolved(id, body?.resolved !== false);
      reviewCache = null;
      return ok({ ok: true });
    }
    if (path === "/api/reviews/react" && POST) {
      const id = String(body?.comment ?? "");
      const owner = id ? await commentOwner(id) : null;
      if (!owner || owner.repo.toLowerCase() !== (await repo()).toLowerCase() || !(await mineOpen(owner.pr))) throw new Error("That comment is not on one of your open PRs.");
      await setReaction(id, String(body?.content ?? ""), body?.on !== false);
      reviewCache = null;
      return ok({ ok: true });
    }
    if (path === "/api/reviews/rerequest" && POST) {
      const pr = Number(body?.pr), login = String(body?.login ?? "");
      const items = (await reviews(false))[pr] ?? [];
      if (!(await mineOpen(pr)) || !items.some((i) => i.who === login) || login === (await myLogin())) throw new Error("Can only re-request someone who reviewed your open PR.");
      await requestReview(await repo(), pr, login);
      reviewCache = null;
      cache = null;
      return ok({ ok: true });
    }
    if (path === "/api/setup/token" && POST) {
      const t = String(body?.token ?? "").trim();
      if (!/^[\w-]{20,}$/.test(t)) throw new Error("That does not look like a Notion token.");
      await env.setToken(t);
      cache = null;
      return ok({ ok: true });
    }
    const field = path.match(/^\/api\/setup\/(\w+)$/)?.[1];
    if (field && isSaveable(field) && POST) {
      let value = parseSetup(field, String(body?.value ?? ""));
      // Accept a database id too: check it with Notion and keep the data source id the API needs.
      if (field === "notionDb") value = await resolveDataSource(value, await token(), (() => { try { return parseSetup("viewIds", String(body?.view ?? "")).split(",")[0] || undefined; } catch { return undefined; } })());
      await env.save(field, value);
      cache = null;
      reviewCache = null;
      return ok({ ok: true });
    }
    return { status: 404, body: { error: `No route ${method} ${path}` } };
  }

  return async (r: Req): Promise<Res> => {
    try {
      return await route(r);
    } catch (e) {
      return { status: 502, body: { error: String(e instanceof Error ? e.message : e) } };
    }
  };
}
