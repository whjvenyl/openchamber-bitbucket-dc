import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from '../test-dom.ts';
import { mountPrActions, type PrActionsContext } from './actions.ts';
import type { Api, PullRequest, Repo } from '../../client/api.ts';
import type { JiraLink } from '../../shared/jira-links.ts';
import type { MergeCheck } from '../../shared/work-status-types.ts';

const repo: Repo = { instance: { kind: 'dc', origin: 'https://bitbucket.example.com' }, owner: 'PROJ', slug: 'repo' };
const pr: PullRequest = {
  id: 5,
  title: 'Fix bug',
  description: 'Body',
  state: 'OPEN',
  draft: false,
  author: { id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' },
  source: { branch: { name: 'feature/test' }, commit: { hash: 'a'.repeat(40) } },
  destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
  reviewers: [{ id: 'linus', display_name: 'Linus', nickname: 'linus' }],
  participants: [
    { user: { id: 'linus', display_name: 'Linus', nickname: 'linus' }, role: 'REVIEWER', approved: false, state: 'changes_requested' },
  ],
  comment_count: 0,
  task_count: 0,
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: '2026-01-02T00:00:00.000Z',
  links: { html: { href: 'https://bitbucket.example.com/projects/PROJ/repos/repo/pull-requests/5' } },
  instance: repo.instance,
  version: 3,
};

const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

const button = (label: string, root: ParentNode = document.body) => {
  const found = Array.from(root.querySelectorAll('button')).find((node) => node.textContent?.trim() === label);
  if (!found) throw new Error(`button "${label}" not found in: ${root.textContent}`);
  return found as HTMLButtonElement;
};

const setup = (options: {
  pr?: PullRequest;
  meId?: string;
  mergeCheck?: MergeCheck;
  strategies?: { strategies: string[]; fallback: string };
  extra?: PrActionsContext['extra'];
  jiraLinks?: readonly JiraLink[];
} = {}) => {
  const calls = {
    mergeCheck: [] as unknown[][],
    mergeStrategies: [] as unknown[][],
    merge: [] as unknown[][],
    decline: [] as unknown[][],
    approve: [] as unknown[][],
    requestChanges: [] as unknown[][],
    comment: [] as unknown[][],
    updatePullRequest: [] as unknown[][],
    diff: [] as unknown[][],
    openUrl: [] as string[],
    clipboard: [] as string[],
    attach: [] as unknown[],
    toast: [] as Array<{ kind: string; message: string }>,
  };
  const host = {
    openUrl: async (url: string) => { calls.openUrl.push(url); },
    toast: async (request: { kind: string; message: string }) => { calls.toast.push(request); },
    writeClipboard: async (text: string) => { calls.clipboard.push(text); },
    attach: async (request: unknown) => { calls.attach.push(request); },
  } as unknown as HostClient;
  const api = {
    mergeCheck: async (...args: unknown[]) => {
      calls.mergeCheck.push(args);
      return options.mergeCheck ?? { canMerge: true, blockers: [] };
    },
    mergeStrategies: async (...args: unknown[]) => {
      calls.mergeStrategies.push(args);
      return options.strategies ?? { strategies: ['squash', 'merge_commit'], fallback: 'squash' };
    },
    merge: async (...args: unknown[]) => { calls.merge.push(args); return { queued: false }; },
    decline: async (...args: unknown[]) => { calls.decline.push(args); return {}; },
    approve: async (...args: unknown[]) => { calls.approve.push(args); return {}; },
    requestChanges: async (...args: unknown[]) => { calls.requestChanges.push(args); return {}; },
    comment: async (...args: unknown[]) => { calls.comment.push(args); return { id: 1 }; },
    updatePullRequest: async (...args: unknown[]) => { calls.updatePullRequest.push(args); return options.pr ?? pr; },
    diff: async (...args: unknown[]) => { calls.diff.push(args); return 'diff --git a/a b/a\n+hi'; },
  } as unknown as Api;
  const parent = document.createElement('div');
  document.body.append(parent);
  let changed = 0;
  const root = mountPrActions(parent, {
    host,
    api,
    repo,
    pr: options.pr ?? pr,
    meId: options.meId ?? 'mona',
    extra: options.extra,
    jiraLinks: options.jiraLinks,
    onChanged: () => { changed += 1; },
  });
  return { root, host, api, calls, parent, changed: () => changed };
};

describe('PR action rendering', () => {
  beforeEach(resetTestDocument);

  test('author actions toggle More/Less in place and run merge, draft and decline actions', async () => {
    const app = setup({ extra: [{ label: 'Refresh', run: () => {} }] });
    await wait();
    const stack = app.parent.querySelector('.bb-stack') as HTMLElement;
    const [row, more, drawer] = Array.from(stack.children) as [HTMLElement, HTMLElement, HTMLElement];
    expect(row.textContent).toContain('Merge');
    expect(row.textContent).toContain('To agent');
    expect(row.textContent).toContain('More ▾');
    expect(more.hidden).toBe(true);
    expect(more.textContent).toContain('Back to draft');
    expect(more.textContent).toContain('Decline');
    expect(more.textContent).toContain('Refresh');

    button('More ▾', row).click();
    expect(more.hidden).toBe(false);
    expect(more.textContent).toContain('Less ▴');
    expect(row.textContent).not.toContain('Less ▴');
    button('Less ▴', more).click();
    expect(more.hidden).toBe(true);
    expect(row.textContent).toContain('More ▾');

    button('Merge', row).click();
    expect(drawer.textContent).toContain('Checking whether this can merge');
    await wait();
    expect(drawer.textContent).toContain('main');
    button('Squash', drawer).click();
    await wait();
    expect(app.calls.merge).toEqual([[repo, 5, 'squash']]);
    expect(app.changed()).toBe(1);
    expect(app.calls.toast.at(-1)).toMatchObject({ kind: 'success' });

    button('To agent', row).click();
    await wait();
    expect(app.calls.diff).toHaveLength(1);
    expect(app.calls.attach).toHaveLength(1);
    expect(app.calls.toast.at(-1)).toMatchObject({ kind: 'success' });

    button('Back to draft', more).click();
    await wait();
    expect(app.calls.updatePullRequest).toEqual([[repo, pr, { draft: true }]]);
    expect(app.changed()).toBe(2);

    button('Decline', more).click();
    expect(drawer.textContent).toContain('Decline PR #5?');
    button('Decline', drawer).click();
    await wait();
    expect(app.calls.decline).toEqual([[repo, 5]]);
    expect(app.changed()).toBe(3);
  });

  test('non-author actions approve directly and keep merge behind More', async () => {
    const app = setup({
      pr: { ...pr, author: { id: 'linus', display_name: 'Linus', nickname: 'linus' } },
      meId: 'mona',
    });
    await wait();
    const stack = app.parent.querySelector('.bb-stack') as HTMLElement;
    const [row, more] = Array.from(stack.children) as [HTMLElement, HTMLElement];
    expect(row.textContent).toContain('Approve');
    expect(row.textContent).toContain('Request changes');
    expect(row.textContent).not.toContain('Merge');
    expect(more.textContent).toContain('Merge');
    button('Approve', row).click();
    await wait();
    expect(app.calls.approve).toEqual([[repo, 5, true]]);
    button('Request changes', row).click();
    await wait();
    expect(app.calls.requestChanges).toEqual([[repo, 5, true]]);
    expect(app.changed()).toBe(2);
  });

  test('merge blocked shows the first blocker, disables the merge flow and marks the button', async () => {
    const app = setup({
      mergeCheck: { canMerge: false, blockers: [{ title: 'Needs approval', detail: '2 required' }, { title: 'Second blocker' }] },
    });
    await wait();
    const row = app.parent.querySelector('.bb-stack > .bb-row') as HTMLElement;
    const merge = button('Merge blocked', row);
    merge.click();
    await wait();
    const drawer = app.parent.querySelector('.bb-stack > .bb-stack') as HTMLElement;
    expect(drawer.textContent).toContain('Needs approval');
    expect(drawer.textContent).toContain('2 required');
    expect(drawer.textContent).not.toContain('Second blocker');
    expect(app.calls.mergeStrategies).toEqual([]);
    expect(app.calls.merge).toEqual([]);
    button('Cancel', drawer).click();
    expect(drawer.textContent).toBe('');
  });

  test('hands linked Jira issues to the agent with the PR chip', async () => {
    const app = setup({
      jiraLinks: [{ key: 'PROJ-7', url: 'https://jira.example.com/browse/PROJ-7' }],
    });
    await wait();
    button('To agent', app.root).click();
    await wait();
    expect((app.calls.attach[0] as { text: string }).text)
      .toContain('Jira: PROJ-7 — https://jira.example.com/browse/PROJ-7');
  });

  test('draft action offers ready-for-review instead of merge', async () => {
    const app = setup({ pr: { ...pr, draft: true } });
    await wait();
    const row = app.parent.querySelector('.bb-stack > .bb-row') as HTMLElement;
    expect(row.textContent).toContain('Ready for review');
    expect(row.textContent).not.toContain('Merge');
    button('Ready for review', row).click();
    await wait();
    expect(app.calls.updatePullRequest).toEqual([[repo, { ...pr, draft: true }, { draft: false }]]);
  });
});
