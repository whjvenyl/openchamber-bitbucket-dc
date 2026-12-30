<p align="center">
  <img src="docs/bitbucket-mark.svg" width="88" alt="Bitbucket">
</p>

<h1 align="center">Bitbucket Data Center for OpenChamber</h1>

<p align="center">
  Bitbucket Data Center pull requests in OpenChamber's source board.<br>
  Read, review, merge, or hand the pull request to your agent without leaving the session.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-e8b74a"></a>
  <img alt="OpenChamber 2.12.1 or newer" src="https://img.shields.io/badge/OpenChamber-%E2%89%A5%202.12.1-6e7bd4">
  <img alt="version 0.2.16" src="https://img.shields.io/badge/version-0.2.16-e8b74a">
  <img alt="Bitbucket Data Center" src="https://img.shields.io/badge/Bitbucket-Data%20Center-2684ff">
</p>

![The native source board with a Bitbucket Data Center pull request](docs/native-board.png)

Bitbucket Data Center only. Bitbucket Cloud is no longer supported.

## A pull request, in the place you work

OpenChamber already knows your branch, your sessions and your agent. This extension connects that workspace to a self-hosted Bitbucket Data Center instance, so the pull request for the work is not in another browser tab.

- **The native source board has the whole conversation.** Open Bitbucket Data Center pull requests in OpenChamber's source board: title and description, branches, changed files and diff, commits, CI checks, reviewers, approvals and comments. Search by title and filter by people without leaving the list.
- **Review and write from the board.** Approve or request changes, withdraw your own approval, post and edit comments, reply to and resolve threads, add line-level review drafts and publish them with a review, update reviewers, edit the title or description, retarget, rebase, close or reopen, convert draft/ready, create pull requests and merge with a strategy the repository enables.
- **Changes and branch badges stay in step.** The branch you have checked out shows its pull request in branch badges and the native Changes comparison, with the same diffs and comments as the board.
- **Hand the PR to the agent.** Put a pull-request chip on the composer with its title, branches, description and diff. Long diffs are cut to fit, and the chip says so.
- **Work Status keeps the PR next to the branch.** Work Status shows the pull request of the checked-out branch with its title, CI status, approvals, requested changes and target branch, and offers the actions for your role in place. When a project has several repositories, it can show one line per repository on a feature branch.
- **Jira links stay optional.** If you use Jira Data Center, configure its base URL once and Jira keys from the branch, PR title or description become links in Work Status and in PR chips. No Jira token is copied into this extension.

## Install

1. OpenChamber **2.12.1 or newer**, connected to a Bitbucket Data Center instance over HTTPS. The OpenChamber host, not the browser, must be able to reach the server. A context path such as `https://example.com/bitbucket` works.
2. Open **Settings → Extensions** and add one of these URLs (or the zip attached to a release):

   - Latest release, updates with new versions: `https://github.com/whjvenyl/openchamber-bitbucket-dc#latest`
   - Pinned release: `https://github.com/whjvenyl/openchamber-bitbucket-dc#v0.2.16`
   - Development, follows `main`: `https://github.com/whjvenyl/openchamber-bitbucket-dc`

   `#latest` is a moving release channel. A version tag stays pinned. Without a fragment, a git install follows `main`.
3. Approve the permissions the dialog lists:
   - **files**: read the project's `.git` folder to find repositories and branches. Files are never written.
   - **local service**: a small loopback process that holds the server URL and token and calls the server. It runs with your user rights and can run `git` to resolve a project's Bitbucket remote, branch and commit.
   - **wake**: let an agent wait for Bitbucket CI, PR review or merge status. OpenChamber wakes the session once the wait fires.

## Connect

Create an **HTTP access token** in Bitbucket under Profile picture → Manage account → **HTTP access tokens** (older versions call them **Personal access tokens**). It needs access to the repositories and pull requests you want to see, and permission to list users if you want the reviewer picker to show all active instance users.

**Native Git host.** Open **Settings → Integrations → Bitbucket Data Center**, enter the server URL and token, and add the account.

<p align="center">
  <img src="docs/native-integration.png" width="640" alt="Settings → Integrations: Bitbucket Data Center account expanded in the provider list">
</p>

OpenChamber stores this account and uses it for the source board, branch badges, Changes comparison and pull-request writes. Multiple instances and accounts can be added here.

**Work Status.** Connect with the server URL and token in Work Status with **Settings**. The service keeps its own settings until OpenChamber exposes source-control accounts to guest surfaces, so this connection is separate from the native provider account today. Work Status uses one Data Center server.

Upgrading from the older Cloud/Data Center version? Connect once again: existing service settings are not moved into the native provider account automatically.

**Where tokens live.** The native provider token is stored in OpenChamber's source-control account store. The Work Status service token is stored in the extension's own service data folder with owner-only permissions. The page never reads either token back; it only learns whether a token exists and which account it belongs to. Only the configured origin is contacted, redirects are not followed, and answers are size-capped.

## Repositories it finds

