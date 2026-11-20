# PR Radar

An Orca plugin that shows your open GitHub PRs next to the Notion tickets they belong to, so you can see what needs you, what is ready to merge, and what is stuck, and jump straight into the right workspace.

## What you get

- **One list, sorted by priority.** Your PRs (from `gh`) joined with your Kanban tickets (from Notion), each with ticket status, CI state and review state.
- **Lanes** you can filter by: *Needs me*, *Ready to merge*, *Waiting on review*, *No PR yet*, *Drafts*, *Out of sync* (a PR with no ticket, or a merged PR whose ticket is not moved on).
- **Stacked PRs.** Several open PRs on one ticket render as a single group on a timeline, ordered by the `-N` in the title (else PR number). A PR that is blocked by a failing PR below it is flagged.
- **Reviews.** Read review threads and review comments, reply, resolve and reopen, react, and re-request review. Review bodies with no thread can be resolved too (they are hidden on GitHub as "Resolved").
- **Open.** Creates an Orca workspace for a PR or ticket, or reuses the one that already exists, and starts your agent in it. See [Worktrees](#worktrees).
- **Change ticket status** from the list.
- **Agent chat** for a row's workspace, read from the agent's transcript.
- **Settings dialog.** Every value can be changed later, so a wrong id never leaves you stuck.

## Requirements

- Orca `>= 1.4.259`
- [`gh`](https://cli.github.com) logged in, with access to the repo
- The `orca` CLI on `PATH`
- A Notion integration token that has been shared with your Kanban database

## Install

```sh
orca plugin dev load .                       # prints a fingerprint
orca plugin dev load . --approve <fingerprint>
orca plugin open local.pr-radar              # or the PR Radar entry in the right sidebar
```

## Screenshots

<table>
  <tr>
    <td valign="top" width="33%"><img src="https://github.com/user-attachments/assets/5eeefeec-57cb-405a-bff9-c528b59f26c8" alt="PR list"></td>
    <td valign="top" width="33%"><img src="https://github.com/user-attachments/assets/799f2a9c-15d2-43b4-8745-d6e5c3d13f0d" alt="Reviews"></td>
    <td valign="top" width="33%"><img src="https://github.com/user-attachments/assets/5de9949f-7ee8-47b3-9269-5102f8d357c2" alt="Open"></td>
  </tr>
</table>


## Setup

There are no personal defaults. The first time something is missing, the panel asks for it, one box at a time:

| Setting | What to enter |
| --- | --- |
| GitHub repo | `owner/name` (a GitHub URL is accepted) |
| Your name in Notion | The name in the ticket's **Engineers** property. Only your tickets are listed. |
| Orca project | The name of the Orca project that new workspaces are created in |
| Notion Kanban database | The board's database id or URL (a data source id also works) |
| Notion view *(optional)* | A saved view id or `?v=` URL. Tickets of that view that have no PR yet are listed, and its Sprint filter sets the sprint. |
| Notion token | Your integration token |

Answers are stored in the plugin's encrypted secrets. A value filled in under the plugin's own settings wins and shows as locked in the dialog. `agent` (default `claude`) is the agent started for Open and is only set in the plugin settings.

Open **⚙ Settings** at any time to fix a value. Leaving the token field empty keeps the saved token.

### Notion database

The board must have these properties, with these names: `Engineers`, `Sprint`, `Status`, `Priority`. The ticket key (`ENGR-123`) is read from the PR title, so PR titles should contain it, e.g. `feat(scope): add thing [ENGR-123]`.

Notion's API distinguishes a database id from a data source id. Paste either; the plugin resolves a database id to its data source.

## Worktrees

Each PR uses only the worktree checked out on its own head branch. If one exists, Open starts a new agent in it. If not, Open creates a workspace with a clean name (the ticket key plus the title) and checks out the PR branch. It never creates a `-2` suffixed worktree.

Ticket rows with no PR match a sibling PR's worktree on the same ticket, then any worktree whose name or branch contains the ticket key.

## Layout

```
orca-plugin.json   manifest and settings
panel/index.html   the UI (vanilla HTML/JS, no build step)
src/worker.ts      Orca worker: gh, git, orca CLI, secrets, host API
src/api.ts         the routes the panel calls
src/github.ts      open PRs, CI and review state
src/reviews.ts     review threads, replies, resolve, reactions
src/notion.ts      tickets, views, statuses
src/mismatch.ts    "Out of sync" detection
src/worktrees.ts   PR/ticket to worktree matching
src/chat.ts        agent transcript reading
```

The panel talks to the worker with one request, `api`: its `fetch("/api/…")` calls are shimmed to `orca.plugin.request("api", …)`.

## Develop

```sh
npm install
npx tsc -p .                                          # type check
node --test $(ls src/*.test.ts | grep -v worker)      # unit tests
orca plugin test .                                    # everything, including worker.test.ts
orca plugin validate .
```

`worker.test.ts` imports the `orca` package, so it only runs under `orca plugin test .`.

## Not verified yet

- Running inside Orca end to end: panel rendering, the fetch shim, host calls.
- `workspace.create` has no branch field. A `workspace.create.before` hook sets `branch` to the PR head so a new workspace lands on it. Whether Orca accepts an existing remote branch there is untested.
- Chat reply types into the first terminal of the workspace.
- Hiding a review body as "Resolved" has not been tried against GitHub.

## License

MIT
