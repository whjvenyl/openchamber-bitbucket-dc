import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from './test-dom.ts';
import { renderPrCompact, renderPrSummary } from './summary.ts';
import type { CommitStatus, PullRequest, Repo } from '../shared/panel-types.ts';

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
  close_source_branch: false,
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

const host = () => {
  const opened: string[] = [];
  const client = { openUrl: async (url: string) => { opened.push(url); } } as unknown as HostClient;
  return { client, opened };
};

describe('panel summary rendering', () => {
  beforeEach(resetTestDocument);

  test('renders full PR summary badges, metadata and clickable links', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const fake = host();
    const root = renderPrSummary(parent, fake.client, { ...pr, draft: true }, statuses);
    expect(root.querySelector('.bb-title')?.textContent).toBe('#5 Fix bug');
    const text = root.textContent ?? '';
    expect(text).toContain('Draft');
    expect(text).toContain('Pipeline: failed');
    expect(text).toContain('Approved: 1');
    expect(text).toContain('Changes requested: 1');
    expect(text).toContain('Comments: 3');
    expect(text).toContain('Tasks: 2');
    expect(root.querySelector('[title="Approved by Linus"]')).not.toBeNull();
    expect(root.querySelector('[title="Changes requested by Ada"]')).not.toBeNull();
    (root.querySelector('.bb-title') as HTMLElement).click();
    expect(fake.opened).toEqual([pr.links.html.href]);
    const pipeline = Array.from(root.querySelectorAll('.oc-sdk-badge')).find((node) => node.textContent === 'Pipeline: failed')?.parentElement;
    pipeline?.click();
    expect(fake.opened).toContain('https://ci/tests');
  });

  test('renders non-open full summaries and omits empty badges', () => {
    const parent = document.createElement('div');
    const root = renderPrSummary(parent, host().client, {
      ...pr,
      state: 'MERGED',
      draft: false,
      participants: [],
      comment_count: 0,
      task_count: 0,
    }, null);
    expect(root.textContent).toContain('Merged');
    expect(root.querySelectorAll('.oc-sdk-badge')).toHaveLength(1);
    const declined = renderPrSummary(document.createElement('div'), host().client, { ...pr, state: 'DECLINED' }, []);
    expect(declined.textContent).toContain('Declined');
  });

  test('renders compact PR with state, checks, merge readiness, links and external button', () => {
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
    expect(fake.opened).toEqual([pr.links.html.href, pr.links.html.href]);
    const pipeline = Array.from(root.querySelectorAll('.bb-meta span')).find((node) => node.textContent?.includes('● failed')) as HTMLElement;
    pipeline.click();
    expect(fake.opened).toContain('https://ci/tests');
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
