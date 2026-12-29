import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBanner,
  mountBadge,
  mountButton,
  mountCheckbox,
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
  type Comment,
  type CommentAnchor,
  type CommitStatus,
  type PullRequest,
  type PullRequestCounts,
  type Repo,
  type User,
} from '../src/api.ts';
import { connectServer, readServerConfig } from '../src/server-config.ts';
import { mountPrActions } from '../src/actions.ts';
import { mountBackButton } from '../src/back.ts';
import { mountCreateForm } from '../src/create.ts';
import { box, clear, el, installStyle } from '../src/dom.ts';
import { createDiffIndex, renderDiffContext, renderDiffTree, type DiffFile, type DiffLine, type DiffMarkerLookup } from '../src/diff.ts';
import { mountRichText } from '../src/richtext.ts';
import { isolate, relativeTime, setLocale, t } from '../src/i18n/index.ts';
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
} from '../src/repo.ts';
import { renderPrSummary } from '../src/summary.ts';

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
          if (row) void showDetail(row.repo, row.pr.id);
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

type DetailTab = 'about' | 'diff' | 'comments' | 'tasks' | 'reviewers';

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

const showDetail = async (repo: Repo, id: number, tab: DetailTab = 'about') => {
  const mine = ++generation;
  clear(root);
  const top = box(root, 'bb-row');
  mountBackButton(top, { label: t('backToList'), size: 'sm', onClick: () => void showList() });
  top.append(el('div', 'bb-grow'));
  mountButton(top, { label: t('refresh'), size: 'sm', variant: 'ghost', onClick: () => void showDetail(repo, id, active) });
  const body = box(root, 'bb-stack');
  mountSpinner(body, { size: 'sm', label: t('loadingPr', { id }) });

  let active: DetailTab = tab;
  let pr: PullRequest;
  let statuses: CommitStatus[] | null;
  let meId: string;
  try {
    const [loaded, me] = await Promise.all([api.pullRequest(repo, id), api.me(repo)]);
    pr = loaded;
    meId = me.id;
    statuses = await api.statuses(repo, pr).catch(() => null);
  } catch (error) {
    if (mine !== generation) return;
    clear(body);
    mountBanner(body, { tone: 'error', title: t('prLoadFailed', { id }), body: describeError(error), action: { label: t('retry'), onClick: () => void showDetail(repo, id, tab) } });
    return;
  }
  if (mine !== generation) return;
  clear(body);
  renderPrSummary(body, host, pr, statuses);
  mountPrActions(body, { host, api, repo, pr, meId, onChanged: () => void showDetail(repo, id, active) });

  const tabItems: { id: DetailTab; label: string; count?: number }[] = [
    { id: 'about', label: t('description') },
    { id: 'diff', label: t('tabDiff') },
    { id: 'comments', label: t('tabComments'), count: pr.comment_count || undefined },
    ...(repo.instance.kind === 'dc' || pr.task_count > 0
      ? [{ id: 'tasks' as const, label: t('tabTasks'), count: pr.task_count || undefined }]
      : []),
    { id: 'reviewers', label: t('tabReviewers'), count: pr.reviewers.length || undefined },
  ];
  const tabs = mountTabs(box(body), {
    activeId: active,
    items: tabItems,
    onChange: (next) => {
      active = next as DetailTab;
      tabs.update({ activeId: active });
      show();
    },
  });
  const panes: Record<DetailTab, HTMLElement> = {
    about: box(body, 'bb-stack'),
    diff: box(body, 'bb-stack'),
    comments: box(body, 'bb-stack'),
    tasks: box(body, 'bb-stack'),
    reviewers: box(body, 'bb-stack'),
  };
  const drawn = new Set<DetailTab>();
  const show = () => {
    for (const [key, pane] of Object.entries(panes)) pane.hidden = key !== active;
    if (drawn.has(active)) return;
    drawn.add(active);
    if (active === 'about') drawAbout(panes.about, repo, pr, () => void showDetail(repo, id, 'about'));
    if (active === 'diff') void drawDiff(panes.diff, repo, pr, () => void showDetail(repo, id, 'diff'));
    if (active === 'comments') void drawComments(panes.comments, repo, pr, meId, () => void showDetail(repo, id, 'comments'));
    if (active === 'tasks') void drawTasks(panes.tasks, repo, pr, () => void showDetail(repo, id, 'tasks'));
    if (active === 'reviewers') void drawReviewers(panes.reviewers, repo, pr, () => void showDetail(repo, id, 'reviewers'));
  };
  show();
};

