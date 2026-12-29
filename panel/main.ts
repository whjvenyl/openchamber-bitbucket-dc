import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBanner,
  mountBadge,
  mountButton,
  mountEmpty,
  mountList,
  mountSearchField,
  mountSelect,
  mountSpinner,
  mountTabs,
  mountTextField,
} from '@openchamber/sdk/ui';
import {
  createApi,
  describeError,
  pipelineStateLabel,
  repoId,
  repoKey,
  repoOfPullRequest,
  say,
  type Build,
  type BuildReport,
  type BuildState,
  type PullRequest,
  type PullRequestCounts,
  type Repo,
} from '../src/client/api.ts';
import { connectServer, readServerConfig } from '../src/client/server-config.ts';
import { mountBackButton } from '../src/ui/back.ts';
import { mountCreateForm } from '../src/ui/create.ts';
import { box, clear, el, installStyle } from '../src/ui/dom.ts';
import { mountRichText } from '../src/ui/richtext.ts';
import { isolate, relativeTime, setLocale, t } from '../src/ui/i18n/index.ts';
import {
  detectRepos,
  isDefaultBranch,
  localId,
  localLabel,
  parseRepoInput,
  parseStoredRepo,
  pickKey,
  preferredRepo,
  repoInput,
  type LocalRepo,
} from '../src/client/repo.ts';
import { createDetailView } from './detail.ts';

// Rail panel: the open PRs of a repository (mine, awaiting my review, all),
// of every repository of the project at once, or the user's own PRs across
// all workspaces; one PR in detail (description, diff, comments, reviewers, edit), and the
// new PR form. Reads happen on open, on a switch and on "Refresh" only.
// Text follows OpenChamber's language.

const host = connectHost();
const api = createApi(host);
const root = document.querySelector<HTMLElement>('#root')!;
root.style.padding = '10px 12px';
root.className = 'bb-stack';
installStyle();

type Filter = 'mine' | 'review' | 'open';
type View = 'prs' | 'builds' | 'settings';
type Choice = { id: string; repo: Repo; local: LocalRepo | null };
/** One repository, every repository of the project, or the user's PRs in all workspaces. */
type Scope = 'repo' | 'project' | 'account';
type Row = { repo: Repo; pr: PullRequest };

const MANUAL_KEY = 'manual-repos';
const OTHER = '__other__';
const PROJECT = '__project__';
const ACCOUNT = '__account__';
/** Kept apart from the repository pick, which the Work Status section shares. */
const scopeKey = (dir: string) => pickKey(dir).replace(/^repo:/, 'scope:');

let mounted = false;
let directory: string | null = null;
/** The Data Center server and account saved by the local service. */
let server = '';
let account = '';
let hasToken = false;
let generation = 0;
let choices: Choice[] = [];
let current: Choice | null = null;
let detailView: ReturnType<typeof createDetailView> | null = null;
let scope: Scope = 'repo';
let filter: Filter = 'mine';
let search = '';
let searchTimer: ReturnType<typeof setTimeout> | undefined;

const openUrl = (url: string) => void host.openUrl(url);
const imageSource = (url: string) => {
  try {
    if (server && new URL(url).origin === new URL(server).origin) return api.image(url);
  } catch {
    // fall through to the direct URL; the renderer shows a fallback if it fails
  }
  return Promise.resolve(url);
};
const renderBodyText = (parent: HTMLElement, text: string) =>
  mountRichText(parent, {
    text,
    onOpenUrl: openUrl,
    loadImage: imageSource,
    baseUrl: server ? (server.endsWith('/') ? server : `${server}/`) : undefined,
  });
const commitUrl = (repo: Repo, hash: string) => {
  const base = repo.owner.startsWith('~')
    ? `${repo.instance.origin}/users/${encodeURIComponent(repo.owner.slice(1))}/repos/${encodeURIComponent(repo.slug)}`
    : `${repo.instance.origin}/projects/${encodeURIComponent(repo.owner.toUpperCase())}/repos/${encodeURIComponent(repo.slug)}`;
  return `${base}/commits/${encodeURIComponent(hash)}`;
};

/* ---------- repository choice ---------- */

const localChoices = () => choices.filter((choice) => choice.local);

const setScope = (next: Scope) => {
  scope = next;
  if (directory) void host.storage.set(scopeKey(directory), next).catch(() => {});
};

