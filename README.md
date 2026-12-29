# Bitbucket DC for OpenChamber

Bitbucket Data Center pull requests inside [OpenChamber](https://openchamber.dev), next to your sessions. See the PR of the branch you are on, review it, merge it, or hand it to the agent without leaving the chat.

This extension is Data Center-only. Bitbucket Cloud is no longer supported.

<p align="center">
  <img src="docs/native-board.png" width="560" alt="OpenChamber's native source board showing a Bitbucket DC pull request with checks, reviewers, activity and review actions">
  &nbsp;&nbsp;
  <img src="docs/native-integration.png" width="320" alt="Settings → Integrations: Bitbucket DC account expanded in the provider list">
</p>

<details>
<summary>Legacy rail panel and Work Status screenshots</summary>
<p align="center">
  <img src="docs/panel-list.png" width="430" alt="The Bitbucket DC rail panel: pull requests of a project, tabs Mine / Awaiting my review / All open">
  &nbsp;&nbsp;
  <img src="docs/panel-detail.png" width="430" alt="A pull request in the panel: CI, approvals, merge and review actions, diff, comments and reviewers">
</p>
</details>

## What you get

**Work Status section "Bitbucket DC PR"**: the pull request of the branch checked out in the open project.

- Title, CI status, approvals, requested changes and target branch.
- **Ready to merge / Merge blocked** in the status line, with the first blocker named — conflicts, missing approvals, open tasks, failed builds and other server vetoes.
- Role-aware actions: **Merge** (with the repository's merge strategies) and **To agent** on your own PR, **Approve** and **Request changes** on someone else's. Draft/ready and **Decline** sit under **More**.
- **Merge readiness** before the strategy picker: conflicts, missing approvals, open tasks, failed builds and other server vetoes are shown; the action reads **Merge blocked** until they clear.
- No PR for the branch yet: **Create PR** right there.
- **Whole project** (for a project with submodules): one line per repository on a feature branch, with its CI dot and PR; a click opens it, the back arrow returns.

**Rail panel "Bitbucket DC"**: open pull requests for one repository or many, plus a **Builds** view.

- **Pull requests / Builds** switch at the top.
- **Builds** reads the last 10 commits on the branch and the CI build statuses Bitbucket stores for each; Data Center runs no pipelines itself.
- **Whole project**: every Data Center repository of the open project, submodules included.
- **All my PRs**: the Data Center instance dashboard, including repositories outside the project.
- Tabs **Mine**, **Awaiting my review**, **All open**, plus title search; combined lists also search by repository.
- PR detail: editable title and description, a diff with line numbers and a compact collapsible file tree, inline and general comments with replies, comment markers, editing/deleting your own comments, tasks, reviewers, review notes.
- **New PR** form with default reviewers.

**Native OpenChamber Git host**: the extension also provides a native `source-control` host for OpenChamber's source board, branch badges and Changes PR comparison.

- Read PR descriptions, diffs, commits, checks, comments, reviewers, reviews and review verdicts.
- Post, edit and delete comments, add line-level review drafts and publish them with a review, reply to and resolve comment threads, approve or request changes, close/reopen, update reviewers, edit the PR title/description, merge with the repository's enabled strategy, convert draft/ready and create PRs.
- Pull-request labels stay off: Bitbucket Data Center has no pull-request labels.

**Hand a PR to the agent**: puts a pull-request chip on the composer with title, branches, description and diff. Long diffs are cut to fit, and the chip says so.

## Connect

The extension can connect twice during the native-provider transition:

- **Native Git host**: Settings → Integrations → Bitbucket DC, enter the server URL and HTTP access token. OpenChamber stores this account and uses it for the source board, branch badges, Changes comparison and PR writes.
- **Dedicated panel and Work Status section**: enter the URL and token in the panel itself. The service keeps its own settings there until the panel is retired.

To install the extension:

1. Install from Settings → Extensions with one of these URLs, then approve what it asks for:
   - Latest release: `https://github.com/whjvenyl/openchamber-bitbucket-dc#latest`
   - Pinned release: `https://github.com/whjvenyl/openchamber-bitbucket-dc#v0.2.0`
   - Development: `https://github.com/whjvenyl/openchamber-bitbucket-dc` (follows `main`)

   `#latest` is a release channel: it moves to each new version, so OpenChamber offers the update. A version tag stays pinned. The approvals are:
   - **files**: read the project's `.git` folder to find repositories and branches. Files are never written.
   - **local service**: a small loopback process that holds the server URL and token and calls the server. It runs with your user rights and can run `git remote get-url` to resolve a project's Bitbucket remote.
2. Open the **Bitbucket DC** rail panel. On first use it shows **Connect Bitbucket DC**.
3. Enter the https base URL (a context path such as `https://example.com/bitbucket` works) and an **HTTP access token** from Profile picture → Manage account → **HTTP access tokens** (older versions call it **Personal access tokens**).
4. Press **Connect**. The service tests the credentials against the server, reads the signed-in account, and stores them only after they work. A green **Connected as …** line appears in the panel.

The panel token is stored in the extension's own service data folder with owner-only permissions. The native provider token is stored in OpenChamber's source-control account store. The page never reads either token back; it only learns whether a token exists and which account it belongs to.

If you update from the older Cloud/Data Center version, connect once again: existing service settings are not moved into the native provider account automatically.

## Repositories it finds

The extension reads the open project's git files: the project itself and its **submodules** (`.git/modules/*`). When the project has several Data Center repositories, the panel opens on **Whole project** and the section on the repository with a feature branch; both remember your choice per project. **Whole project** asks once per repository, side by side; a repository that fails is named under the list.

A repository outside the project can be opened by hand as `PROJECT/repo` or as a full clone URL. SSH (`ssh://git@host:7999/PROJ/repo.git`, `git@host:PROJ/repo.git`) and HTTPS (`https://host/scm/PROJ/repo.git`) remotes are recognized when the host matches the configured server.

## Behaviour worth knowing

- **Quiet by design.** Nothing polls. Opening the panel or section, switching project, and **Refresh** are the only reads; after switching branches, press **Refresh**.
- **Merge and Decline ask twice.** Merge first reads the server's merge check, then asks for a strategy; Decline asks for confirmation. Data Center cannot delete the source branch per merge; that is a repository setting.
- **Data Center notes.** The top level is the project (`PROJECT/repo`). Merge strategies are repository-wide rather than per destination branch. **Awaiting my review** and title search are filtered after the list arrives.
- **Tokens.** The page never holds the token; the local service does. Only the configured origin is contacted, redirects are not followed, and answers are size-capped.

## Languages

The interface follows OpenChamber's language: English, German, French, Dutch, Simplified and Traditional Chinese, Ukrainian, Spanish, Brazilian Portuguese, Korean, Polish, Japanese, Turkish, Arabic and Hebrew (right to left), plus Russian.

English is the original. Other translations were not written by native speakers, so corrections are welcome. Each language is one file in `src/i18n/`, and `bun run check` verifies every file has every key with the same `{placeholders}`.

## Limits

- The dedicated panel and status section use one Data Center server; the native provider supports multiple instances and accounts. Server URLs must be https, and the OpenChamber host, not the browser, must be able to reach them.
- The Builds view is a **commit-status history**, not Pipelines: the branch's last 10 commits and one status call per commit.
- Bitbucket Data Center 9 documents that an HTTP/personal access token cannot merge a pull request, because a merge creates a commit. If Merge reports a refusal, do that one in Bitbucket.
- A linked git worktree keeps its git data outside the project folder, so the section cannot read it. Pick the repository in the panel instead.
- Inline comments are shown with context; line markers and per-file counts open the thread in place. General comments come from PR activities, because the comments endpoint needs a file path.
- Native provider labels are off because Bitbucket Data Center has no pull-request labels; OpenChamber currently still renders the label picker for providers without labels. Native review drafts are line-level only and stored by the extension service until published, because Bitbucket Data Center has no pending-review draft model; whole-file review drafts are not offered.
- The native provider manifest requires OpenChamber 2.12.1 or newer for the SDK fields it uses.
- Native provider identity falls back to authored, reviewer and participant activity because Bitbucket reports the current user only in `X-AUSERNAME`, which the provider proxy does not relay. An account with no such activity cannot connect natively until that header is exposed.
- Native provider `resolveChangeRequestSource` stays off: Bitbucket clone URLs live under `/scm/`, while OpenChamber currently accepts only `/{owner}/{repo}.git` as the provider source endpoint.
- Native PR title search and people filters scan up to 500 pull requests per list request; the branch picker reads up to 2,000 branches.
- The reviewer picker lists active instance users; if the token may not list users, the panel says so; default reviewers and removals still work.

## Development

```sh
bun install
bun run build   # bundles status/main.ts, panel/main.ts and service/main.ts
bun run test    # unit tests for the native provider
bun run check   # tsc + i18n + unit tests + openchamber-guest-check
```

The built `status/main.js`, `panel/main.js` and `service/main.js` are committed on purpose: OpenChamber installs from git without building. The **Check** workflow fails when they differ from a fresh build.

To click through the UI without a server or OpenChamber, run `bun run demo` and open the printed URLs:

- `docs/demo/index.html` iframes the built `panel/` and `status/` bundles and answers the host protocol and the Bitbucket REST calls with fixture data (`?surface=status` for the Work Status section).
- `docs/demo/provider.html` is a static preview of the native provider flow: the source board and the Settings → Integrations connection card. Every repo, user and URL on both demos is fictional.

A live check of the Data Center client and forwarder, without OpenChamber, uses a token from the environment and prints no secrets:

```sh
BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… bun run smoke:dc
```

The native provider has a matching read-only smoke check:

```sh
BITBUCKET_SERVER=https://bitbucket.example.com BITBUCKET_PAT=… \
  BITBUCKET_REPO=PROJECT/repo bun run smoke:provider
```

## Releasing

1. Raise `version` in `package.json`, run `bun run build`, commit and push `main`.
2. Tag and push (using the new version): `git tag -a vX.Y.Z -m vX.Y.Z && git push origin main vX.Y.Z`.

The **Release** workflow checks that the tag equals the version, builds, runs the checks, publishes a GitHub release with notes and an installable zip, then moves the `latest` branch to that release. Users on `#latest` see the update when the version grows; a `#vX.Y.Z` install stays pinned.