const drawAbout = (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
  clear(pane);
  const text = box(pane, 'bb-card');
  if (pr.description.trim()) renderBodyText(text, pr.description);
  else text.append(el('div', 'bb-muted', t('noDescription')));
  if (pr.state !== 'OPEN') return;
  mountButton(box(pane, 'bb-row'), {
    label: t('editTitleDescription'),
    size: 'sm',
    variant: 'outline',
    onClick: () => {
      clear(pane);
      const draft = { title: pr.title, description: pr.description };
      const title = mountTextField(box(pane), { label: t('title'), value: draft.title, onChange: (value) => { draft.title = value; title.update({ value }); } });
      const description = mountTextField(box(pane), {
        label: t('description'),
        value: draft.description,
        multiline: true,
        rows: 10,
        onChange: (value) => { draft.description = value; description.update({ value }); },
      });
      const errorRoot = box(pane);
      const row = box(pane, 'bb-row');
      const save = mountButton(row, {
        label: t('save'),
        size: 'sm',
        onClick: async () => {
          if (!draft.title.trim()) {
            title.update({ error: t('titleEmpty') });
            return;
          }
          save.update({ loading: true, disabled: true });
          try {
            await api.updatePullRequest(repo, pr, { title: draft.title.trim(), description: draft.description });
            await say(host, 'success', t('updated', { id: pr.id }));
            reload();
          } catch (error) {
            save.update({ loading: false, disabled: false });
            clear(errorRoot);
            mountBanner(errorRoot, { tone: 'error', title: t('notSaved'), body: describeError(error, { write: true }) });
          }
        },
      });
      mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => drawAbout(pane, repo, pr, reload) });
    },
  });
};