const repoBar = (parent: HTMLElement) => {
  const row = box(parent, 'bb-row');
  const holder = box(row, 'bb-grow');
  const locals = localChoices().length;
  mountSelect(holder, {
    value: scope === 'project' ? PROJECT : scope === 'account' ? ACCOUNT : current?.id ?? null,
    placeholder: t('repository'),
    searchable: choices.length > 6,
    options: [
      ...(locals > 1 ? [{ id: PROJECT, label: t('scopeProject', { count: locals }), hint: t('scopeProjectHint') }] : []),
      { id: ACCOUNT, label: t('scopeAccount'), hint: t('scopeAccountHint') },
      ...choices.map((choice) => ({
        id: choice.id,
        label: choice.local ? localLabel(choice.local) : repoKey(choice.repo),
        hint: choice.local ? repoKey(choice.repo) : t('addedByHand'),
      })),
      { id: OTHER, label: t('otherRepo') },
    ],
    onChange: (id) => {
      if (id === OTHER) {
        showManual();
        return;
      }
      if (id === PROJECT || id === ACCOUNT) {
        setScope(id === PROJECT ? 'project' : 'account');
        void showList();
        return;
      }
      current = choices.find((choice) => choice.id === id) ?? current;
      setScope('repo');
      if (directory && current?.local) void host.storage.set(pickKey(directory), current.id).catch(() => {});
      void showList();
    },
  });
  if (scope === 'repo') mountButton(row, { label: t('newPr'), size: 'sm', variant: 'outline', onClick: showCreate });
  mountButton(row, { label: t('refresh'), size: 'sm', variant: 'ghost', onClick: () => void load() });
};

const showSetup = (problem?: unknown) => {
  generation++;
  clear(root);
  viewTabs(root, 'settings');
  root.append(el('div', 'bb-h', t('connectTitle')));
  root.append(el('div', 'bb-small bb-muted', t('connectBody')));
  const errorRoot = box(root);
  if (problem) {
    mountBanner(errorRoot, { tone: 'error', title: t('notConnectedTitle'), body: describeError(problem) });
  } else if (hasToken) {
    mountBanner(errorRoot, { tone: 'success', title: t('connectedAs', { account: account || server }) });
  }

  let nextServer = server;
  let nextToken = '';
  const serverField = mountTextField(box(root), {
    label: t('serverUrl'),
    value: server,
    mono: true,
    placeholder: 'https://bitbucket.example.com',
    onChange: (value) => {
      nextServer = value;
      serverField.update({ value, error: undefined });
    },
  });
  const tokenField = mountTextField(box(root), {
    label: t('httpToken'),
    value: '',
    password: true,
    placeholder: hasToken ? t('tokenKeep') : '',
    onChange: (value) => {
      nextToken = value;
      tokenField.update({ value, error: undefined });
    },
  });

  const row = box(root, 'bb-row');
  const connect = mountButton(row, {
    label: t('connect'),
    size: 'sm',
    onClick: async () => {
      if (!nextServer.trim()) {
        serverField.update({ error: t('serverUrl') });
        return;
      }
      connect.update({ loading: true, disabled: true });
      try {
        const config = await connectServer(host, { server: nextServer, token: nextToken });
        server = config.server;
        account = config.account ?? '';
        hasToken = config.hasToken;
        await say(host, 'success', t('connectedAs', { account: account || server }));
        await load();
      } catch (error) {
        connect.update({ loading: false, disabled: false });
        clear(errorRoot);
        mountBanner(errorRoot, { tone: 'error', title: t('notConnectedTitle'), body: describeError(error) });
      }
    },
  });
  if (hasToken) mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => void load() });
};

const showManual = () => {
  generation++;
  clear(root);
  viewTabs(root, 'prs');
  root.append(el('div', 'bb-h', t('bitbucketRepo')));
  let value = '';
  const field = mountTextField(box(root), {
    label: t('repoFieldDc'),
    value,
    mono: true,
    placeholder: t('repoFieldDc'),
    onChange: (next) => { value = next; field.update({ value: next, error: undefined }); },
  });
  const row = box(root, 'bb-row');
  mountButton(row, {
    label: t('open'),
    size: 'sm',
    onClick: async () => {
      const repo = parseRepoInput(value, server);
      if (!repo) {
        field.update({ error: t('repoFormatDc') });
        return;
      }
      const id = `manual|${repoId(repo)}`;
      if (!choices.some((choice) => choice.id === id)) {
        choices.push({ id, repo, local: null });
        const manual = choices.filter((choice) => !choice.local).map((choice) => repoInput(choice.repo));
        await host.storage.set(MANUAL_KEY, manual).catch(() => {});
      }
      current = choices.find((choice) => choice.id === id) ?? null;
      setScope('repo');
      void showList();
    },
  });
  if (choices.length > 0) mountButton(row, { label: t('back'), size: 'sm', variant: 'ghost', onClick: () => void showList() });
  else mountButton(row, { label: t('scopeAccount'), size: 'sm', variant: 'ghost', onClick: () => { setScope('account'); void showList(); } });
};

