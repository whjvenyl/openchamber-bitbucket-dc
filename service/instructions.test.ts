import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { SERVICE_INSTRUCTIONS_MAX } from '@openchamber/sdk';

import { BITBUCKET_INSTRUCTIONS, installInstructions } from './instructions.ts';

describe('Bitbucket agent instructions', () => {
  test('installs concise guidance for waits and Data Center limits', async () => {
    const calls: Array<{ directory: string | null; text: string }> = [];
    await installInstructions({
      setInstructions: async (directory, text) => {
        calls.push({ directory, text });
        return { saved: true };
      },
    });
    expect(calls).toEqual([{ directory: null, text: BITBUCKET_INSTRUCTIONS }]);
    expect(BITBUCKET_INSTRUCTIONS.length).toBeLessThanOrEqual(SERVICE_INSTRUCTIONS_MAX);
    for (const wait of ['bitbucket/ci', 'bitbucket/review', 'bitbucket/merge', 'bitbucket/comment']) {
      expect(BITBUCKET_INSTRUCTIONS).toContain(wait);
    }
    expect(BITBUCKET_INSTRUCTIONS).toContain('Work Status');
    expect(BITBUCKET_INSTRUCTIONS).toContain('no pull request labels');
    expect(BITBUCKET_INSTRUCTIONS).toContain('HTTP access token may be refused for merge');
    expect(BITBUCKET_INSTRUCTIONS).toContain('comment mentions are plain text');
  });

  test('manifest declares agent instructions and keeps the service running', async () => {
    const manifest = JSON.parse(await readFile(resolve(import.meta.dir, '..', 'package.json'), 'utf8'));
    expect(manifest.openchamber.contributes.instructions).toBe(true);
    expect(manifest.openchamber.contributes.service.keepRunning).toBe(true);
    expect(manifest.openchamber.contributes.waits.map((wait: { id: string }) => wait.id)).toContain('comment');
  });
});