const drawDiff = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
  mountSpinner(pane, { size: 'sm', label: t('loadingDiff') });
  try {
    const commentsPromise: Promise<Comment[]> = api.comments(repo, pr.id).catch(() => []);
    const [diff, comments] = await Promise.all([api.diff(repo, pr), commentsPromise]);
    clear(pane);
    if (!diff.trim()) {
      pane.append(el('div', 'bb-muted', t('diffEmpty')));
      return;
    }

    const known = new Set(comments.map((comment) => comment.id));
    const byParent = new Map<number | null, Comment[]>();
    for (const comment of comments) {
      const parent = comment.parent && known.has(comment.parent.id) ? comment.parent.id : null;
      byParent.set(parent, [...(byParent.get(parent) ?? []), comment]);
    }
    const openRoots = (byParent.get(null) ?? []).filter(
      (comment) =>
        Boolean(comment.anchor?.path) &&
        comment.anchor?.line !== undefined &&
        !comment.anchor.orphaned &&
        !comment.deleted &&
        !comment.threadResolved &&
        !(comment.task && comment.taskState === 'RESOLVED'),
    );
    const matches = (anchor: NonNullable<Comment['anchor']>, line: DiffLine) => {
      if (anchor.line === undefined) return false;
      const preferOld = anchor.fileType === 'FROM' || anchor.lineType === 'REMOVED';
      if (preferOld) return line.oldLine === anchor.line;
      if (line.kind === 'del') return false;
      return line.newLine === anchor.line;
    };
    const threadsFor = (file: DiffFile, line: DiffLine) =>
      openRoots.filter((comment) => {
        const anchor = comment.anchor;
        return Boolean(anchor && anchor.path === file.path && matches(anchor, line));
      });
    const markers: DiffMarkerLookup = {
      line: (file, line) => threadsFor(file, line).length,
      file: (path) => openRoots.filter((comment) => comment.anchor?.path === path).length,
    };

    let panel: { element: HTMLElement; row: HTMLElement } | null = null;
    const closePanel = () => {
      panel?.element.remove();
      panel?.row.classList.remove('composing');
      panel = null;
    };

    const changeTask = async (comment: Comment, resolved: boolean) => {
      try {
        await api.setTask(repo, pr, comment, resolved);
        await say(host, 'success', t('taskUpdated'));
        reload();
      } catch (error) {
        await say(host, 'error', describeError(error, { write: true }));
      }
    };
    const changeThread = async (comment: Comment, resolved: boolean) => {
      try {
        await api.setThreadResolved(repo, pr, comment, resolved);
        await say(host, 'success', t('threadUpdated'));
        reload();
      } catch (error) {
        await say(host, 'error', describeError(error, { write: true }));
      }
    };

    const openReply = (node: HTMLElement, root: Comment) => {
      node.querySelector('.bb-thread-reply-box')?.remove();
      const holder = box(node, 'bb-thread-reply-box');
      let text = '';
      const field = mountTextField(holder, {
        label: t('reply'),
        value: '',
        multiline: true,
        rows: 2,
        placeholder: t('markdown'),
        onChange: (value) => {
          text = value;
          field.update({ value });
        },
      });
      const actions = box(holder, 'bb-row');
      const send = mountButton(actions, {
        label: t('send'),
        size: 'sm',
        onClick: async () => {
          if (!text.trim()) return;
          send.update({ loading: true, disabled: true });
          try {
            await api.reply(repo, pr.id, root.id, text.trim());
            await say(host, 'success', t('commentSent'));
            reload();
          } catch (error) {
            send.update({ loading: false, disabled: false });
            await say(host, 'error', describeError(error, { write: true }));
          }
        },
      });
      mountButton(actions, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => holder.remove() });
      holder.scrollIntoView({ block: 'nearest' });
    };

    const drawThreadComment = (parent: HTMLElement, comment: Comment, depth: number, root: Comment) => {
      const node = box(parent, depth > 0 ? 'bb-thread-reply' : 'bb-thread-root');
      const meta = box(node, 'bb-row bb-small bb-muted');
      meta.append(el('span', undefined, t('authorTime', { author: comment.user.display_name, time: relativeTime(comment.created_on) })));
      if (comment.task) {
        mountBadge(meta, {
          label: comment.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
          tone: comment.taskState === 'RESOLVED' ? 'success' : 'warning',
        });
      }
      renderBodyText(box(node), comment.content.raw);
      if (depth === 0) {
        const actions = box(node, 'bb-row');
        mountButton(actions, { label: t('reply'), size: 'xs', variant: 'ghost', onClick: () => openReply(node, root) });
        if (repo.instance.kind === 'dc' && comment.canTransition !== false) {
          const task = Boolean(comment.task);
          mountButton(actions, {
            label: task ? (comment.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask')) : comment.threadResolved ? t('reopenTask') : t('resolveTask'),
            size: 'xs',
            variant: 'outline',
            onClick: () => void (task ? changeTask(comment, comment.taskState !== 'RESOLVED') : changeThread(comment, !comment.threadResolved)),
          });
        }
      }
      for (const reply of (byParent.get(comment.id) ?? []).filter((entry) => !entry.deleted)) drawThreadComment(node, reply, depth + 1, root);
    };

    const openThread = (file: DiffFile, line: DiffLine, row: HTMLElement) => {
      const roots = threadsFor(file, line);
      if (roots.length === 0) return;
      const same = panel?.row === row && panel.element.classList.contains('bb-inline-thread');
      closePanel();
      if (same) return;
      row.classList.add('composing');
      const thread = el('div', 'bb-inline-thread');
      row.after(thread);
      panel = { element: thread, row };
      const card = box(thread, 'bb-card bb-stack');
      for (const root of roots) {
        const node = box(card, 'bb-thread');
        drawThreadComment(node, root, 0, root);
      }
      thread.scrollIntoView({ block: 'nearest' });
    };

    const openComposer = (file: DiffFile, line: DiffLine, row: HTMLElement) => {
      const lineNo = line.kind === 'del' ? line.oldLine : line.newLine ?? line.oldLine;
      if (lineNo === undefined) return;
      const anchor: CommentAnchor =
        line.kind === 'del'
          ? { path: file.path, line: lineNo, lineType: 'REMOVED', fileType: 'FROM' }
          : { path: file.path, line: lineNo, lineType: line.kind === 'add' ? 'ADDED' : 'CONTEXT', fileType: 'TO' };

      closePanel();
      row.classList.add('composing');
      const composer = el('div', 'bb-inline-composer');
      row.after(composer);
      panel = { element: composer, row };
      const card = box(composer, 'bb-card bb-stack');
      card.append(el('div', 'bb-small bb-muted', t('commentOnLine', { path: file.path, line: String(lineNo) })));

      let text = '';
      let task = false;
      const field = mountTextField(card, {
        label: t('newComment'),
        value: '',
        multiline: true,
        rows: 3,
        placeholder: t('markdown'),
        onChange: (value) => {
          text = value;
          field.update({ value });
        },
      });
      if (repo.instance.kind === 'dc') mountCheckbox(card, { label: t('taskComment'), checked: false, onChange: (checked) => { task = checked; } });

      const actions = box(card, 'bb-row');
      const send = mountButton(actions, {
        label: t('send'),
        size: 'sm',
        onClick: async () => {
          if (!text.trim()) return;
          send.update({ loading: true, disabled: true });
          try {
            await api.comment(repo, pr.id, text.trim(), { task, anchor });
            await say(host, 'success', t('commentSent'));
            reload();
          } catch (error) {
            send.update({ loading: false, disabled: false });
            await say(host, 'error', describeError(error, { write: true }));
          }
        },
      });
      mountButton(actions, { label: t('cancel'), variant: 'ghost', size: 'sm', onClick: closePanel });
      composer.scrollIntoView({ block: 'nearest' });
    };

    renderDiffTree(pane, diff, { onLine: openComposer, markers, onMarker: openThread });
  } catch (error) {
    clear(pane);
    mountBanner(pane, { tone: 'error', title: t('diffFailed'), body: describeError(error) });
  }
};