/* ---------- list ---------- */

/** PRs of the scope, newest first, and the repositories that did not answer. */
const fetchRows = async (choice: Choice | null): Promise<{ rows: Row[]; failed: string[]; error: unknown; counts?: PullRequestCounts }> => {
  if (scope === 'repo') {
    const repo = choice!.repo;
    const { prs, counts } = await api.listPullRequests(repo, filter, search.trim());
    return { rows: prs.map((pr) => ({ repo, pr })), failed: [], error: null, counts };
  }
  if (scope === 'account') {
    const targets = await api.accountSources(server);
    const results = await Promise.allSettled(targets.map((target) => target.load()));
    const rows: Row[] = [];
    const failed: string[] = [];
    let error: unknown = null;
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        failed.push(targets[index]!.label);
        error ??= result.reason;
        return;
      }
      for (const pr of result.value) {
        const repo = repoOfPullRequest(pr);
        if (repo) rows.push({ repo, pr });
      }
    });
    if (rows.length === 0 && failed.length === targets.length && error) throw error;
    rows.sort((a, b) => b.pr.updated_on.localeCompare(a.pr.updated_on));
    return { rows, failed, error };
  }
  // One request per repository, side by side; one that fails is named under
  // the list instead of hiding the others.
  const targets = localChoices().map((choice) => ({ label: rowLabel(choice.repo), load: () => api.listPullRequests(choice.repo, filter) }));
  const results = await Promise.allSettled(targets.map((target) => target.load()));
  const rows: Row[] = [];
  const failed: string[] = [];
  const counts: PullRequestCounts = { open: 0, mine: 0, review: 0 };
  let error: unknown = null;
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failed.push(targets[index]!.label);
      error ??= result.reason;
      return;
    }
    counts.open += result.value.counts.open;
    counts.mine += result.value.counts.mine;
    counts.review += result.value.counts.review;
    for (const pr of result.value.prs) {
      const repo = repoOfPullRequest(pr);
      if (repo) rows.push({ repo, pr });
    }
  });
  if (rows.length === 0 && failed.length === targets.length && error) throw error;
  rows.sort((a, b) => b.pr.updated_on.localeCompare(a.pr.updated_on));
  return { rows, failed, error, counts };
};

/** The submodule path for a project repository, else the repository's slug. */
const rowLabel = (repo: Repo) => {
  const local = choices.find((choice) => choice.local && repoId(choice.repo) === repoId(repo))?.local;
  return local?.path || (repo.instance.kind === 'dc' ? repoKey(repo) : repo.slug);
};

const viewTabs = (parent: HTMLElement, active: View) => {
  mountTabs(box(parent), {
    activeId: active,
    items: [
      { id: 'prs', label: t('tabPrs') },
      { id: 'builds', label: t('tabBuilds') },
      { id: 'settings', label: t('settings') },
    ],
    onChange: (id) => {
      if (id === 'settings') {
        showSetup();
        return;
      }
      if (!hasToken) {
        showSetup();
        return;
      }
      if (id === 'builds') void showBuilds();
      else void showList();
    },
  });
};

