import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
    expect(BITBUCKET_INSTRUCTIONS).toContain('linked Jira keys and URLs');
    expect(BITBUCKET_INSTRUCTIONS).toContain('source repository');
  });

  test('manifest declares agent instructions, Jira link settings and keeps the service running', async () => {
    const manifest = JSON.parse(await readFile(resolve(import.meta.dir, '..', '..', 'package.json'), 'utf8'));
    expect(manifest.openchamber.contributes.instructions).toBe(true);
    expect(manifest.openchamber.contributes.service.keepRunning).toBe(true);
    expect(manifest.openchamber.contributes.waits.map((wait: { id: string }) => wait.id)).toContain('comment');
    expect(manifest.openchamber.contributes.waits.every((wait: { stop?: boolean }) => wait.stop === true)).toBe(true);
    const ci = manifest.openchamber.contributes.waits.find((wait: { id: string }) => wait.id === 'ci');
    expect(ci.description).toContain('30 minutes');
    const fields = manifest.openchamber.contributes.settings.flatMap((section: { fields: Array<{ id: string; secret?: boolean }> }) => section.fields);
    expect(fields.map((field: { id: string }) => field.id)).toEqual(['jira-url', 'jira-projects']);
    expect(fields.every((field: { secret?: boolean }) => field.secret !== true)).toBe(true);
    expect(manifest.openchamber.contributes.sourceControl.referencePrefix).toEqual({ changeRequest: '#', issue: '-' });
  });

  test('service entrypoint installs instructions and serves health', async () => {
    const callbacks: Array<{ auth?: string; body: any }> = [];
    const callback = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        callbacks.push({
          auth: request.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ result: { saved: true } }));
      });
    });
    await new Promise<void>((resolveListen) => callback.listen(0, '127.0.0.1', resolveListen));
    const callbackAddress = callback.address();
    if (!callbackAddress || typeof callbackAddress === 'string') throw new Error('callback server did not bind');
    const probe = createServer();
    await new Promise<void>((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen));
    const probeAddress = probe.address();
    if (!probeAddress || typeof probeAddress === 'string') throw new Error('port probe did not bind');
    const servicePort = probeAddress.port;
    await new Promise<void>((resolveClose, rejectClose) => probe.close((error) => error ? rejectClose(error) : resolveClose()));
    const dataDir = mkdtempSync(join(tmpdir(), 'bitbucket-service-'));
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '..', 'main.ts')], {
      cwd: resolve(import.meta.dir, '..', '..'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        OPENCHAMBER_SERVICE_PORT: String(servicePort),
        OPENCHAMBER_SERVICE_TOKEN: 'svc-tok',
        OPENCHAMBER_HOST_CALLBACK_URL: `http://127.0.0.1:${callbackAddress.port}`,
        OPENCHAMBER_SERVICE_DATA_DIR: dataDir,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    try {
      const deadline = Date.now() + 4000;
      while (callbacks.length === 0 && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 10));
      expect(callbacks).toEqual([{
        auth: 'Bearer svc-tok',
        body: { method: 'instructions.set', input: { directory: null, text: BITBUCKET_INSTRUCTIONS } },
      }]);
      let health: Response | null = null;
      while (Date.now() < deadline) {
        health = await fetch(`http://127.0.0.1:${servicePort}/health`, { headers: { authorization: 'Bearer svc-tok' } }).catch(() => null);
        if (health) break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 10));
      }
      expect(health?.status).toBe(200);
      expect(await health?.json()).toEqual({ ok: true });
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill();
      await child.exited;
      await new Promise<void>((resolveClose) => callback.close(() => resolveClose()));
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('service entrypoint rejects a missing port or token', async () => {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '..', 'main.ts')], {
      cwd: resolve(import.meta.dir, '..', '..'),
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(await child.exited).toBe(1);
    expect(await new Response(child.stderr).text()).toContain('OPENCHAMBER_SERVICE_PORT');
  });
});
