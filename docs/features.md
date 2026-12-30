# Features and behaviour

Bitbucket Data Center for OpenChamber connects a self-hosted Bitbucket Data Center instance to OpenChamber's source board, Changes comparison, branch badges, Work Status and agent surfaces. Bitbucket Cloud is not supported.

See the [README](../README.md) for install and connection steps, and [`ARCHITECTURE.md`](../ARCHITECTURE.md) for the module boundaries.

## Surfaces and scopes

**Native Git host.** Open **Settings → Integrations → Bitbucket Data Center** and add the server URL and HTTP access token. The native provider supports multiple instances and accounts and supplies:

- the source board: pull requests, title and description, branches, changed files and diff, commits, CI checks, reviewers, approvals and comments;
- title search and people filters;
- reviews and writes: approve or request changes, withdraw your own approval, post and edit comments, reply to and resolve threads, line-level review drafts, reviewer changes, title/description edits, retarget, rebase, close or reopen, draft/ready conversion, create pull requests and merge;
- branch badges, the native Changes comparison and branch pull-request views.

**Work Status.** The section beside the branch shows the pull request of the checked-out branch with its title, CI state, approvals, requested changes, merge readiness, Jira links and the actions for your role in place. When a project has several repositories, it can show one line per repository on a feature branch, or **Whole project**. It remembers the repository/project choice per project. Work Status does not poll: opening it, switching projects and **Refresh** are the reads.

**Background actions and chat.** The hidden background frame answers:

- **Open pull request** and **Copy PR link** session actions;
- `@` mentions from the project's Bitbucket PRs: search by number, title, description, branches or author with `pr:` filters across Bitbucket pages, then resolve to a lightweight chip with PR title, URL, source/target branches, source repository for forks, author, state, description and detected Jira links — no diff, so the agent can fetch and inspect the branch;
- the Work Status **To agent** chip, with title, URL, branches, author, detected Jira links, description and as much diff as fits.

`@` PR mentions, agent waits and Work Status use the Work Status service connection; connecting only the native provider account does not enable them. `@` PR search uses a leading scope: `pr:` for Bitbucket PRs; queries starting `jira:` are left to the Jira extension and produce no Bitbucket rows without contacting Bitbucket. Unprefixed queries are plain-text only and default to open PRs. Filters must use `pr:` and comma-separated terms in one token (the `@` popup closes on whitespace): `pr:is:open` (default), `is:merged`, `is:declined`, `is:all`, `is:draft`, `author:`, `reviewer:`, `branch:`, `base:`, `title:`, `desc:`/`description:`, `ticket:`/`key:` for a Jira key, plus free-text terms matched against number, title, description, branches and author. `state:` is an alias for `is:`. Use `#85`, `85`, `pr:85` or `pr:#85` for an exact PR regardless of state; repo paths are not searched. Examples: `pr:is:open,author:priya,branch:login,fix` and `pr:ticket:PROJ-123`.

## Repositories and detection

The extension reads the open project's git files: the project itself and its **submodules** (`.git/modules/*`). Paths stay inside the project, so a linked worktree whose `.git` file points outside it is not read. Work Status only lists repositories found there; agent waits and smoke scripts can still pass an explicit `repo` as `PROJECT/repo` or a full clone URL.

SSH (`ssh://git@host:7999/PROJECT/repo.git`, `git@host:PROJECT/repo.git`) and HTTPS (`https://host/scm/PROJECT/repo.git`) remotes are recognized when the host matches the configured server. The top level is the Bitbucket project (`PROJECT/repo`). In **Whole project** mode Work Status asks once per repository, side by side, and names any repository that failed.

## Pull request behaviour

- **Merge readiness before the strategy picker.** The status line reads **Ready to merge** or **Merge blocked** and names the first blocker: conflicts, missing approvals, open tasks, failed builds and other server vetoes. Merge first checks the server's merge check, then asks for a strategy. Decline asks for confirmation.
- **Role-aware actions.** Your own pull request offers **Merge** and **To agent**; someone else's offers **Approve** and **Request changes**. Draft/ready and **Decline** sit under **More**. When there is no pull request for the branch yet, **Create PR** is available in place.
- **Changes and branch badges stay in step.** The branch you have checked out shows its pull request in branch badges and the native Changes comparison, with the same diffs and comments as the board.
- **Draft and review state.** Draft/ready conversion, retargeting and rebasing follow the provider's supported writes. Approval withdrawal is limited to your own review. Commits and comments are read from Bitbucket activities and commits pages; review drafts are stored by the extension service until published.

## Jira links

Jira links are optional and never involve Jira credentials. Open **Settings → Extensions → Bitbucket Data Center → Jira links** and set:

