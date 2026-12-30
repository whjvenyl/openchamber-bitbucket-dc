import { createServiceHost } from '@openchamber/sdk';
import { createConfigStore } from './connection/config.ts';
import { forward } from './connection/proxy.ts';
import { createSourceControlProvider } from './source-control/index.ts';
import { createServiceServer } from './server.ts';
import { createWorkStatusHandler } from './work-status/api.ts';
import { createMentionsHandler } from './agent/mentions.ts';
import { installInstructions } from './agent/instructions.ts';
import { createWaitHandler } from './agent/waits.ts';

// Host-side service entrypoint. Tests build the request handler through
// createServiceServer() without starting this process.

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? '');
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';

if (!Number.isInteger(port) || port <= 0 || port > 65535 || token === '') {
  process.stderr.write('The service needs OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN.\n');
  process.exit(1);
}

const host = createServiceHost({ env: process.env });
const config = createConfigStore();
const readSettings = () => host.readSettings();
const sourceControl = createSourceControlProvider({ readSettings });
const server = createServiceServer({
  token,
  handleSourceControl: sourceControl.handleSourceControl,
  workStatus: createWorkStatusHandler({
    config,
    forward,
    emit: (topic) => host.emit(topic),
  }),
  waits: createWaitHandler({ config, forward }),
  mentions: createMentionsHandler({ config, forward, readSettings }),
});

void installInstructions(host).catch(() => {});
server.listen(port, '127.0.0.1');

const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