const drawComments = async (pane: HTMLElement, repo: Repo, pr: PullRequest, meId: string, reload: () => void) => {
  mountSpinner(pane, { size: 'sm', label: t('loadingComments') });
  let comments: Comment[];
  let diff: string | null = null;
  const diffPromise = api.diff(repo, pr).then((text) => { diff = text; }, () => null);
  try {
    comments = await api.comments(repo, pr.id);
  } catch (error) {
    clear(pane);
    mountBanner(pane, { tone: 'error', title: t('commentsFailed'), body: describeError(error) });
    return;
  }
  await diffPromise;
  const diffIndex = diff ? createDiffIndex(diff) : null;
  clear(pane);
  const byParent = new Map<number | null, Comment[]>();
  const known = new Set(comments.map((comment) => comment.id));
  for (const comment of comments) {
    const parent = comment.parent && known.has(comment.parent.id) ? comment.parent.id : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), comment]);
  }

  let replyTo: number | null = null;
  let replyInfo: HTMLElement;
  const setReply = (id: number | null) => {
    replyTo = id;
    clear(replyInfo);
    if (id === null) return;
    const row = box(replyInfo, 'bb-row bb-small bb-muted');
    row.append(el('span', undefined, t('replyingTo', { id })));
    mountButton(row, { label: t('cancel'), size: 'xs', variant: 'ghost', onClick: () => setReply(null) });
  };
  const changeTask = async (comment: Comment, resolved: boolean) => {
    try {
      await api.setTask(repo, pr, comment, resolved);
      await say(host, 'success', t('taskUpdated'));
      reload();
    } catch (error) {
      await say(host, 'error', describeError(error, { write: true }));
    }
  };
  const changeThread = async (comment: Comment, resolved: boolean) => {
    try {
      await api.setThreadResolved(repo, pr, comment, resolved);
      await say(host, 'success', t('threadUpdated'));
      reload();
    } catch (error) {
      await say(host, 'error', describeError(error, { write: true }));
    }
  };
  const startEdit = (comment: Comment, root: HTMLElement) => {
    clear(root);
    let text = comment.content.raw;
    const field = mountTextField(root, {
      label: t('edit'),
      value: text,
      multiline: true,
      rows: 3,
      onChange: (value) => {
        text = value;
        field.update({ value });
      },
    });
    const row = box(root, 'bb-row');
    const save = mountButton(row, {
      label: t('save'),
      size: 'sm',
      onClick: async () => {
        if (!text.trim()) return;
        save.update({ loading: true, disabled: true });
        try {
          await api.editComment(repo, pr, comment, text.trim());
          await say(host, 'success', t('commentUpdated'));
          reload();
        } catch (error) {
          save.update({ loading: false, disabled: false });
          await say(host, 'error', describeError(error, { write: true }));
        }
      },
    });
    mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => clear(root) });
  };

  const startDelete = (comment: Comment, root: HTMLElement) => {
    clear(root);
    mountBanner(root, {
      tone: 'warning',
      title: t('deleteCommentTitle'),
      body: t('deleteCommentBody'),
      action: {
        label: t('deleteComment'),
        onClick: async () => {
          clear(root);
          try {
            await api.deleteComment(repo, pr, comment);
            await say(host, 'success', t('commentDeleted'));
            reload();
          } catch (error) {
            await say(host, 'error', describeError(error, { write: true }));
          }
        },
      },
    });
    mountButton(box(root, 'bb-row'), { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => clear(root) });
  };

  const draw = (parent: number | null, depth: number) => {
    for (const comment of byParent.get(parent) ?? []) {
      const node = box(pane, depth > 0 ? 'bb-comment reply' : 'bb-comment');
      const meta = box(node, 'bb-row bb-small bb-muted');
      meta.append(el('span', undefined, t('authorTime', { author: comment.user.display_name, time: relativeTime(comment.created_on) })));
      if (comment.anchor) {
        meta.append(el('span', 'bb-mono', `${comment.anchor.path}${comment.anchor.line !== undefined ? `:${comment.anchor.line}` : ''}`));
      }
      if (comment.task) {
        mountBadge(meta, {
          label: comment.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
          tone: comment.taskState === 'RESOLVED' ? 'success' : 'warning',
        });
      } else if (comment.threadResolved) {
        mountBadge(meta, { label: t('taskResolved'), tone: 'success' });
      }
      if (comment.anchor && diffIndex) {
        const context = diffIndex.context(comment.anchor);
        if (context) renderDiffContext(node, context);
      }
      renderBodyText(box(node), comment.content.raw);
      const editRoot = box(node);
      const actions = box(node, 'bb-row');
      mountButton(actions, { label: t('reply'), size: 'xs', variant: 'ghost', onClick: () => setReply(comment.id) });
      if (repo.instance.kind === 'dc' && comment.task && comment.canTransition !== false) {
        mountButton(actions, {
          label: comment.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask'),
          size: 'xs',
          variant: 'outline',
          onClick: () => void changeTask(comment, comment.taskState !== 'RESOLVED'),
        });
      } else if (repo.instance.kind === 'dc' && depth === 0 && comment.canTransition !== false) {
        mountButton(actions, {
          label: comment.threadResolved ? t('reopenTask') : t('resolveTask'),
          size: 'xs',
          variant: 'outline',
          onClick: () => void changeThread(comment, !comment.threadResolved),
        });
      }
      if (comment.user.id === meId) {
        mountButton(actions, { label: t('edit'), size: 'xs', variant: 'ghost', onClick: () => startEdit(comment, editRoot) });
        mountButton(actions, { label: t('deleteComment'), size: 'xs', variant: 'ghost', onClick: () => startDelete(comment, editRoot) });
      }
      draw(comment.id, depth + 1);
    }
  };
  if (comments.length === 0) pane.append(el('div', 'bb-muted', t('noComments')));
  else draw(null, 0);

  replyInfo = box(pane);
  let text = '';
  const field = mountTextField(box(pane), {
    label: t('newComment'),
    value: '',
    multiline: true,
    rows: 3,
    placeholder: t('markdown'),
    onChange: (value) => { text = value; field.update({ value }); },
  });
  const send = mountButton(box(pane, 'bb-row'), {
    label: t('send'),
    size: 'sm',
    onClick: async () => {
      if (!text.trim()) return;
      send.update({ loading: true, disabled: true });
      try {
        if (replyTo === null) await api.comment(repo, pr.id, text.trim());
        else await api.reply(repo, pr.id, replyTo, text.trim());
        await say(host, 'success', t('commentSent'));
        reload();
      } catch (error) {
        send.update({ loading: false, disabled: false });
        await say(host, 'error', describeError(error, { write: true }));
      }
    },
  });
};

