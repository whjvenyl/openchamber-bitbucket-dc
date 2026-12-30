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
  <img alt="version 0.2.22" src="https://img.shields.io/badge/version-0.2.22-e8b74a">
  <img alt="Bitbucket Data Center" src="https://img.shields.io/badge/Bitbucket-Data%20Center-2684ff">
</p>

![The native source board with a Bitbucket Data Center pull request](docs/native-board.png)

Bitbucket Data Center only. Bitbucket Cloud is no longer supported.

## What you get

OpenChamber already knows your branch, your sessions and your agent. This extension connects that workspace to a self-hosted Bitbucket Data Center instance, so the pull request for the work is not in another browser tab.

- **The native source board has the whole conversation.** Open Bitbucket Data Center pull requests in OpenChamber's source board: title and description, branches, changed files and diff, commits, CI checks, reviewers, approvals and comments. Search by title and filter by people without leaving the list.
- **Review and write from the board.** Approve or request changes, withdraw your own approval, post and edit comments, reply to and resolve threads, add line-level review drafts and publish them with a review, update reviewers, edit the title or description, retarget, rebase, close or reopen, convert draft/ready, create pull requests and merge with a strategy the repository enables.
- **Changes and branch badges stay in step.** The branch you have checked out shows its pull request in branch badges and the native Changes comparison, with the same diffs and comments as the board.
- **Hand the PR to the agent.** Put a pull-request chip on the composer from Work Status with its title, branches, description and diff, or mention an existing PR from the `@` menu with lightweight metadata for checkout or review. Mention search uses `pr:`-scoped comma-separated filters such as `pr:is:open,author:priya,login`; see [docs/features.md](docs/features.md#surfaces-and-scopes). Long diffs are cut to fit, and the chip says so.
- **Work Status keeps the PR next to the branch.** Work Status shows the pull request of the checked-out branch with its title, CI status, approvals, requested changes and target branch, and offers the actions for your role in place. When a project has several repositories, it can show one line per repository on a feature branch.
- **Jira links stay optional.** If you use Jira Data Center, configure its base URL once and Jira keys from the branch, PR title or description become links in Work Status and in PR chips. No Jira token is copied into this extension.

Detailed behaviour, Jira link rules, agent waits, token handling and limits live in [`docs/features.md`](docs/features.md). The module boundaries and architecture guards are in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Install

1. OpenChamber **2.12.1 or newer**, connected to a Bitbucket Data Center instance over HTTPS. The OpenChamber host, not the browser, must be able to reach the server. A context path such as `https://example.com/bitbucket` works.
2. Open **Settings → Extensions** and add one of these URLs (or the zip attached to a release):

   - Latest release, updates with new versions: `https://github.com/whjvenyl/openchamber-bitbucket-dc#latest`
   - Pinned release: `https://github.com/whjvenyl/openchamber-bitbucket-dc#v0.2.22`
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

**Where tokens live.** The native provider token stays in OpenChamber's source-control account store; the Work Status token stays in the extension's service data folder with owner-only permissions. The page never reads either token back. See [Tokens and access](docs/features.md#tokens-and-access) for storage and transport limits.

Upgrading from the older Cloud/Data Center version? Connect once again: existing service settings are not moved into the native provider account automatically.

## Limits and notes

- **Bitbucket Data Center only.** Bitbucket Cloud is not supported.
- **Work Status supports one HTTPS server.** The native provider supports multiple instances and accounts. Server URLs must be HTTPS.
- **HTTP tokens may be refused for merge.** Bitbucket Data Center requires a commit author for merges, so finish that action in Bitbucket if Merge reports a refusal.
- **No labels or whole-file review drafts.** Data Center has no pull-request labels and no pending-review draft model; drafts are line-level and stored by the service until published.
- **Full limits and caveats** are listed in [`docs/features.md`](docs/features.md#limits-and-data-center-notes).

## Languages

The interface follows OpenChamber's language: English, German, French, Dutch, Simplified and Traditional Chinese, Ukrainian, Spanish, Brazilian Portuguese, Korean, Polish, Japanese, Turkish, Arabic and Hebrew (right to left), plus Russian.

English is the original. Other translations were not written by native speakers, so corrections are welcome. Each language is one file in `src/i18n/`, and `bun run check` verifies every file has every key with the same `{placeholders}`.

## How it is built

It is an extension, not a fork. The host provides sessions, the source board, Changes, branch badges and the extension runtime; this repository supplies the Bitbucket Data Center connection and the provider surface.

| Surface | What it does |
| --- | --- |
| Native Git host | Source-control provider for the source board, branch badges, Changes comparison, reviews, comments, merges, drafts and pull-request writes |
| Service | Host process that owns the server URL and token, relays Data Center REST calls, fetches authenticated images, stores review drafts, answers provider mutations, agent waits, agent instructions and @ mentions |
| Background | Hidden frame behind **Open pull request** and **Copy PR link** |
| Status section | Work Status card for the branch checked out in the open project |

The extension uses `@openchamber/sdk` 2.12.1 and builds with Bun 1.5. The provider is split into modules under `service/source-control/` with an injectable forge, remote resolver and draft store so the unit tests run without a live server.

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

- `docs/demo/index.html` iframes the built `status/` and `background/` bundles and answers the host protocol, provider-backed `/work-status` calls and `/mentions/*` routes with fixture data. Work Status is the default; `?surface=chat` shows the background actions and `@` PR mentions. Add `&branch=feature/no-pr` to preview the no-PR state and the **Create PR** form; add `&jira-url=https://jira.example.com&jira-projects=DEMO` to preview Jira links.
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
