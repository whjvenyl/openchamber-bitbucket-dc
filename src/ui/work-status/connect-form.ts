import type { HostClient } from '@openchamber/sdk';
import { mountBanner, mountButton, mountTextField } from '@openchamber/sdk/ui';
import { describeError, say } from '../../client/api.ts';
import { connectServer, type ServerConfig } from '../../client/work-status/server-config.ts';
import { box, clear, el } from '../primitives/dom.ts';
import { t } from '../../i18n/index.ts';

// Interim connection form for Work Status. It uses the service's /work-status
// config/connect actions until OpenChamber exposes the native source-control
// account to guest surfaces.

export type ConnectFormOptions = {
  host: HostClient;
  server: string;
  account?: string;
  hasToken: boolean;
  problem?: unknown;
  onConnected: (config: ServerConfig) => void | Promise<void>;
  onCancel?: () => void;
};

export const mountConnectForm = (parent: HTMLElement, options: ConnectFormOptions) => {
  const { host, onConnected, onCancel } = options;
  parent.append(el('div', 'bb-h', t('connectTitle')));
  parent.append(el('div', 'bb-small bb-muted', t('connectBody')));
  const feedback = box(parent);
  if (options.problem) {
    mountBanner(feedback, { tone: 'error', title: t('notConnectedTitle'), body: describeError(options.problem) });
  } else if (options.hasToken) {
    mountBanner(feedback, { tone: 'success', title: t('connectedAs', { account: options.account || options.server }) });
  }

  let nextServer = options.server;
  let nextToken = '';
  const serverField = mountTextField(box(parent), {
    label: t('serverUrl'),
    value: options.server,
    mono: true,
    placeholder: 'https://bitbucket.example.com',
    onChange: (value) => {
      nextServer = value;
      serverField.update({ value, error: undefined });
    },
  });
  const tokenField = mountTextField(box(parent), {
    label: t('httpToken'),
    value: '',
    password: true,
    placeholder: options.hasToken ? t('tokenKeep') : '',
    onChange: (value) => {
      nextToken = value;
      tokenField.update({ value, error: undefined });
    },
  });

  const row = box(parent, 'bb-row');
  const connect = mountButton(row, {
    label: t('connect'),
    size: 'sm',
    onClick: async () => {
      if (!nextServer.trim()) {
        serverField.update({ error: t('serverUrl') });
        return;
      }
      connect.update({ loading: true, disabled: true });
      try {
        const config = await connectServer(host, { server: nextServer, token: nextToken });
        await say(host, 'success', t('connectedAs', { account: config.account || config.server }));
        await onConnected(config);
      } catch (error) {
        connect.update({ loading: false, disabled: false });
        clear(feedback);
        mountBanner(feedback, { tone: 'error', title: t('notConnectedTitle'), body: describeError(error) });
      }
    },
  });
  if (options.hasToken && onCancel) {
    mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: onCancel });
  }
  return { serverField, tokenField, connect };
};