The extension reads the open project's git files: the project itself and its **submodules** (`.git/modules/*`). A repository outside the project can be added by hand as `PROJECT/repo` or a full clone URL. SSH (`ssh://git@host:7999/PROJ/repo.git`, `git@host:PROJ/repo.git`) and HTTPS (`https://host/scm/PROJ/repo.git`) remotes are recognized when the host matches the configured server.

The top level is the Bitbucket project (`PROJECT/repo`). When a project has several Data Center repositories, Work Status offers **Whole project** (one line per repository on a feature branch) and remembers the repository or project choice per project. **Whole project** asks once per repository, side by side, and names any repository that failed.

## How it behaves

- **Merge readiness before the strategy picker.** The status line reads **Ready to merge** or **Merge blocked** and names the first blocker: conflicts, missing approvals, open tasks, failed builds and other server vetoes. Merge first checks the server's merge check, then asks for a strategy. Decline asks for confirmation.
- **Role-aware actions.** Your own pull request offers **Merge** and **To agent**; someone else's offers **Approve** and **Request changes**. Draft/ready and **Decline** sit under **More**. When there is no pull request for the branch yet, **Create PR** is available in place.
- **Chat and menu shortcuts.** Run `/pr` in the chat box to attach the pull request of the checked-out branch (optionally `/pr <branch>`). The session menu offers **Open pull request** and **Copy PR link** background actions, and typing `@` offers **Bitbucket PRs** from the project's repository.
- **Quiet by design.** Work Status does not poll. Opening it, switching project, and **Refresh** are the reads; after switching branches, press **Refresh**. The native host manages its own refresh.

## Jira links

Open **Settings → Extensions → Bitbucket Data Center → Jira links** and set:

- **Jira base URL** (optional), for example `https://jira.example.com` or a context path such as `https://example.com/jira`. Bare issue keys such as `PROJ-123` need this URL.
- **Jira project keys** (optional), for example `PROJ, ENG`, to limit detection to those projects. Leave it empty to detect common keys while skipping technical-looking tokens such as `UTF-8`.

The extension reads the pull request's source branch, title and description. Full Jira issue URLs ending in `/browse/KEY` are linked even when no base URL is set. Links appear as a compact **Jira:** row in Work Status and as a `Jira: KEY — URL` line in the `/pr` and **To agent** pull request chips. Clicking a link calls OpenChamber's URL opener, so OpenChamber can hand it to the Jira Data Center extension when present or open it in the browser otherwise.

This only builds links from public PR text and extension settings. It never reads Jira credentials, calls the Jira API, or detects the Jira extension directly. Without a configured base URL, bare keys stay plain text.

## Agent waits

When an agent needs to wait for Bitbucket without holding a turn open, it can start a wait with OpenChamber's `wait.start` tool. Each wait uses the service connection configured in Work Status (until OpenChamber exposes the native source-control account to guest services) and wakes the session with a short report.

| Wait | Arguments | Fires when |
| --- | --- | --- |
| `bitbucket/ci` | `repo?`, `branch?`, `commit?` | Bitbucket build statuses for the commit or branch settle; reports counts and check names |
| `bitbucket/review` | `repo?`, `number?`, `branch?` | Review state changes from the start (approval or changes requested), or the pull request closes |
| `bitbucket/comment` | `repo?`, `number?`, `branch?` | A new comment or thread reply appears on the pull request, or it closes |
| `bitbucket/merge` | `repo?`, `number?`, `branch?` | The pull request becomes mergeable, or is merged or declined |

`repo` defaults to the session's `origin` remote, `branch` to the checked-out branch, and `number` to the open pull request for that branch. Checks run every 15 seconds. OpenChamber stores the wait state; the service keeps no wait state and never puts the access token in it. Pausing or removing the extension ends its waits.

The service also writes concise agent instructions covering these waits, the Work Status connection and Data Center limits such as the missing labels and token merge refusal; OpenChamber includes them in agent sessions without waking the service.

## Limits and Data Center notes

- **Labels stay off.** Bitbucket Data Center has no pull-request labels. OpenChamber currently still renders the label picker for providers without labels.
- **Branch changes and reviews.** The native provider can retarget a pull request and rebase its source branch, and a reviewer can withdraw their own approval. Data Center has no target-into-source update-branch endpoint, no dismissal of another reviewer's decision and no numbered change-request revisions, so those actions stay off.
- **Review drafts are line-level only.** Bitbucket Data Center has no pending-review draft model, so drafts are stored by the extension service until published with a review. Whole-file review drafts are not offered.
- **Native provider identity fallback.** Bitbucket reports the current user only in `X-AUSERNAME`, which the provider proxy does not relay. The native provider falls back to authored, reviewer and participant activity across open, merged and declined pull requests; an account with no such activity cannot connect natively until that header is exposed upstream.
- **Source resolution stays off.** Bitbucket clone URLs live under `/scm/`, while OpenChamber currently accepts only `/{owner}/{repo}.git` as the provider source endpoint, so `resolveChangeRequestSource` is disabled.
- **Bounded scans.** Native PR title search and people filters scan up to 500 pull requests per list request; the branch picker reads up to 2,000 branches.
- **Reviewer candidates.** The native provider's reviewer picker lists active instance users. If the token cannot list users, the picker says so; default reviewers and removals still work.
- **HTTP tokens and merges.** Bitbucket Data Center 9 documents that an HTTP/personal access token cannot merge a pull request, because a merge creates a commit. If Merge reports a refusal, do that one in Bitbucket.
- **General comments and inline comments.** General comments come from PR activities, because the Data Center comments endpoint needs a file path. Inline comments are shown with context; line markers and per-file counts open the thread in place.
- **Linked worktrees.** A linked git worktree keeps its git data outside the project folder, so Work Status cannot read it.
- **Merge settings are repository-wide.** Data Center merge strategies apply to the repository rather than to a destination branch, and Data Center cannot delete the source branch per merge; that is a repository setting.
- **Service connection vs native host.** Work Status uses one Data Center server and keeps its own connection until OpenChamber exposes source-control accounts to guest surfaces. The native provider supports multiple instances and accounts. Server URLs must be HTTPS.