- **Jira base URL** (optional), for example `https://jira.example.com` or a context path such as `https://example.com/jira`. Bare issue keys such as `PROJ-123` need this URL.
- **Jira project keys** (optional), for example `PROJ, ENG`, to limit detection to those projects. Leave it empty to detect common keys while skipping technical-looking tokens such as `UTF-8`.

The extension reads the pull request's source branch, title and description. Full Jira issue URLs ending in `/browse/KEY` are linked even when no base URL is set. Links appear as a compact **Jira:** row in Work Status, as a `Jira: KEY — URL` line in the **To agent** and `@` mention pull request text, and as source-control references in the native PR preview when OpenChamber asks for them — rendered as the Jira key such as `PROJ-123`. Clicking a link calls OpenChamber's URL opener, so OpenChamber can hand it to the Jira Data Center extension when present or open it in the browser otherwise.

What the settings do:

| Jira base URL | Project keys | What gets linked |
| --- | --- | --- |
| Empty | Empty | Only explicit full Jira URLs ending in `/browse/KEY`; bare keys stay plain text |
| Set | Empty | Explicit URLs plus uppercase `ABC-123` keys, skipping built-in technical tokens such as `UTF-8` and `ISO-8601` |
| Set | Set | Only keys from the listed projects, for both bare keys and full URLs; the allowlist overrides the technical-token blocklist |
| Empty | Set | Only explicit full URLs whose project is in the list; bare keys still need the base URL |

Details and limits:

- Bare keys are uppercase only and use `[A-Z][A-Z0-9_]+-\d+`; lowercase branch keys are not detected unless they are full URLs.
- Full URLs must use `http(s)` and a path ending in `/browse/KEY`; query and hash are stripped. The URL origin is not restricted to the configured base URL.
- The base URL must be `http(s)` without credentials, query or hash; trailing slashes are stripped and context paths are allowed. A malformed base URL behaves like empty for bare keys.
- Detection reads the source branch, PR title and PR description only; it never scans diffs, comments or commits. Explicit URLs win over bare keys and duplicates are removed.
- There is no cap on the number of links; a description with many keys produces a long Work Status row and chip line.

This only builds links from public PR text and extension settings. It never reads Jira credentials, calls the Jira API, or detects the Jira extension directly.

## Agent waits

When an agent needs to wait for Bitbucket without holding a turn open, it starts a wait with OpenChamber's `wait.start` tool. Each wait uses the service connection configured in Work Status until OpenChamber exposes the native source-control account to guest services, and wakes the session with a short report.

| Wait | Arguments | Fires when |
| --- | --- | --- |
| `bitbucket/ci` | `repo?`, `branch?`, `commit?` | Bitbucket build statuses for the commit or branch settle; reports counts and check names, and ends after 30 minutes if no status appears |
| `bitbucket/review` | `repo?`, `number?`, `branch?` | Review state changes from the start (approval or changes requested), or the pull request closes |
| `bitbucket/comment` | `repo?`, `number?`, `branch?` | A new comment or thread reply appears on the pull request, or it closes |
| `bitbucket/merge` | `repo?`, `number?`, `branch?` | The pull request becomes mergeable, or is merged or declined |

`repo` defaults to the session's `origin` remote, `branch` to the checked-out branch, and `number` to the open pull request for that branch. Checks run every 15 seconds. OpenChamber stores the wait state; the service keeps no wait state and never puts the access token in it. Pausing or removing the extension ends its waits.

The service also writes concise agent instructions covering these waits, the Work Status connection, Jira links in PR chips and Data Center limits such as the missing labels and token merge refusal; OpenChamber includes them in agent sessions without waking the service. When Bitbucket rate-limits a wait check (HTTP 429), the check answers HTTP 503 so OpenChamber backs off instead of polling every 15 seconds; other transient failures keep retrying normally.

## Tokens and access

Create an **HTTP access token** in Bitbucket under Profile picture → Manage account → **HTTP access tokens** (older versions call them **Personal access tokens**). It needs access to the repositories and pull requests you want to see, and permission to list users if the reviewer picker should show all active instance users.

