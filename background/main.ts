import { connectHost, type GuestActionItem, type HostReadyContext } from '@openchamber/sdk';
import { describeError, openPullRequest } from '../src/client/api.ts';
import { pullForDirectory } from '../src/client/quick-pr.ts';
import { setLocale, t } from '../src/i18n/index.ts';

// Hidden frame for background session actions. It has no UI; each invocation
// gets one action request and is removed when the handler settles.

const host = connectHost();
let ready: HostReadyContext | null = null;
let settleReady: (context: HostReadyContext) => void = () => {};
const readyPromise = new Promise<HostReadyContext>((resolve) => {
  settleReady = resolve;
});

host.onReady((context) => {
  if (ready) return;
  ready = context;
  setLocale(context.locale);
  settleReady(context);
});

const lookup = async (directory: string | null, branch = '') => {
  try {
    return await pullForDirectory(host, directory, branch);
  } catch (error) {
    throw new Error(describeError(error));
  }
};

const runAction = async (item: GuestActionItem) => {
  const context = await readyPromise;
  const entry = await lookup(item.directory ?? context.directory);
  if (item.action === 'open-pr') {
    await openPullRequest(host, entry.pr, { branchView: entry.localPath === '' });
    return;
  }
  if (item.action === 'copy-pr-link') {
    await host.writeClipboard(entry.pr.links.html.href);
    await host.toast({ kind: 'success', message: t('linkCopied') });
    return;
  }
  throw new Error(`Unknown Bitbucket action "${item.action}".`);
};

host.onAction(async (item) => {
  try {
    await runAction(item);
  } catch (error) {
    throw new Error(describeError(error));
  }
});
