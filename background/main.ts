import { connectHost, type AttachIssueRequest, type GuestActionItem, type HostReadyContext, type ResolveRequest } from '@openchamber/sdk';
import { describeError, openPullRequest, pullRequestChip } from '../src/client/api.ts';
import { pullForDirectory, type BranchPull } from '../src/client/quick-pr.ts';
import { jiraLinksForPullRequest, jiraOptionsFromSettings } from '../src/shared/jira-links.ts';
import { setLocale, t } from '../src/i18n/index.ts';

// Hidden frame for background session actions and the /pr command. It has no
// UI; each invocation gets one action or resolve request and is removed when
// the handler settles.

const host = connectHost();
let ready: HostReadyContext | null = null;
let settings: Record<string, string> = {};
let settleReady: (context: HostReadyContext) => void = () => {};
const readyPromise = new Promise<HostReadyContext>((resolve) => {
  settleReady = resolve;
});

host.onReady((context) => {
  settings = context.settings ?? {};
  if (ready) return;
  ready = context;
  setLocale(context.locale);
  settleReady(context);
});
host.onSettings((next) => {
  settings = next ?? {};
});

const lookup = async (directory: string | null, branch = '') => {
  try {
    return await pullForDirectory(host, directory, branch);
  } catch (error) {
    throw new Error(describeError(error));
  }
};

const commandChip = async (entry: BranchPull, jiraSettings: Record<string, string>): Promise<AttachIssueRequest> => {
  const diff = await entry.api.diff(entry.repo, entry.pr).catch(() => '');
  return pullRequestChip(
    entry.repo,
    entry.pr,
    diff,
    jiraLinksForPullRequest(entry.pr, jiraOptionsFromSettings(jiraSettings)),
  );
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

host.onResolve(async (request: ResolveRequest): Promise<AttachIssueRequest | null> => {
  if (request.command !== 'pr') throw new Error(`Unknown Bitbucket command "${request.command}".`);
  try {
    const context = await readyPromise;
    const entry = await lookup(context.directory, request.args);
    return await commandChip(entry, settings);
  } catch (error) {
    throw new Error(describeError(error));
  }
});