const drawTasks = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
  mountSpinner(pane, { size: 'sm', label: t('loadingComments') });
  let comments: Comment[];
  let diff: string | null = null;
  const diffPromise = api.diff(repo, pr).then((text) => { diff = text; }, () => null);
  try {
    comments = await api.comments(repo, pr.id);
  } catch (error) {
    clear(pane);
    mountBanner(pane, { tone: 'error', title: t('commentsFailed'), body: describeError(error) });
    return;
  }
  await diffPromise;
  const diffIndex = diff ? createDiffIndex(diff) : null;
  clear(pane);
  const tasks = comments.filter((comment) => comment.task);
  if (tasks.length === 0) {
    pane.append(el('div', 'bb-muted', t('noTasks')));
    return;
  }
  const changeTask = async (comment: Comment) => {
    try {
      await api.setTask(repo, pr, comment, comment.taskState !== 'RESOLVED');
      await say(host, 'success', t('taskUpdated'));
      reload();
    } catch (error) {
      await say(host, 'error', describeError(error, { write: true }));
    }
  };
  const ordered = [...tasks].sort((a, b) => (a.taskState === 'RESOLVED' ? 1 : 0) - (b.taskState === 'RESOLVED' ? 1 : 0));
  for (const task of ordered) {
    const card = box(pane, 'bb-card bb-stack');
    const meta = box(card, 'bb-row bb-small bb-muted');
    meta.append(el('span', undefined, t('authorTime', { author: task.user.display_name, time: relativeTime(task.created_on) })));
    if (task.anchor) {
      meta.append(el('span', 'bb-mono', `${task.anchor.path}${task.anchor.line !== undefined ? `:${task.anchor.line}` : ''}`));
    }
    mountBadge(meta, {
      label: task.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
      tone: task.taskState === 'RESOLVED' ? 'success' : 'warning',
    });
    if (task.anchor && diffIndex) {
      const context = diffIndex.context(task.anchor);
      if (context) renderDiffContext(card, context);
    }
    renderBodyText(box(card), task.content.raw);
    if (repo.instance.kind === 'dc' && task.canTransition !== false) {
      mountButton(box(card, 'bb-row'), {
        label: task.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask'),
        size: 'xs',
        variant: 'outline',
        onClick: () => void changeTask(task),
      });
    }
  }
};

