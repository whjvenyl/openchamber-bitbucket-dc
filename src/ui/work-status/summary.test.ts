import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from '../test-dom.ts';
import { renderPrCompact } from './summary.ts';
import type { CommitStatus, PullRequest, Repo } from '../../shared/work-status-types.ts';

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
    { user: { id: 'linus', display_name: 'Linus', nickname: 'linus' }, role: 'REVIEWER', approved: true, state: 'approved' },
    { user: { id: 'ada', display_name: 'Ada', nickname: 'ada' }, role: 'REVIEWER', approved: false, state: 'changes_requested' },
  ],
  comment_count: 3,
  task_count: 2,
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: new Date().toISOString(),
  links: { html: { href: 'https://bitbucket.example.com/projects/PROJ/repos/repo/pull-requests/5' } },
  instance: repo.instance,
  version: 3,
};
const statuses: CommitStatus[] = [
  { key: 'build', name: 'Build', state: 'SUCCESSFUL', url: 'https://ci/build' },
  { key: 'tests', name: 'Tests', state: 'FAILED', url: 'https://ci/tests' },
];

const host = (options: { rejectSurface?: boolean } = {}) => {
  const opened: string[] = [];
  const surfaces: string[] = [];
  const client = {
    openUrl: async (url: string) => { opened.push(url); },
    openSurface: async (surface: string) => {
      if (options.rejectSurface) throw new Error('UNSUPPORTED');
      surfaces.push(surface);
    },
  } as unknown as HostClient;
  return { client, opened, surfaces };
};

describe('Work Status summary rendering', () => {
  beforeEach(resetTestDocument);

  test('renders compact PR with state, checks, merge readiness, links and external button', async () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const fake = host();
    const root = renderPrCompact(parent, fake.client, repo, pr, statuses, 'someone-else', { canMerge: true, blockers: [] });
    expect(root.querySelector('.bb-title')?.textContent).toBe('#5 Fix bug');
    expect(root.textContent).toContain('● failed');
    expect(root.textContent).toContain('✓ 1');
    expect(root.textContent).toContain('Changes requested: 1');
    expect(root.textContent).toContain('Ready to merge');
    expect(root.textContent).toContain('Comments: 3');
    expect(root.textContent).toContain('Tasks: 2');
    expect(root.textContent).toContain('repo → main');
    expect(root.textContent).toContain('Mona Lisa');
    const external = root.querySelector('button.bb-ext') as HTMLButtonElement;
    expect(external.textContent).toBe('↗');
    expect(external.getAttribute('aria-label')).toBe('Open in Bitbucket');
    external.click();
    (root.querySelector('.bb-title') as HTMLElement).click();
    expect(fake.surfaces).toEqual(['pr', 'pr']);
    expect(fake.opened).toEqual([]);
    const pipeline = Array.from(root.querySelectorAll('.bb-meta span')).find((node) => node.textContent?.includes('● failed')) as HTMLElement;
    pipeline.click();
    expect(fake.opened).toContain('https://ci/tests');

    const fallback = host({ rejectSurface: true });
    const fallbackRoot = renderPrCompact(document.createElement('div'), fallback.client, repo, pr, statuses, 'someone-else');
    (fallbackRoot.querySelector('.bb-title') as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fallback.opened).toEqual([pr.links.html.href]);

    const linked = host();
    const linkedRoot = renderPrCompact(document.createElement('div'), linked.client, repo, pr, statuses, 'someone-else', null, { branchView: false });
    (linkedRoot.querySelector('.bb-title') as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(linked.surfaces).toEqual([]);
    expect(linked.opened).toEqual([pr.links.html.href]);
  });

  test('shows linked Jira issues and opens them through the host', async () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const fake = host();
    const links = [
      { key: 'PROJ-123', url: 'https://jira.example.com/browse/PROJ-123' },
      { key: 'PROJ-456', url: 'https://jira.example.com/jira/browse/PROJ-456' },
    ];
    const root = renderPrCompact(parent, fake.client, repo, pr, [], 'mona', null, { jiraLinks: links });
    expect(root.textContent).toContain('Jira:');
    expect(root.textContent).toContain('PROJ-123');
    expect(root.textContent).toContain('PROJ-456');
    const buttons = Array.from(root.querySelectorAll('button.bb-link')) as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute('title')).toBe(links[0]!.url);
    buttons[1]?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.opened).toEqual([links[1]!.url]);

    const withoutLinks = renderPrCompact(document.createElement('div'), fake.client, repo, pr, [], 'mona');
    expect(withoutLinks.textContent).not.toContain('Jira:');
    expect(withoutLinks.querySelector('button.bb-link')).toBeNull();
  });

  test('renders compact blocked merges, states, drafts and the viewer timestamp', () => {
    const blocked = renderPrCompact(document.createElement('div'), host().client, repo, pr, [], 'mona', {
      canMerge: false,
      blockers: [{ title: 'Needs approval' }],
    });
    expect(blocked.textContent).toContain('⛔ Merge blocked');
    expect(blocked.textContent).toContain('· Needs approval');
    expect(blocked.textContent).not.toContain('Mona Lisa');

    const unknown = renderPrCompact(document.createElement('div'), host().client, repo, pr, null, 'mona', { canMerge: false, blockers: [] });
    expect(unknown.textContent).toContain('⛔ Merge blocked');
    expect(unknown.textContent).not.toContain('·');

    const draft = renderPrCompact(document.createElement('div'), host().client, repo, { ...pr, draft: true }, null, 'mona');
    expect(draft.textContent).toContain('draft');
    for (const state of ['MERGED', 'DECLINED', 'SUPERSEDED'] as const) {
      const rendered = renderPrCompact(document.createElement('div'), host().client, repo, { ...pr, state }, null, 'mona');
      expect(rendered.textContent).toContain(state[0] + state.slice(1).toLowerCase());
    }
  });
});
