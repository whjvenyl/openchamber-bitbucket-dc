import { beforeEach, describe, expect, test } from 'bun:test';
import type { HostClient } from '@openchamber/sdk';

import { resetTestDocument } from '../test-dom.ts';
import { mountConnectForm } from './connect-form.ts';
import type { ServerConfig } from '../../client/work-status/server-config.ts';

const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

const fakeHost = (response: { status: number; body: string }) => {
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  const toasts: Array<{ kind: string; message: string }> = [];
  const client = {
    serviceRequest: async (request: { method: string; path: string; body?: string }) => {
      calls.push(request);
      return response;
    },
    toast: async (request: { kind: string; message: string }) => {
      toasts.push(request);
    },
  } as unknown as HostClient;
  return { client, calls, toasts };
};

const input = (root: ParentNode, type: 'text' | 'password') =>
  root.querySelector(`input[type="${type}"]`) as HTMLInputElement;

const button = (root: ParentNode, label: string) => {
  const found = Array.from(root.querySelectorAll('button')).find((node) => node.textContent?.trim() === label);
  if (!found) throw new Error(`button "${label}" not found in: ${root.textContent}`);
  return found as HTMLButtonElement;
};

describe('interim connection form', () => {
  beforeEach(resetTestDocument);

  test('saves server and token, reports success and cancels back to the surface', async () => {
    const response = { status: 200, body: JSON.stringify({ server: 'https://bitbucket.example.com', hasToken: true, account: 'Mona Lisa' }) };
    const fake = fakeHost(response);
    const connected: ServerConfig[] = [];
    let cancelled = 0;
    const parent = document.createElement('div');
    document.body.append(parent);
    mountConnectForm(parent, {
      host: fake.client,
      server: 'https://old.example.com',
      account: 'Mona Lisa',
      hasToken: true,
      onConnected: (config) => { connected.push(config); },
      onCancel: () => { cancelled += 1; },
    });

    expect(parent.textContent).toContain('Connect Bitbucket Data Center');
    expect(parent.textContent).toContain('Connected as Mona Lisa');
    const serverField = input(parent, 'text');
    const tokenField = input(parent, 'password');
    expect(serverField.value).toBe('https://old.example.com');
    expect(tokenField.placeholder).toBe('Leave blank to keep the saved token');

    serverField.value = 'https://bitbucket.example.com';
    serverField.dispatchEvent(new Event('input', { bubbles: true }));
    tokenField.value = 'tok';
    tokenField.dispatchEvent(new Event('input', { bubbles: true }));
    button(parent, 'Connect').click();
    await wait();

    expect(fake.calls).toEqual([{
      method: 'POST',
      path: '/work-status',
      body: JSON.stringify({ action: 'connect', server: 'https://bitbucket.example.com', token: 'tok' }),
    }]);
    expect(connected).toEqual([{ server: 'https://bitbucket.example.com', hasToken: true, account: 'Mona Lisa' }]);
    expect(fake.toasts).toEqual([{ kind: 'success', message: 'Connected as Mona Lisa' }]);

    button(parent, 'Cancel').click();
    expect(cancelled).toBe(1);
  });

  test('validates the server, shows connection errors and omits cancel when disconnected', async () => {
    const response = { status: 502, body: JSON.stringify({ error: { code: 'FAILED', message: 'Token refused' } }) };
    const fake = fakeHost(response);
    let connected = 0;
    let cancelled = 0;
    const parent = document.createElement('div');
    document.body.append(parent);
    mountConnectForm(parent, {
      host: fake.client,
      server: '',
      hasToken: false,
      problem: new Error('Service not ready'),
      onConnected: () => { connected += 1; },
      onCancel: () => { cancelled += 1; },
    });

    expect(parent.textContent).toContain('Service not ready');
    expect(Array.from(parent.querySelectorAll('button')).some((node) => node.textContent?.trim() === 'Cancel')).toBe(false);

    button(parent, 'Connect').click();
    await wait();
    expect(fake.calls).toEqual([]);
    expect(parent.querySelector('[data-invalid="true"]')).not.toBeNull();

    const serverField = input(parent, 'text');
    serverField.value = 'https://bitbucket.example.com';
    serverField.dispatchEvent(new Event('input', { bubbles: true }));
    button(parent, 'Connect').click();
    await wait();

    expect(fake.calls).toHaveLength(1);
    expect(connected).toBe(0);
    expect(cancelled).toBe(0);
    expect(parent.textContent).toContain('Token refused');
    expect(button(parent, 'Connect').disabled).toBe(false);
  });
});
