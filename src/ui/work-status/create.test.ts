import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from '../test-dom.ts';
import { mountCreateForm } from './create.ts';
import { BitbucketError, type Api, type PullRequest, type Repo, type User } from '../../client/api.ts';

const wait = () => new Promise((resolve) => setTimeout(resolve, 0));
const repo: Repo = { instance: { kind: 'dc', origin: 'https://bitbucket.example.com' }, owner: 'PROJ', slug: 'repo' };
const mona: User = { id: 'mona', display_name: 'Mona Lisa', nickname: 'mona' };
const linus: User = { id: 'linus', display_name: 'Linus', nickname: 'linus' };
const ada: User = { id: 'ada', display_name: 'Ada', nickname: 'ada' };
const pr: PullRequest = {
  id: 7,
  title: 'Add webhooks',
  description: 'Details',
  state: 'OPEN',
  draft: true,
  author: mona,
  source: { branch: { name: 'feature/add-webhooks' } },
  destination: { branch: { name: 'main' }, repository: { full_name: 'PROJ/repo' } },
  reviewers: [linus, ada],
  participants: [],
  comment_count: 0,
  task_count: 0,
  created_on: '2026-01-01T00:00:00.000Z',
  updated_on: '2026-01-02T00:00:00.000Z',
  links: { html: { href: 'https://bitbucket.example.com/projects/PROJ/repos/repo/pull-requests/7' } },
  instance: repo.instance,
  version: 1,
};

const setup = (overrides: {
  repository?: () => Promise<{ full_name: string; mainbranch?: { name: string } }>;
  defaultReviewers?: () => Promise<User[]>;
  me?: () => Promise<User>;
  createPullRequest?: (input: Record<string, unknown>) => Promise<PullRequest>;
} = {}) => {
  const calls = {
    repository: [] as Repo[],
    defaultReviewers: [] as unknown[][],
    me: [] as Repo[],
    create: [] as Array<{ repo: Repo; input: Record<string, unknown> }>,
    toasts: [] as Array<{ kind: string; message: string }>,
  };
  const api = {
    repository: async (value: Repo) => {
      calls.repository.push(value);
      return overrides.repository ? overrides.repository() : { full_name: 'PROJ/repo', mainbranch: { name: 'main' } };
    },
    defaultReviewers: async (...args: unknown[]) => {
      calls.defaultReviewers.push(args);
      return overrides.defaultReviewers ? overrides.defaultReviewers() : [mona, linus, ada];
    },
    me: async (value: Repo) => {
      calls.me.push(value);
      return overrides.me ? overrides.me() : mona;
    },
    createPullRequest: async (value: Repo, input: Record<string, unknown>) => {
      calls.create.push({ repo: value, input });
      return overrides.createPullRequest ? overrides.createPullRequest(input) : pr;
    },
  } as unknown as Api;
  const host = {
    toast: async (request: { kind: string; message: string }) => {
      calls.toasts.push(request);
    },
  } as unknown as HostClient;
  return { api, host, calls };
};

const button = (root: ParentNode, label: string) => {
  const found = Array.from(root.querySelectorAll('button')).find((node) => node.textContent?.trim() === label);
  if (!found) throw new Error(`button "${label}" not found in: ${root.textContent}`);
  return found as HTMLButtonElement;
};

const field = (root: ParentNode, index: number) =>
  Array.from(root.querySelectorAll('input.oc-sdk-input, textarea.oc-sdk-input'))[index] as HTMLInputElement | HTMLTextAreaElement;

const setValue = (node: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  node.value = value;
  node.dispatchEvent(new Event('input', { bubbles: true }));
};

const checkbox = (root: ParentNode, label: string) => {
  const found = Array.from(root.querySelectorAll('button.oc-sdk-check')).find((node) => node.textContent?.includes(label));
  if (!found) throw new Error(`checkbox "${label}" not found in: ${root.textContent}`);
  return found as HTMLButtonElement;
};

describe('new pull request form', () => {
  beforeEach(resetTestDocument);

  test('loads the default branch and reviewers, excludes the author, creates and cancels', async () => {
    const fake = setup();
    const created: PullRequest[] = [];
    let cancelled = 0;
    const parent = document.createElement('div');
    document.body.append(parent);
    mountCreateForm(parent, {
      host: fake.host,
      api: fake.api,
      repo,
      source: 'feature/add-webhooks',
      onCreated: (value) => { created.push(value); },
      onCancel: () => { cancelled += 1; },
    });
    await wait();

    expect(parent.textContent).toContain('From branch feature/add-webhooks');
    expect(field(parent, 0).value).toBe('main');
    expect(field(parent, 1).value).toBe('Add webhooks');
    expect(parent.textContent).toContain('Default reviewers: Linus, Ada');
    expect(parent.textContent).not.toContain('Default reviewers: Linus, Ada, Mona');
    expect(fake.calls.repository).toEqual([repo]);
    expect(fake.calls.defaultReviewers).toEqual([[repo, 'feature/add-webhooks', 'main']]);
    expect(fake.calls.me).toEqual([repo]);

    checkbox(parent, 'Draft').click();
    expect(checkbox(parent, 'Draft').getAttribute('aria-checked')).toBe('true');
    setValue(field(parent, 2), 'Details');
    button(parent, 'Create PR').click();
    await wait();

    expect(fake.calls.create).toEqual([{
      repo,
      input: {
        title: 'Add webhooks',
        description: 'Details',
        source: 'feature/add-webhooks',
        destination: 'main',
        reviewers: ['linus', 'ada'],
        draft: true,
      },
    }]);
    expect(fake.calls.toasts).toEqual([{ kind: 'success', message: 'Created PR #7' }]);
    expect(created).toEqual([pr]);

    button(parent, 'Cancel').click();
    expect(cancelled).toBe(1);
  });

  test('keeps working when defaults fail, validates fields and recovers after a create error', async () => {
    let failCreate = true;
    const fake = setup({
      repository: async () => { throw new Error('metadata unavailable'); },
      defaultReviewers: async () => { throw new Error('reviewers unavailable'); },
      createPullRequest: async () => {
        if (failCreate) throw new BitbucketError('Token refused', 403, 'DC403');
        return pr;
      },
    });
    const created: PullRequest[] = [];
    const parent = document.createElement('div');
    document.body.append(parent);
    mountCreateForm(parent, {
      host: fake.host,
      api: fake.api,
      repo,
      source: 'feature/add-webhooks',
      onCreated: (value) => { created.push(value); },
      onCancel: () => {},
    });
    await wait();

    expect(field(parent, 0).placeholder).toBe('main');
    expect(parent.textContent).not.toContain('Default reviewers:');
    expect(fake.calls.create).toEqual([]);
    button(parent, 'Create PR').click();
    await wait();
    expect(parent.textContent).toContain('Fill in the branches and the title');
    expect(fake.calls.create).toEqual([]);

    setValue(field(parent, 0), 'develop');
    button(parent, 'Create PR').click();
    await wait();
    expect(fake.calls.create).toHaveLength(1);
    expect(fake.calls.create[0]?.input).toMatchObject({ destination: 'develop', reviewers: [], draft: false });
    expect(parent.textContent).toContain('PR not created');
    expect(parent.textContent).toContain('Token refused');
    expect(button(parent, 'Create PR').disabled).toBe(false);
    expect(created).toEqual([]);

    failCreate = false;
    button(parent, 'Create PR').click();
    await wait();
    expect(created).toEqual([pr]);
    expect(fake.calls.toasts.at(-1)).toEqual({ kind: 'success', message: 'Created PR #7' });
  });
});