const showList = async () => {
  const mine = ++generation;
  clear(root);
  viewTabs(root, 'prs');
  if (scope === 'project' && localChoices().length < 2) scope = 'repo';
  if (scope === 'repo' && !current) {
    showManual();
    return;
  }
  const choice = current;
  const many = scope !== 'repo';
  repoBar(root);
  const connectionPill = () => {
    const row = el('span', 'bb-row bb-small');
    const dot = el('span', undefined, '●');
    dot.style.color = 'var(--oc-success-text)';
    row.append(dot);
    const full = t('connectedAs', { account: account || server });
    const label = el('span', 'bb-muted bb-ellipsis', account || server);
    label.title = full;
    label.style.maxWidth = '100%';
    row.append(label);
    row.title = full;
    row.setAttribute('aria-label', full);
    row.style.marginLeft = 'auto';
    return row;
  };
  let filterTabs: ReturnType<typeof mountTabs> | null = null;
  const filterItems = (counts?: PullRequestCounts) => [
    { id: 'mine', label: t('tabMine'), count: counts?.mine },
    { id: 'review', label: t('tabReview'), count: counts?.review },
    { id: 'open', label: t('tabOpen'), count: counts?.open },
  ];
  if (scope !== 'account') {
    const filterRow = box(root, 'bb-row');
    filterTabs = mountTabs(box(filterRow), {
      activeId: filter,
      items: filterItems(),
      onChange: (id) => {
        filter = id as Filter;
        filterTabs?.update({ activeId: filter });
        void fill();
      },
    });
    filterRow.append(connectionPill());
  } else {
    root.append(connectionPill());
  }
  mountSearchField(box(root), {
    value: search,
    placeholder: t('searchTitle'),
    onChange: (value) => {
      search = value;
      clearTimeout(searchTimer);
      // Many repositories: filter what is loaded instead of asking each again.
      if (many) draw();
      else searchTimer = setTimeout(() => void fill(), 400);
    },
  });
  const listRoot = box(root);
  const effective = (): Filter => (scope === 'account' ? 'mine' : filter);
  let loaded: { rows: Row[]; failed: string[]; counts?: PullRequestCounts } = { rows: [], failed: [] };

  const draw = () => {
    clear(listRoot);
    const query = search.trim().toLowerCase();
    const rows = many && query
      ? loaded.rows.filter((row) => `${row.pr.title}\n${rowLabel(row.repo)}`.toLowerCase().includes(query))
      : loaded.rows;
    if (rows.length === 0) {
      const which = effective();
      const why = search ? t('emptySearch')
        : scope === 'account' ? t('emptyMineAccount')
        : which === 'review' ? t('emptyReview')
        : scope === 'project' ? (which === 'mine' ? t('emptyMineProject') : t('emptyOpenProject'))
        : which === 'mine' ? t('emptyMine') : t('emptyOpen');
      mountEmpty(listRoot, { title: t('noPrs'), body: why, action: many ? undefined : { label: t('createPr'), onClick: showCreate } });
    } else {
      const byId = new Map(rows.map((row) => [`${repoId(row.repo)}#${row.pr.id}`, row]));
      const showAuthor = effective() !== 'mine';
      mountList(listRoot, {
        ariaLabel: t('pullRequests'),
        items: [...byId].map(([id, { repo, pr }]) => ({
          id,
          title: `#${pr.id} ${pr.title}`,
          subtitle: [
            many ? isolate(rowLabel(repo)) : null,
            isolate(`${pr.source.branch.name} → ${pr.destination.branch.name}`),
            showAuthor ? pr.author.display_name : null,
          ].filter(Boolean).join(' · '),
          meta: relativeTime(pr.updated_on),
          badge: pr.draft
            ? { label: t('listDraft'), tone: 'neutral' as const }
            : pr.participants.some((participant) => participant.state === 'changes_requested')
              ? { label: t('listChanges'), tone: 'warning' as const }
              : pr.participants.some((participant) => participant.approved)
                ? { label: t('listApproved'), tone: 'success' as const }
                : undefined,
        })),
        onSelect: (id) => {
          const row = byId.get(id);
          if (row) void detailView?.show(row.repo, row.pr.id);
        },
      });
    }
    if (loaded.failed.length > 0) listRoot.append(el('div', 'bb-small bb-muted', t('notLoaded', { repos: loaded.failed.join(', ') })));
  };

  const fill = async () => {
    const mineFill = ++generation;
    clear(listRoot);
    mountSpinner(listRoot, { size: 'sm', label: t('loadingPrs') });
    try {
      const result = await fetchRows(choice);
      if (mineFill !== generation) return;
      loaded = result;
      filterTabs?.update({ items: filterItems(loaded.counts) });
      draw();
    } catch (error) {
      if (mineFill !== generation) return;
      clear(listRoot);
      mountBanner(listRoot, { tone: 'error', title: t('loadPrsFailed'), body: describeError(error), action: { label: t('retry'), onClick: () => void fill() } });
    }
  };
  if (mine === generation) await fill();
};

/* ---------- detail ---------- */

const buildTone = (state: BuildState): 'success' | 'error' | 'info' | 'warning' | 'neutral' =>
  state === 'passed' ? 'success' : state === 'failed' ? 'error' : state === 'running' ? 'info' : state === 'stopped' ? 'warning' : 'neutral';

