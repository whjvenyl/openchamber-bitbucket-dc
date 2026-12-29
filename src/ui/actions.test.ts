import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from './test-dom.ts';
import { mountPrActions, type PrActionsContext } from './actions.ts';
import type { Api, PullRequest, Repo } from '../client/api.ts';
import type { MergeCheck } from '../shared/panel-types.ts';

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
  close_source_branch: true,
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
  compact?: boolean;
  mergeCheck?: MergeCheck;
  strategies?: { strategies: string[]; fallback: string };
  extra?: PrActionsContext['extra'];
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
    compact: options.compact ?? false,
    extra: options.extra,
    onChanged: () => { changed += 1; },
  });
  return { root, host, api, calls, parent, changed: () => changed };
};

describe('PR action rendering', () => {
  beforeEach(resetTestDocument);

  test('compact author actions toggle More/Less in place and run merge, draft and decline actions', async () => {
    const app = setup({ compact: true, extra: [{ label: 'Refresh', run: () => {} }] });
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
    expect(app.calls.merge).toEqual([[repo, 5, 'squash', true]]);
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

  test('compact non-author actions approve directly and keep merge behind More', async () => {
    const app = setup({
      compact: true,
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

  test('compact merge blocked shows the first blocker, disables the merge flow and marks the button', async () => {
    const app = setup({
      compact: true,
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

  test('compact draft action offers ready-for-review instead of merge', async () => {
    const app = setup({ compact: true, pr: { ...pr, draft: true } });
    await wait();
    const row = app.parent.querySelector('.bb-stack > .bb-row') as HTMLElement;
    expect(row.textContent).toContain('Ready for review');
    expect(row.textContent).not.toContain('Merge');
    button('Ready for review', row).click();
    await wait();
    expect(app.calls.updatePullRequest).toEqual([[repo, { ...pr, draft: true }, { draft: false }]]);
  });

  test('non-compact actions use the secondary menu and blocked hint badge', async () => {
    const app = setup({
      compact: false,
      mergeCheck: { canMerge: false, blockers: [{ title: 'Needs approval' }] },
    });
    await wait();
    const row = app.parent.querySelector('.bb-stack > .bb-row') as HTMLElement;
    expect(row.textContent).toContain('Blocked');
    expect(row.textContent).toContain('Merge');
    expect(row.textContent).toContain('Send to agent');
    const trigger = button('More ▾', row);
    trigger.click();
    const menu = app.parent.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    const option = (label: string) => {
      const found = Array.from(menu.querySelectorAll('button')).find((node) => node.textContent?.trim() === label);
      if (!found) throw new Error(`menu option ${label} missing`);
      return found as HTMLButtonElement;
    };
    option('Open in Bitbucket').click();
    expect(app.calls.openUrl).toEqual([pr.links.html.href]);

    trigger.click();
    option('Copy link').click();
    await wait();
    expect(app.calls.clipboard).toEqual([pr.links.html.href]);
    expect(app.calls.toast.at(-1)).toMatchObject({ kind: 'success' });

    trigger.click();
    option('Decline').click();
    const drawer = app.parent.querySelector('.bb-stack > .bb-stack') as HTMLElement;
    expect(drawer.textContent).toContain('Decline PR #5?');
  });

  test('non-compact review flow collects an optional note before approving', async () => {
    const app = setup({
      compact: false,
      pr: { ...pr, author: { id: 'linus', display_name: 'Linus', nickname: 'linus' } },
      meId: 'mona',
    });
    await wait();
    const row = app.parent.querySelector('.bb-stack > .bb-row') as HTMLElement;
    button('Approve', row).click();
    const drawer = app.parent.querySelector('.bb-stack > .bb-stack') as HTMLElement;
    const textarea = drawer.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    textarea.value = 'Looks good';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    button('Approve', drawer).click();
    await wait();
    expect(app.calls.comment).toEqual([[repo, 5, 'Looks good']]);
    expect(app.calls.approve).toEqual([[repo, 5, true]]);
    expect(app.changed()).toBe(1);
  });
});
