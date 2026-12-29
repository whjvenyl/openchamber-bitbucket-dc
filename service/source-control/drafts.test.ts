import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDraftStore } from './drafts.ts';

describe('review draft store', () => {
  test('persists drafts across service restarts', () => {
    const directory = mkdtempSync(join(tmpdir(), 'bitbucket-review-drafts-'));
    try {
      const first = createDraftStore(directory);
      const comment = first.addComment('key', {
        path: 'src/a.ts',
        side: 'new',
        line: 4,
        startLine: null,
        body: 'First',
        author: 'mona',
        headSha: 'a'.repeat(40),
      });
      const second = createDraftStore(directory);
      expect(second.get('key')?.comments).toHaveLength(1);
      expect(second.updateComment('key', comment.id, 'Edited')).toBe(true);
      const third = createDraftStore(directory);
      expect(third.get('key')?.comments[0]?.body).toBe('Edited');
      third.discard('key');
      expect(createDraftStore(directory).get('key')).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
