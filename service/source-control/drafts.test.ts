import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDraftStore, reviewDraftKey } from './drafts.ts';
import type { Call } from './types.ts';

const comment = (body: string, line = 4) => ({
  path: 'src/a.ts',
  side: 'new' as const,
  line,
  startLine: null,
  body,
  author: 'mona',
  headSha: 'a'.repeat(40),
});

describe('review draft store', () => {
  test('persists drafts across service restarts and removes empty drafts', () => {
    const directory = mkdtempSync(join(tmpdir(), 'bitbucket-review-drafts-'));
    try {
      const first = createDraftStore(directory);
      const created = first.addComment('key', comment('First'));
      const secondComment = first.addComment('key', comment('Second', 10));
      expect(secondComment).not.toEqual(created);
      const second = createDraftStore(directory);
      expect(second.get('key')?.comments).toHaveLength(2);
      expect(second.updateComment('key', created.id, 'Edited')).toBe(true);
      expect(second.updateComment('key', 'missing', 'Nope')).toBe(false);
      const third = createDraftStore(directory);
      expect(third.get('key')?.comments[0]?.body).toBe('Edited');
      expect(third.deleteComment('key', 'missing')).toBe(false);
      expect(third.deleteComment('key', created.id)).toBe(true);
      expect(third.get('key')?.comments).toHaveLength(1);
      expect(third.deleteComment('key', secondComment.id)).toBe(true);
      expect(createDraftStore(directory).get('key')).toBeNull();
      third.discard('key');
      third.discard('never-existed');
      expect(statSync(join(directory, 'review-drafts.json')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('creates owner-only folders and leaves no temporary files behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'bitbucket-drafts-perm-'));
    const directory = join(root, 'nested', 'data');
    try {
      const store = createDraftStore(directory);
      store.addComment('key', comment('First'));
      expect(statSync(directory).mode & 0o777).toBe(0o700);
      expect(readdirSync(directory)).toEqual(['review-drafts.json']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('recovers from corrupt or malformed stored files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'bitbucket-drafts-corrupt-'));
    try {
      const file = join(directory, 'review-drafts.json');
      for (const content of ['{broken', 'null', '[]', JSON.stringify({ key: { comments: 'not-an-array' } })]) {
        writeFileSync(file, content);
        expect(createDraftStore(directory).get('key')).toBeNull();
      }
      writeFileSync(file, JSON.stringify({
        key: {
          id: 'draft',
          body: '',
          comments: [{ id: 'comment', path: 'a.ts', side: 'new', line: 1, startLine: null, body: 'ok', author: null }],
          headSha: 'a'.repeat(40),
          updatedAt: 1,
        },
      }));
      expect(createDraftStore(directory).get('key')?.comments).toHaveLength(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('recovers from malformed draft comments during edits', () => {
    const directory = mkdtempSync(join(tmpdir(), 'bitbucket-drafts-comments-'));
    try {
      const file = join(directory, 'review-drafts.json');
      writeFileSync(file, JSON.stringify({
        key: { id: 'draft', body: '', comments: 'not-an-array', headSha: 'a'.repeat(40), updatedAt: 1 },
      }));
      const store = createDraftStore(directory);
      expect(store.updateComment('key', 'x', 'y')).toBe(false);
      expect(store.deleteComment('key', 'x')).toBe(false);
      const fresh = store.addComment('key', comment('Fresh'));
      expect(store.get('key')?.comments.map((entry) => entry.id)).toEqual([fresh.id]);

      writeFileSync(file, JSON.stringify({
        key: {
          id: 'draft',
          body: '',
          comments: [
            null,
            { id: 5 },
            { id: 'keep', path: 'a.ts', side: 'new', line: 1, startLine: null, body: 'ok', author: null },
          ],
          headSha: 'a'.repeat(40),
          updatedAt: 1,
        },
      }));
      const mixed = createDraftStore(directory);
      expect(mixed.get('key')?.comments.map((entry) => entry.id)).toEqual(['keep']);
      expect(mixed.updateComment('key', 'keep', 'Edited')).toBe(true);
      expect(mixed.get('key')?.comments[0]?.body).toBe('Edited');
      expect(mixed.deleteComment('key', 'keep')).toBe(true);
      expect(mixed.get('key')).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('keeps drafts in memory when no data directory is configured', () => {
    const store = createDraftStore('');
    const created = store.addComment('key', comment('In memory'));
    expect(createDraftStore('').get('key')).toBeNull();
    expect(store.get('key')?.comments[0]?.id).toBe(created.id);
    store.discard('key');
    expect(store.get('key')).toBeNull();
  });

  test('builds review draft keys from caller identity and normalized repository fields', () => {
    const base = {
      session: { instance: 'https://example.com', handle: 'h', user: { id: 1, login: 'Mona' } },
      identity: { provider: 'ext-bitbucket', instance: 'https://example.com' },
    } as unknown as Call;
    expect(reviewDraftKey(base, { owner: 'proj', name: 'Repo' }, 5)).toBe(
      'review|ext-bitbucket|https://example.com|mona|PROJ|repo|5',
    );
    expect(() => reviewDraftKey({ ...base, session: { ...base.session, user: null } } as Call, { owner: 'PROJ', name: 'repo' }, 5)).toThrow('review needs a signed-in account');
  });
});