## Languages

The interface follows OpenChamber's language: English, German, French, Dutch, Simplified and Traditional Chinese, Ukrainian, Spanish, Brazilian Portuguese, Korean, Polish, Japanese, Turkish, Arabic and Hebrew (right to left), plus Russian.

English is the original. Other translations were not written by native speakers, so corrections are welcome. Each language is one file in `src/i18n/`, and `bun run check` verifies every file has every key with the same `{placeholders}`.

## How it is built

It is an extension, not a fork. The host provides sessions, the source board, Changes, branch badges and the extension runtime; this repository supplies the Bitbucket Data Center connection and the provider surface.

| Surface | What it does |
| --- | --- |
| Native Git host | Source-control provider for the source board, branch badges, Changes comparison, reviews, comments, merges, drafts and pull-request writes |
| Service | Host process that owns the server URL and token, relays Data Center REST calls, fetches authenticated images, stores review drafts, answers provider mutations, agent waits, agent instructions and @ mentions |
| Background | Hidden frame behind **Open pull request**, **Copy PR link** and the `/pr` slash command |
| Status section | Work Status card for the branch checked out in the open project |

Work Status calls the service's provider-backed `/work-status` endpoint for connection state, images and Data Center actions. The service keeps its connection separate from the native provider account until OpenChamber exposes source-control accounts to guest surfaces.

The provider is split into modules under `service/source-control/` with an injectable forge, remote resolver and draft store so the unit tests run without a live server. The module layout and enforced boundaries are documented in [`ARCHITECTURE.md`](ARCHITECTURE.md). The extension uses `@openchamber/sdk` 2.12.1 and builds with Bun 1.5.

## Development

```sh
bun install
bun run build      # bundles status/main.ts, background/main.ts and service/main.ts
bun run test       # unit tests and demo regression tests for the service, provider, bundles and shared helpers
bun run check      # tsc + i18n + unit tests + openchamber-guest-check
bun run demo       # local demo host for Work Status, shortcuts and provider previews
```

The built `status/main.js`, `background/main.js` and `service/main.js` are committed on purpose: OpenChamber installs from git without building. The **Check** workflow fails when they differ from a fresh build.

To click through the UI without a server or OpenChamber, run `bun run demo` and open the printed URLs:

- `docs/demo/index.html` iframes the built `status/` and `background/` bundles and answers the host protocol, provider-backed `/work-status` calls and `/mentions/*` routes with fixture data. Work Status is the default; `?surface=chat` shows the `/pr` command, background actions and `@` mentions. Add `&branch=feature/no-pr` to preview the no-PR state and the **Create PR** form.
- `docs/demo/provider.html` previews the native provider flow: the source board and the Settings → Integrations connection card.

Every repository, user and URL in both demos is fictional.

A live check of the Data Center client and forwarder, without OpenChamber, uses a token from the environment and prints no secrets:

```sh
BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… \
  BITBUCKET_REPO=PROJECT/repo BITBUCKET_BRANCH=feature bun run smoke:dc
```

The native provider has a matching read-only smoke check:

```sh
BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… \
  BITBUCKET_REPO=PROJECT/repo bun run smoke:provider
```

### Releasing

1. Raise `version` in `package.json`, run `bun run build`, commit and push `main`.
2. Tag and push using the new version: `git tag -a vX.Y.Z -m vX.Y.Z && git push origin main vX.Y.Z`.

The **Release** workflow checks that the tag equals the version, builds, runs the checks, publishes a GitHub release with notes and an installable zip, then moves the `latest` branch to that release. Users on `#latest` see the update when the version grows; a `#vX.Y.Z` install stays pinned.

## Third-party and licence

| Project | What for | Licence |
| --- | --- | --- |
| [OpenChamber](https://github.com/openchamber/openchamber) | the host: source board, Changes, branch badges, extension runtime | see its repository |
| [@openchamber/sdk](https://www.npmjs.com/package/@openchamber/sdk) | extension host and source-control contracts | see its package |
| [happy-dom](https://github.com/capricorn86/happy-dom) | DOM test environment (development) | MIT |

Bitbucket and the Bitbucket mark are trademarks of Atlassian. This is an independent extension, not affiliated with or endorsed by Atlassian.

MIT. See [`LICENSE`](LICENSE).