const showBuilds = async () => {
  const mine = ++generation;
  clear(root);
  viewTabs(root, 'builds');
  if (!current) current = choices[0] ?? null;
  if (!current) {
    mountEmpty(root, { title: t('noBuilds'), body: t('noRepo') });
    return;
  }
  const repo = current.repo;
  const bar = box(root, 'bb-row');
  mountSelect(box(bar, 'bb-grow'), {
    value: current.id,
    placeholder: t('repository'),
    searchable: choices.length > 6,
    options: choices.map((choice) => ({
      id: choice.id,
      label: choice.local ? localLabel(choice.local) : repoKey(choice.repo),
      hint: choice.local ? repoKey(choice.repo) : t('addedByHand'),
    })),
    onChange: (id) => {
      const next = choices.find((choice) => choice.id === id);
      if (!next) return;
      current = next;
      if (directory) void host.storage.set(pickKey(directory), next.id).catch(() => {});
      void showBuilds();
    },
  });
  mountButton(bar, { label: t('refresh'), size: 'sm', variant: 'ghost', onClick: () => void showBuilds() });

  const body = box(root);
  mountSpinner(body, { size: 'sm', label: t('loadingBuilds') });
  let report: BuildReport;
  try {
    report = await api.builds(current.repo, current.local?.branch ?? undefined);
  } catch (error) {
    if (mine !== generation) return;
    clear(body);
    mountBanner(body, { tone: 'error', title: t('loadBuildsFailed'), body: describeError(error), action: { label: t('retry'), onClick: () => void showBuilds() } });
    return;
  }
  if (mine !== generation) return;
  clear(body);
  if (report.builds.length === 0) {
    mountEmpty(body, { title: t('noBuilds') });
    return;
  }

  const copyBuildLink = async (url: string) => {
    try {
      await host.writeClipboard(url);
      await say(host, 'success', t('linkCopied'));
    } catch (error) {
      await say(host, 'error', t('copyFailed', { error: describeError(error) }));
    }
  };

  const renderBuild = (parent: HTMLElement, build: Build, showMeta: boolean) => {
    const row = box(parent, 'bb-row bb-build-row');
    const content = box(row, 'bb-row bb-grow bb-click');
    content.style.flexWrap = 'nowrap';
    mountBadge(content, { label: pipelineStateLabel(build.state), tone: buildTone(build.state) });
    const main = box(content, 'bb-grow');
    const title = main.appendChild(el('div', 'bb-small bb-ellipsis', build.name));
    title.title = build.name;
    const parts = showMeta
      ? [
          build.branch ? isolate(build.branch) : null,
          build.commit ? isolate(build.commit.slice(0, 10)) : null,
          build.trigger ? isolate(build.trigger) : null,
          build.created ? relativeTime(build.created) : null,
        ]
      : [build.trigger ? isolate(build.trigger) : null];
    const meta = parts.filter(Boolean).join(' · ');
    if (meta) {
      const detail = main.appendChild(el('div', 'bb-small bb-muted bb-ellipsis', meta));
      detail.title = meta;
    }
    if (build.url) {
      content.addEventListener('click', () => void host.openUrl(build.url!));
      const copy = el('span', 'bb-build-copy');
      row.append(copy);
      mountButton(copy, { label: t('copyLink'), size: 'xs', variant: 'ghost', onClick: () => void copyBuildLink(build.url!) });
    }
  };

  if (report.kind === 'pipelines') {
    body.append(el('div', 'bb-h', t('buildsRecent')));
    for (const build of report.builds) renderBuild(body, build, true);
    return;
  }

  body.append(el('div', 'bb-h', t('buildsFor', { branch: isolate(report.branch ?? '') })));
  const groups = new Map<string, Build[]>();
  for (const build of report.builds) {
    const key = build.commit ?? '';
    groups.set(key, [...(groups.get(key) ?? []), build]);
  }
  for (const [commit, list] of groups) {
    const card = box(body, 'bb-card bb-stack');
    const head = box(card, 'bb-row');
    const hash = commit
      ? el('a', 'bb-small bb-mono bb-link', commit.slice(0, 10))
      : el('span', 'bb-small bb-mono', '');
    if (commit) {
      hash.setAttribute('href', commitUrl(repo, commit));
      hash.addEventListener('click', (event) => {
        event.preventDefault();
        void host.openUrl(commitUrl(repo, commit));
      });
    }
    head.append(hash);
    const message = list[0]?.commitMessage;
    if (message) {
      const text = el('span', 'bb-small bb-muted bb-ellipsis bb-grow', message);
      text.title = message;
      head.append(text);
    }
    const created = list[0]?.created;
    if (created) head.append(el('span', 'bb-small bb-muted', relativeTime(created)));
    for (const build of list) renderBuild(card, build, false);
  }
  body.append(el('div', 'bb-small bb-muted', t('buildStatusesNote')));
};