- **Native provider token:** stored in OpenChamber's source-control account store. OpenChamber adds it to outbound provider requests; the extension service receives only per-call handles for provider reads and writes.
- **Work Status token:** stored in the extension's own service data folder with owner-only permissions. The page never reads it back; it only learns whether a token exists and which account it belongs to. Work Status uses one Data Center server and keeps its own connection, separate from the native provider account.
- Only the configured origin is contacted, redirects are not followed for API calls and answers are size-capped. Server URLs must be HTTPS (a context path works).
- Images are fetched by the service from the configured Bitbucket server only, capped at 2 MB, with a 10-second timeout, up to 3 redirects and URLs of at most 4,096 characters.
- The loopback service rejects oversized bodies (512 KiB) and stalled request bodies, caps header/request/keep-alive times and route handlers, and returns clear timeout/oversize errors.
- Service operations share wall-clock deadlines below the host limits. Safe GET requests retry Bitbucket 429/503 answers with `Retry-After` up to 3 attempts inside a shared 10-second budget; writes are never retried.

## Limits and Data Center notes

- **Labels stay off.** Bitbucket Data Center has no pull-request labels. OpenChamber currently still renders the label picker for providers without labels.
- **Branch changes and reviews.** The native provider can retarget a pull request and rebase its source branch, and a reviewer can withdraw their own approval. Data Center has no target-into-source update-branch endpoint, no dismissal of another reviewer's decision and no numbered change-request revisions, so those actions stay off.
- **Review drafts are line-level only.** Bitbucket Data Center has no pending-review draft model, so drafts are stored by the extension service until published with a review. Whole-file review drafts are not offered.
- **Native provider identity fallback.** Bitbucket reports the current user only in `X-AUSERNAME`, which the provider proxy does not relay. The native provider falls back to authored, reviewer and participant activity across open, merged and declined pull requests; an account with no such activity cannot connect natively until that header is exposed upstream.
- **Source resolution stays off.** Bitbucket clone URLs live under `/scm/`, while OpenChamber currently accepts only `/{owner}/{repo}.git` as the provider source endpoint, so `resolveChangeRequestSource` is disabled.
- **Reviewer candidates.** The native provider's reviewer picker lists active instance users. If the token cannot list users, the picker says so; default reviewers and removals still work.
- **HTTP tokens and merges.** Bitbucket Data Center 9 documents that an HTTP/personal access token cannot merge a pull request, because a merge creates a commit. If Merge reports a refusal, do that one in Bitbucket.
- **General comments and inline comments.** General comments come from PR activities, because the Data Center comments endpoint needs a file path. Inline comments are shown with context; line markers and per-file counts open the thread in place.
- **Linked worktrees.** A linked git worktree keeps its git data outside the project folder, so Work Status cannot read it.
- **Merge settings are repository-wide.** Data Center merge strategies apply to the repository rather than to a destination branch, and Data Center cannot delete the source branch per merge; that is a repository setting.
- **Service connection vs native host.** Work Status uses one Data Center server and keeps its own connection until OpenChamber exposes source-control accounts to guest surfaces. The native provider supports multiple instances and accounts. Server URLs must be HTTPS.

### Limit reference

| Area | Fixed behaviour |
| --- | --- |
| Filtered PR list | 20 items per page; scans Bitbucket pages as needed; 2-minute scan cursor, up to 16 cached filters; page 1 starts a fresh scan |
| Branch picker | Up to 2,000 branches (20 pages × 100) |
| Reviewer picker | Up to 10,000 active users (10 pages × 1,000); provider manifest declares at most 50 reviewers |
| PR activities / waits | First 300 activities (3 pages × 100); comment snippets cut to 240 characters |
| PR commits | First 300 commits (3 pages × 100); `commitsComplete: false` when cut |
| Build statuses | First 200 statuses (2 pages × 100); CI summary names at most 10 checks |
| Review threads | At most 1,000 threads and 1,000 comments per thread; marks `truncated` |
| Pull-request comments | Manifest allows up to 32,768 characters per comment |
| PR chip | 15,500-character target; title 200, id 128, author 80; only the diff is trimmed to fit |
| Mention search | Defaults to open PRs; stops inside the host's 2 s search limit, scans newest pages until 20 matches or 50 pages; queries up to 2,000 characters and 64 comma-separated terms; resolve stops inside the host's 10 s limit; title 120, URL 2,000, resolved text 16,000 |
| Waits | 15-second poll interval; CI ends after 30 min with no build statuses; HTTP 429 checks answer 503 for host backoff; requests stop inside the host's 10 s wait limit; label 80, summary 2,000, error 2,000 (SDK limits) |
| Service transport | 512 KiB request body; 8 MB Bitbucket answer; 10-second body timeout; 19-second direct route budget; 29-second source-control route budget |
| Images | 2 MB; 10-second timeout; 3 redirects; URL ≤ 4,096 characters |
| Retries | Safe GET 429/503 only; 3 attempts; 10-second budget; honours `Retry-After`; writes never retried |
| Work Status UI | Header repository picker for ≤ 15 repositories; labels cut to 60 characters; local path IDs to 80 |
