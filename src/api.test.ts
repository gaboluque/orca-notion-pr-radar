import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createApi, NEED_SETUP, NO_TOKEN, plain, type Env } from "./api.ts";
import { toItems } from "./reviews.ts";

const settings = { engineerName: "", viewIds: "", project: "app", agent: "claude", repo: "", notionDb: "" };
const env = (o: Partial<Env> = {}): Env => ({
  host: async () => ({}), cli: async () => "{}", git: async () => "", settings: async () => settings, token: async () => null, setToken: async () => {}, saved: async (k) => ({ repo: "acme/app", notionDb: "0123abcd-4567-89ef-0123-456789abcdef" } as Record<string, string>)[k] ?? null, save: async () => {}, ...o,
});
const get = (path: string, query: Record<string, string> = {}) => ({ method: "GET", path, query });

test("unknown route is a 404", async () => {
  assert.equal((await createApi(env())(get("/api/nope"))).status, 404);
});

test("no Notion token: a 502 whose message the panel turns into the setup box", async () => {
  const r = await createApi(env())(get("/api/statuses"));
  assert.equal(r.status, 502);
  assert.equal((r.body as { error: string }).error, NO_TOKEN);
});

test("setup token: rejects junk, stores a plausible token", async () => {
  const saved: string[] = [];
  const api = createApi(env({ setToken: async (t) => void saved.push(t) }));
  assert.equal((await api({ method: "POST", path: "/api/setup/token", query: {}, body: { token: "nope" } })).status, 502);
  const good = "ntn_" + "a".repeat(30);
  assert.equal((await api({ method: "POST", path: "/api/setup/token", query: {}, body: { token: ` ${good} ` } })).status, 200);
  assert.deepEqual(saved, [good]);
});

test("GET on a write route does not run it", async () => {
  const calls: string[] = [];
  const api = createApi(env({ host: async (m) => void calls.push(m) as never }));
  assert.equal((await api(get("/api/orca/send"))).status, 404);
  assert.equal((await api(get("/api/chat/send"))).status, 404);
  assert.equal((await api(get("/api/orca/open"))).status, 404);
  assert.deepEqual(calls, []);
});

test("a missing setting is asked for by name", async () => {
  const r = await createApi(env({ saved: async () => null }))(get("/api/prs"));
  assert.equal(r.status, 502);
  assert.match((r.body as { error: string }).error, new RegExp(`^${NEED_SETUP} \\(repo\\): `));
});

test("setup/<field> saves a cleaned value and rejects junk", async () => {
  const saved: [string, string][] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch; // Notion accepts any id as a data source
  after(() => { globalThis.fetch = realFetch; });
  const api = createApi(env({ token: async () => "tok", save: async (k, v) => void saved.push([k, v]) }));
  const post = (f: string, value: string) => api({ method: "POST", path: `/api/setup/${f}`, query: {}, body: { value } });
  assert.equal((await post("repo", "https://github.com/acme/app.git")).status, 200);
  assert.equal((await post("repo", "not a repo")).status, 502);
  assert.equal((await post("notionDb", "https://www.notion.so/ws/0123ABCD456789EF0123456789ABCDEF?v=1")).status, 200);
  assert.equal((await post("notionDb", "nope")).status, 502);
  assert.equal((await post("engineerName", "  ")).status, 502);
  assert.equal((await post("project", " app ")).status, 200);
  assert.equal((await post("bogus", "x")).status, 404);
  assert.deepEqual(saved, [["repo", "acme/app"], ["notionDb", "0123abcd-4567-89ef-0123-456789abcdef"], ["project", "app"]]);
});

test("GET /api/setup returns current values, which are locked, and whether a token exists", async () => {
  const api = createApi(env({ settings: async () => ({ ...settings, project: "locked-app" }), token: async () => "t" }));
  const r = await api(get("/api/setup"));
  assert.deepEqual(r.body, {
    values: { repo: "acme/app", engineerName: "", project: "locked-app", notionDb: "0123abcd-4567-89ef-0123-456789abcdef", viewIds: "" },
    locked: ["project"],
    token: true,
  });
});

test("setup/notionDb turns a database id into its data source id", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) =>
    String(url).includes("/data_sources/") ? new Response('{"message":"nope"}', { status: 404 })
      : new Response('{"data_sources":[{"id":"ds-1"}]}', { status: 200 })) as typeof fetch;
  try {
    const saved: [string, string][] = [];
    const api = createApi(env({ token: async () => "tok", save: async (k, v) => void saved.push([k, v]) }));
    const r = await api({ method: "POST", path: "/api/setup/notionDb", query: {}, body: { value: "bbe0d7f6-4283-421a-ba6f-9f3a353a678e" } });
    assert.equal(r.status, 200);
    assert.deepEqual(saved, [["notionDb", "ds-1"]]);
  } finally { globalThis.fetch = realFetch; }
});

test("setup/viewIds accepts view links or ids, and empty clears", async () => {
  const saved: [string, string][] = [];
  const api = createApi(env({ save: async (k, v) => void saved.push([k, v]) }));
  const post = (value: string) => api({ method: "POST", path: "/api/setup/viewIds", query: {}, body: { value } });
  assert.equal((await post("https://www.notion.so/ws/0123abcd456789ef0123456789abcdef?v=AAAAAAAABBBBCCCCDDDDEEEEEEEEEEEE&p=x")).status, 200);
  assert.equal((await post("0123abcd-4567-89ef-0123-456789abcdef, ")).status, 200);
  assert.equal((await post("")).status, 200);
  assert.equal((await post("junk")).status, 502);
  assert.deepEqual(saved, [["viewIds", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"], ["viewIds", "0123abcd-4567-89ef-0123-456789abcdef"], ["viewIds", ""]]);
});

test("replies carry no undefined fields (an approval review has no rid): the host rejects the whole reply otherwise", () => {
  const items = toItems({ reviewThreads: { nodes: [] }, reviews: { nodes: [{ id: "r1", author: { login: "a" }, body: "LGTM", state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" }] } });
  assert.ok("rid" in items[0]);
  const out = plain({ 1: items }) as Record<string, object[]>;
  assert.ok(!("rid" in out[1][0]));
  assert.equal(plain(undefined), null);
});