const detail = createDetailView({
  host,
  api,
  root,
  begin: () => ++generation,
  current: () => generation,
  showList: () => void showList(),
  renderBodyText: (parent, text) => renderBodyText(parent, text),
});
detailView = detail;

/* ---------- create ---------- */

function showCreate() {
  if (!current) return;
  generation++;
  const choice = current;
  clear(root);
  const top = box(root, 'bb-row');
  mountBackButton(top, { label: t('backToList'), size: 'sm', onClick: () => void showList() });
  top.append(el('div', 'bb-grow'));
  root.append(el('div', 'bb-h', t('newPrIn', { repo: isolate(repoKey(choice.repo)) })));
  mountCreateForm(box(root), {
    host,
    api,
    repo: choice.repo,
    source: choice.local?.branch && !isDefaultBranch(choice.local.branch) ? choice.local.branch : null,
    onCreated: (pr) => void detailView?.show(choice.repo, pr.id),
    onCancel: () => void showList(),
  });
}

/* ---------- loading ---------- */

const load = async () => {
  const mine = ++generation;
  clear(root);
  let config: Awaited<ReturnType<typeof readServerConfig>> | null = null;
  let problem: unknown = null;
  const [manual, saved, savedScope] = await Promise.all([
    host.storage.get(MANUAL_KEY).catch(() => undefined),
    directory ? host.storage.get(pickKey(directory)).catch(() => undefined) : Promise.resolve(undefined),
    directory ? host.storage.get(scopeKey(directory)).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  try {
    config = await readServerConfig(host);
  } catch (error) {
    problem = error;
  }
  if (mine !== generation) return;

  server = config?.server ?? server;
  account = config?.account ?? account;
  hasToken = config?.hasToken ?? false;
  if (!server || !hasToken) {
    showSetup(problem);
    return;
  }
  if (!directory) {
    viewTabs(root, 'prs');
    const row = box(root, 'bb-row');
    row.append(el('div', 'bb-grow bb-small bb-muted', t('openProject')));
    return;
  }

  mountSpinner(root, { size: 'sm', label: t('findingRepos') });
  let detection: Awaited<ReturnType<typeof detectRepos>>;
  try {
    detection = await detectRepos(host, server);
  } catch (error) {
    if (mine !== generation) return;
    clear(root);
    mountBanner(root, { tone: 'error', title: t('gitReadFailed'), body: describeError(error) });
    return;
  }
  if (mine !== generation) return;

  const active = detection.repos;
  choices = active.map((local) => ({ id: localId(local), repo: local.repo, local }));
  for (const key of Array.isArray(manual) ? manual : []) {
    const repo = typeof key === 'string' ? parseStoredRepo(key, server) : null;
    // Keep manual entries for the connected server; an entry from another
    // server would fail every call with SERVER_CHANGED.
    if (repo && repo.instance.origin === server) choices.push({ id: `manual|${repoId(repo)}`, repo, local: null });
  }

  if (choices.length === 0) {
    setScope('account');
    await showList();
    return;
  }

  const preferred = preferredRepo(active);
  current = choices.find((choice) => choice.id === saved)
    ?? choices.find((choice) => choice.local === preferred && preferred !== null)
    ?? choices[0]
    ?? null;
  // A project with submodules opens on all of its repositories.
  scope = savedScope === 'repo' || savedScope === 'project' || savedScope === 'account'
    ? savedScope
    : active.length > 1 ? 'project' : 'repo';
  await showList();
};

const onContext = (context: HostReadyContext) => {
  const languageChanged = setLocale(context.locale);
  const nextDirectory = context.directory ?? null;
  if (mounted && !languageChanged && nextDirectory === directory) return;
  mounted = true;
  directory = nextDirectory;
  void load();
};

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  onContext(context);
});
host.onDirectory((next) => {
  if (!mounted || next === directory) return;
  directory = next;
  void load();
});
host.onServiceEvent(({ topic }) => {
  if (topic === 'config-changed') void load();
});