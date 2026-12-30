import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Window } from 'happy-dom';

const root = resolve(import.meta.dir, '..');
const wait = (ms = 5) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Message = Record<string, any>;
type Captured = { direction: 'frame' | 'host'; message: Message };

type DemoSession = {
  parent: Window;
  child: Window;
  messages: Captured[];
  waitFor: (check: () => boolean, label: string) => Promise<void>;
  requestFromFrame: (message: Message) => Promise<Message>;
  sendSettings: (settings: Record<string, string>) => void;
};

type MessageListener = (event: { data?: unknown }) => void;
type MessageTarget = {
  addEventListener: (type: string, listener: MessageListener) => void;
  removeEventListener: (type: string, listener: MessageListener) => void;
};

const fire = (target: Window, message: Message, source: unknown) => {
  const ctor = (target as unknown as {
    MessageEvent: new (type: string, init: { data: unknown; source?: unknown }) => unknown;
  }).MessageEvent;
  (target as unknown as { dispatchEvent: (event: unknown) => boolean })
    .dispatchEvent(new ctor('message', { data: message, source }));
};

const runDemo = async (
  surface: 'status' | 'chat',
  callback: (session: DemoSession) => Promise<void>,
  query: Record<string, string> = {},
) => {
  const [html, page, bundle] = await Promise.all([
    readFile(resolve(root, 'docs/demo/index.html'), 'utf8'),
    readFile(resolve(root, surface === 'chat' ? 'background/index.html' : 'status/index.html'), 'utf8'),
    readFile(resolve(root, surface === 'chat' ? 'background/main.js' : 'status/main.js'), 'utf8'),
  ]);

  const scriptStart = html.indexOf('<script>');
  const scriptEnd = html.lastIndexOf('</script>');
  if (scriptStart < 0 || scriptEnd <= scriptStart) throw new Error('Demo page has no inline script.');
  const script = html.slice(scriptStart + '<script>'.length, scriptEnd);
  let body = html.slice(html.indexOf('<body>') + '<body>'.length, scriptStart);
  body = body
    .replace(/<iframe\b[^>]*\bid="statusFrame"[^>]*><\/iframe>/, '<div id="statusFrame"></div>')
    .replace(/<iframe\b[^>]*\bid="backgroundFrame"[^>]*><\/iframe>/, '<div id="backgroundFrame"></div>');
  const pageBody = (/<body[^>]*>([\s\S]*?)<\/body>/i.exec(page)?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/gi, '');

  const search = new URLSearchParams(surface === 'chat' ? { surface: 'chat' } : { nav: '0' });
  for (const [key, value] of Object.entries(query)) search.set(key, value);
  const parent = new Window({
    url: `http://localhost/docs/demo/index.html?${search}`,
    settings: { disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: false },
  });
  const child = new Window({
    url: `http://localhost/${surface === 'chat' ? 'background' : 'status'}/index.html`,
    settings: { disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: false },
  });
  parent.document.body.innerHTML = body;
  child.document.body.innerHTML = pageBody;

  const messages: Captured[] = [];
  let closed = false;
  let childPort!: { postMessage: (message: Message, targetOrigin?: string) => void };
  const hostPort = {
    postMessage: (message: Message) => {
      messages.push({ direction: 'frame', message });
      setTimeout(() => {
        if (!closed) fire(parent, message, childPort);
      }, 0);
    },
  };
  childPort = {
    postMessage: (message: Message) => {
      messages.push({ direction: 'host', message });
      setTimeout(() => {
        if (!closed) fire(child, message, hostPort);
      }, 0);
    },
  };
  Object.defineProperty(child, 'parent', { value: hostPort, configurable: true });
  const frame = parent.document.getElementById(surface === 'chat' ? 'backgroundFrame' : 'statusFrame');
  if (!frame) throw new Error('Demo frame element is missing.');
  Object.defineProperty(frame, 'contentWindow', { value: childPort, configurable: true });

  const waitFor = async (check: () => boolean, label: string) => {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (check()) return;
      await wait();
    }
    throw new Error(`Timed out waiting for ${label}.`);
  };

  const frameEvents = child as unknown as MessageTarget;
  const requestFromFrame = (message: Message) => new Promise<Message>((resolveResult, reject) => {
    const timer = setTimeout(() => {
      frameEvents.removeEventListener('message', onMessage);
      reject(new Error(`No host result for ${message.id}.`));
    }, 1000);
    const onMessage = (event: { data?: unknown }) => {
      const data = event.data as Message | undefined;
      if (data?.type === 'result' && data.id === message.id) {
        clearTimeout(timer);
        frameEvents.removeEventListener('message', onMessage);
        resolveResult(data);
      }
    };
    frameEvents.addEventListener('message', onMessage);
    hostPort.postMessage(message);
  });

  const sendSettings = (settings: Record<string, string>) => {
    fire(child, { channel: 'openchamber.sdk', v: 1, type: 'settings', payload: { settings } }, hostPort);
  };

  try {
    parent.eval(script);
    child.eval(bundle);
    await callback({ parent, child, messages, waitFor, requestFromFrame, sendSettings });
  } finally {
    closed = true;
    await Promise.all([parent.happyDOM.close(), child.happyDOM.close()]);
  }
};