const drawReviewers = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
  const chosen = new Map<string, string>(pr.reviewers.map((user) => [user.id, user.display_name]));
  const stateOf = (id: string) => {
    const participant = pr.participants.find((entry) => entry.user.id === id);
    if (participant?.approved) return { label: t('listApproved'), tone: 'success' as const };
    if (participant?.state === 'changes_requested') return { label: t('listChanges'), tone: 'warning' as const };
    return null;
  };
  const listRoot = box(pane, 'bb-stack');
  const addRoot = box(pane);
  const saveRoot = box(pane, 'bb-row');
  let members: User[] = [];
  let reviewTimer: ReturnType<typeof setTimeout> | undefined;

  const drawChosen = () => {
    clear(listRoot);
    if (chosen.size === 0) listRoot.append(el('div', 'bb-muted', t('noReviewers')));
    for (const [id, name] of chosen) {
      const row = box(listRoot, 'bb-row');
      row.append(el('div', 'bb-grow', name));
      const state = stateOf(id);
      if (state) mountBadge(row, state);
      if (pr.state === 'OPEN') mountButton(row, { label: t('remove'), size: 'xs', variant: 'ghost', onClick: () => { chosen.delete(id); drawChosen(); drawAdd(); } });
    }
  };
  /** Data Center has too many users for a client-side list: ask the server. */
  const drawSearch = () => {
    let query = '';
    let results: User[] = [];
    const resultsRoot = box(addRoot, 'bb-stack');
    let field: ReturnType<typeof mountTextField>;
    const search = async (text: string) => {
      try {
        const found = await api.searchUsers(repo, text);
        if (query.trim() !== text) return;
        results = found.filter((user) => user.id !== pr.author.id && !chosen.has(user.id));
        clear(resultsRoot);
        if (results.length === 0) {
          resultsRoot.append(el('div', 'bb-small bb-muted', t('emptySearch')));
          return;
        }
        mountList(resultsRoot, {
          ariaLabel: t('addReviewer'),
          items: results.map((user) => ({ id: user.id, title: user.display_name, subtitle: user.nickname })),
          onSelect: (id) => {
            const user = results.find((entry) => entry.id === id);
            if (!user) return;
            chosen.set(user.id, user.display_name);
            query = '';
            field.update({ value: '' });
            clear(resultsRoot);
            drawChosen();
          },
        });
      } catch (error) {
        clear(resultsRoot);
        mountBanner(resultsRoot, { tone: 'warning', title: t('membersUnavailable'), body: describeError(error) });
      }
    };
    field = mountTextField(addRoot, {
      label: t('addReviewer'),
      value: '',
      placeholder: t('name'),
      onChange: (value) => {
        query = value;
        clearTimeout(reviewTimer);
        const text = value.trim();
        if (text.length < 2) {
          clear(resultsRoot);
          return;
        }
        reviewTimer = setTimeout(() => void search(text), 300);
      },
    });
  };

  const drawAdd = () => {
    clearTimeout(reviewTimer);
    clear(addRoot);
    if (pr.state !== 'OPEN') return;
    if (repo.instance.kind === 'dc') {
      drawSearch();
      return;
    }
    if (members.length === 0) return;
    const options = members
      .filter((user) => user.id !== pr.author.id && !chosen.has(user.id))
      .map((user) => ({ id: user.id, label: user.display_name, hint: user.nickname }));
    if (options.length === 0) return;
    mountSelect(addRoot, {
      value: null,
      placeholder: t('addReviewer'),
      searchable: true,
      searchPlaceholder: t('name'),
      options,
      onChange: (id) => {
        const user = members.find((member) => member.id === id);
        if (user) chosen.set(user.id, user.display_name);
        drawChosen();
        drawAdd();
      },
    });
  };
  drawChosen();
  if (pr.state !== 'OPEN') return;
  const save = mountButton(saveRoot, {
    label: t('saveReviewers'),
    size: 'sm',
    onClick: async () => {
      save.update({ loading: true, disabled: true });
      try {
        await api.updatePullRequest(repo, pr, { reviewers: [...chosen.keys()] });
        await say(host, 'success', t('reviewersUpdated'));
        reload();
      } catch (error) {
        save.update({ loading: false, disabled: false });
        await say(host, 'error', describeError(error, { write: true }));
      }
    },
  });
  if (repo.instance.kind === 'dc') {
    drawAdd();
  } else {
    try {
      members = await api.members(repo);
      drawAdd();
    } catch (error) {
      mountBanner(addRoot, { tone: 'warning', title: t('membersUnavailable'), body: describeError(error) });
    }
  }
};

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
    onCreated: (pr) => void showDetail(choice.repo, pr.id),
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
