# PR Radar (Orca plugin)

One priority-sorted table of your GitHub PRs (one GitHub repo, via `gh`) joined with your Notion
Engineering Kanban tickets. Review handling (reply, resolve, re-request), an agent chat per row, and
"Work on this" / "Address in Orca" that create or reuse a workspace.

Same code as `../pr-radar` (the localhost app): `src/{github,notion,mismatch,reviews,chat}.ts` are copies.
The routes of `pr-radar/src/server.ts` live in `src/api.ts`; the panel's `fetch("/api/…")` is shimmed to
`orca.plugin.request("api", …)`; Orca actions use the host API instead of the `orca` CLI.

## Try it

```sh
orca plugin dev load .            # prints a fingerprint
orca plugin dev load . --approve <fingerprint>
orca plugin open local.pr-radar   # or the PR Radar entry in the right sidebar
```

No setting has a personal default. The first time one is missing the panel asks for it, one box at a time:
GitHub repo (`owner/name`), your name in Notion, the Orca project name, the Notion Kanban data source id, then the
Notion token. Answers are kept in the plugin's encrypted secrets; the plugin's settings (same names) win when filled in.
Optional settings: the agent (`claude`) and extra Notion view ids. Needs `gh` logged in.

Stacked PRs of one ticket are grouped. Each PR uses only the worktree on its own branch; "Work on this" creates a clean-named one when missing (never a `-2` suffix) and otherwise opens a new agent in the existing one.

## Not verified yet

- Anything inside a running Orca: panel rendering, the fetch shim, host calls.
- `workspace.create` has no branch field. A `workspace.create.before` hook sets `branch` to the PR head
  so a new workspace lands on it; whether Orca accepts an existing remote branch there is untested.
- Chat reply types into the first terminal of the workspace (the CLI version picked the most recent one).
