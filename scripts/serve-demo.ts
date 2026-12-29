// Serves the repository root so docs/demo/index.html can iframe the real
// built bundles at /panel/index.html and /status/index.html. Dev tool only.
import { join, normalize, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';

const root = resolve(import.meta.dir, '..');
const port = Number(process.env.DEMO_PORT || 4181);

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch: async (request) => {
    const url = new URL(request.url);
    const file = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + '/') && file !== root) {
      return new Response('forbidden', { status: 403 });
    }
    try {
      const body = await readFile(file);
      const ext = file.slice(file.lastIndexOf('.'));
      return new Response(body, {
        headers: {
          'content-type': types[ext] || 'application/octet-stream',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  },
});

console.log(`Demo host:  http://127.0.0.1:${port}/docs/demo/index.html`);
console.log(`Status too: http://127.0.0.1:${port}/docs/demo/index.html?surface=status`);
console.log(`Shortcuts:  http://127.0.0.1:${port}/docs/demo/index.html?surface=chat`);
console.log(`Provider:   http://127.0.0.1:${port}/docs/demo/provider.html`);