describe('demo host regression', () => {
  test('Work Status renders the fixture PR through /work-status and opens the branch PR view', async () => {
    await runDemo('status', async ({ parent, child, messages, waitFor }) => {
      const rootNode = child.document.getElementById('root')!;
      await waitFor(
        () => rootNode.textContent?.includes('Bitbucket PR card on the Work Status section') ?? false,
        'Work Status PR card',
      );

      expect(rootNode.textContent).toContain('#98 Bitbucket PR card on the Work Status section');
      expect(rootNode.textContent).toContain('Ready to merge');
      expect(rootNode.textContent).toContain('Comments: 3');
      expect(rootNode.textContent).toContain('Tasks: 1');
      expect(rootNode.textContent).toContain('portal-web → main');
      expect(rootNode.textContent).toContain('Approve');
      expect(rootNode.textContent).toContain('Request changes');
      expect(rootNode.textContent).not.toContain('Jira:');

      const servicePaths = messages
        .filter((entry) => entry.direction === 'frame' && entry.message.type === 'service-request')
        .map((entry) => entry.message.payload?.path);
      expect(servicePaths).toContain('/work-status');
      expect(servicePaths).not.toContain('/panel');

      (rootNode.querySelector('.bb-title') as unknown as HTMLElement).click();
      await waitFor(
        () => parent.document.getElementById('chatStatus')?.textContent === 'Opened pr view',
        'Work Status open-surface',
      );
      const openSurface = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'open-surface');
      expect(openSurface?.message.payload).toEqual({ surfaceId: 'pr' });
    });
  });

  test('Work Status links Jira issues from PR context through host settings', async () => {
    await runDemo('status', async ({ parent, child, messages, waitFor }) => {
      const rootNode = child.document.getElementById('root')!;
      await waitFor(
        () => rootNode.textContent?.includes('Bitbucket PR card on the Work Status section') ?? false,
        'Work Status PR card',
      );
      expect(rootNode.textContent).toContain('Jira:');
      expect(rootNode.textContent).toContain('DEMO-123');
      const jira = Array.from(rootNode.querySelectorAll('button.bb-link'))
        .find((node) => node.textContent?.includes('DEMO-123')) as unknown as HTMLElement | undefined;
      if (!jira) throw new Error(`Jira link not found in: ${rootNode.textContent}`);
      expect(jira.getAttribute('title')).toBe('https://jira.example.com/browse/DEMO-123');
      jira.click();
      await waitFor(
        () => parent.document.getElementById('chatStatus')?.textContent === 'Opened https://jira.example.com/browse/DEMO-123',
        'Jira open-url',
      );
      const openUrl = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'open-url');
      expect(openUrl?.message.payload).toEqual({ url: 'https://jira.example.com/browse/DEMO-123' });
    }, { 'jira-url': 'https://jira.example.com', 'jira-projects': 'DEMO' });
  });

  test('Work Status refreshes Jira links when settings change live', async () => {
    await runDemo('status', async ({ child, waitFor, sendSettings }) => {
      const rootNode = child.document.getElementById('root')!;
      await waitFor(
        () => rootNode.textContent?.includes('Bitbucket PR card on the Work Status section') ?? false,
        'Work Status PR card',
      );
      expect(rootNode.textContent).not.toContain('Jira:');
      sendSettings({ 'jira-url': 'https://jira.example.com', 'jira-projects': 'DEMO' });
      await waitFor(
        () => rootNode.textContent?.includes('DEMO-123') ?? false,
        'Jira link after live settings change',
      );
      expect(rootNode.textContent).toContain('Jira:');
    });
  });

  test('chat shortcuts resolve /pr, open and copy the PR, and serve mention fixtures', async () => {
    await runDemo('chat', async ({ parent, messages, waitFor, requestFromFrame }) => {
      const status = () => parent.document.getElementById('chatStatus')?.textContent ?? '';
      await waitFor(() => status() === 'Command returned a pull-request chip.', 'automatic /pr chip');

      const chip = parent.document.getElementById('chatChip') as unknown as HTMLElement;
      expect(chip.hidden).toBe(false);
      expect(chip.querySelector('b')?.textContent).toBe('Bitbucket PR card on the Work Status section (#98)');
      expect(chip.querySelector('span')?.textContent).toContain('DEMO/portal-web#98 · pull request · feature/status-section → main');

      const resolveResult = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'resolve-result');
      expect(resolveResult?.message.payload.item).toMatchObject({
        providerId: 'bitbucket',
        id: 'DEMO/portal-web#98',
        title: 'Bitbucket PR card on the Work Status section (#98)',
        url: 'https://bitbucket.demo.local/projects/DEMO/repos/portal-web/pull-requests/98',
        kind: 'pull',
        author: 'Priya Shah',
        branches: { head: 'feature/status-section', base: 'main' },
      });
      expect(resolveResult?.message.payload.item.text).toContain('Bitbucket pull request DEMO/portal-web#98');
      expect(resolveResult?.message.payload.item.text).toContain('diff --git a/src/status.ts b/src/status.ts');

      const servicePaths = messages
        .filter((entry) => entry.direction === 'frame' && entry.message.type === 'service-request')
        .map((entry) => entry.message.payload?.path);
      expect(servicePaths).toContain('/work-status');
      expect(servicePaths).not.toContain('/panel');

      (parent.document.querySelector('[data-chat-action="open-pr"]') as unknown as HTMLButtonElement).click();
      await waitFor(() => status() === 'Opened pr view', 'open-pr action');
      const openSurface = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'open-surface');
      expect(openSurface?.message.payload).toEqual({ surfaceId: 'pr' });

      (parent.document.querySelector('[data-chat-action="copy-pr-link"]') as unknown as HTMLButtonElement).click();
      await waitFor(() => status() === 'Link copied', 'copy-pr-link action');
      const clipboard = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'clipboard-write');
      expect(clipboard?.message.payload).toEqual({
        text: 'https://bitbucket.demo.local/projects/DEMO/repos/portal-web/pull-requests/98',
      });
      expect(messages
        .filter((entry) => entry.direction === 'frame' && entry.message.type === 'action-result')
        .map((entry) => entry.message.payload)).toEqual([{ ok: true }, { ok: true }]);

      const rows = Array.from(parent.document.querySelectorAll('.mention-row')) as unknown as HTMLElement[];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.querySelector('b')?.textContent).toBe('Bitbucket PR card on the Work Status section');
      expect(rows[0]?.querySelector('small')?.textContent).toBe('#98 · feature/status-section → main · Priya Shah');
      rows[0]?.click();
      expect(status()).toBe('Selected @DEMO/portal-web#98 — Bitbucket pull request DEMO/portal-web#98: Bitbucket PR card on the Work Status section');

      const search = await requestFromFrame({
        channel: 'openchamber.sdk',
        v: 1,
        type: 'service-request',
        id: 'regression-mentions-search',
        payload: { path: '/mentions/search', body: JSON.stringify({ query: 'status section' }) },
      });
      expect(search.ok).toBe(true);
      expect(JSON.parse(search.payload.body)).toEqual({
        items: [{
          id: 'DEMO/portal-web#98',
          title: 'Bitbucket PR card on the Work Status section',
          subtitle: '#98 · feature/status-section → main · Priya Shah',
          url: 'https://bitbucket.demo.local/projects/DEMO/repos/portal-web/pull-requests/98',
        }],
      });

      const resolved = await requestFromFrame({
        channel: 'openchamber.sdk',
        v: 1,
        type: 'service-request',
        id: 'regression-mentions-resolve',
        payload: { path: '/mentions/resolve', body: JSON.stringify({ id: 'DEMO/portal-web#98' }) },
      });
      expect(resolved.ok).toBe(true);
      const mention = JSON.parse(resolved.payload.body);
      expect(mention.text).toContain('Bitbucket pull request DEMO/portal-web#98: Bitbucket PR card on the Work Status section');
      expect(mention.text).toContain('URL: https://bitbucket.demo.local/projects/DEMO/repos/portal-web/pull-requests/98');
      expect(mention.text).toContain('Branches: feature/status-section → main');
      expect(mention.text).toContain('Author: Priya Shah. State: OPEN.');
    });
  });

  test('chat /pr includes linked Jira issues in the agent chip', async () => {
    await runDemo('chat', async ({ parent, messages, waitFor }) => {
      const status = () => parent.document.getElementById('chatStatus')?.textContent ?? '';
      await waitFor(() => status() === 'Command returned a pull-request chip.', 'automatic /pr chip');
      const resolveResult = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'resolve-result');
      expect(resolveResult?.message.payload.item.text).toContain('Jira: DEMO-123 — https://jira.example.com/browse/DEMO-123');
      expect(resolveResult?.message.payload.item.text).toContain('Branches: feature/status-section → main');
    }, { 'jira-url': 'https://jira.example.com', 'jira-projects': 'DEMO' });
  });

  test('Work Status offers the Create PR form when the branch has no PR', async () => {
    await runDemo('status', async ({ child, waitFor }) => {
      const rootNode = child.document.getElementById('root')!;
      await waitFor(
        () => rootNode.textContent?.includes('no PR.') && rootNode.textContent?.includes('Create PR') || false,
        'no PR note',
      );
      const findButton = (label: string) => {
        const found = Array.from(rootNode.querySelectorAll('button')).find((node) => node.textContent?.trim() === label);
        if (!found) throw new Error(`button "${label}" not found in: ${rootNode.textContent}`);
        return found as unknown as HTMLElement;
      };

      findButton('Create PR').click();
      await waitFor(
        () => rootNode.textContent?.includes('From branch feature/no-pr') ?? false,
        'Create PR form',
      );
      await waitFor(
        () => (rootNode.querySelector('input.oc-sdk-input') as HTMLInputElement | null)?.value === 'main',
        'default destination branch',
      );
      const inputs = Array.from(rootNode.querySelectorAll('input.oc-sdk-input')) as unknown as HTMLInputElement[];
      expect(inputs[0]?.value).toBe('main');
      expect(inputs[1]?.value).toBe('No pr');

      findButton('Cancel').click();
      await waitFor(
        () => (rootNode.textContent?.includes('no PR.') ?? false) && !(rootNode.textContent?.includes('From branch') ?? false),
        'return to no PR note',
      );
    }, { branch: 'feature/no-pr' });
  });

  test('chat shortcuts surface no-PR errors instead of opening a PR', async () => {
    await runDemo('chat', async ({ parent, messages, waitFor }) => {
      const status = () => parent.document.getElementById('chatStatus')?.textContent ?? '';
      await waitFor(() => status() === 'feature/no-pr: no PR.', 'no PR resolve error');
      expect((parent.document.getElementById('chatChip') as unknown as HTMLElement).hidden).toBe(true);

      (parent.document.querySelector('[data-chat-action="open-pr"]') as unknown as HTMLButtonElement).click();
      await waitFor(
        () => messages.some((entry) => entry.direction === 'frame' && entry.message.type === 'action-result'),
        'open-pr error result',
      );
      const result = messages.find((entry) => entry.direction === 'frame' && entry.message.type === 'action-result');
      expect(result?.message.payload).toMatchObject({ ok: false, error: 'feature/no-pr: no PR.' });
      expect(status()).toBe('feature/no-pr: no PR.');
    }, { branch: 'feature/no-pr' });
  });

  test('Work Status switches repositories and shows whole-project mode', async () => {
    await runDemo('status', async ({ child, waitFor }) => {
      const rootNode = child.document.getElementById('root')!;
      await waitFor(
        () => rootNode.textContent?.includes('Bitbucket PR card on the Work Status section') ?? false,
        'root repository PR card',
      );
      const findButton = (label: string) => {
        const found = Array.from(rootNode.querySelectorAll('button')).find((node) => node.textContent?.includes(label));
        if (!found) throw new Error(`button containing "${label}" not found in: ${rootNode.textContent}`);
        return found as unknown as HTMLElement;
      };

      findButton('Repository').click();
      await waitFor(
        () => rootNode.textContent?.includes('Whole project (2)') ?? false,
        'repository picker',
      );
      expect(rootNode.textContent).toContain('portal-web · feature/status-section');
      expect(rootNode.textContent).toContain('api · fix/merge-conflict-cache');

      findButton('api · fix/merge-conflict-cache').click();
      await waitFor(
        () => rootNode.textContent?.includes('#209 Cache merge checks per destination branch') ?? false,
        'submodule PR card',
      );
      expect(rootNode.textContent).toContain('portal-api → main');

      findButton('Repository').click();
      await waitFor(
        () => rootNode.textContent?.includes('Whole project (2)') ?? false,
        'repository picker reopened',
      );
      findButton('Whole project (2)').click();
      await waitFor(
        () => (rootNode.textContent?.includes('#98 Bitbucket PR card on the Work Status section') ?? false)
          && (rootNode.textContent?.includes('#209 Cache merge checks per destination branch') ?? false),
        'whole-project rows',
      );
      expect(rootNode.textContent).toContain('portal-web');
      expect(rootNode.textContent).toContain('api');
    });
  });
});
