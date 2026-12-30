import type { HostClient } from '@openchamber/sdk';
import { mountBanner, mountButton, type ButtonHandle } from '@openchamber/sdk/ui';
import {
  describeError,
  myReview,
  pullRequestChip,
  say,
  strategyLabel,
  type Api,
  type PullRequest,
  type Repo,
} from '../../client/api.ts';
import type { JiraLink } from '../../shared/jira-links.ts';
import { box, clear, el } from '../primitives/dom.ts';
import { isolate, t } from '../../i18n/index.ts';

// The actions of one PR in Work Status. No popups: a Work Status frame is a
// few lines high and would clip them, so choices open in place under the row.
// Merge and Decline cannot be undone, so each needs a second, explicit click.
// Only the one or two actions that fit the user's role stay on the row; the
// rest sit behind "More".

export type PrActionsContext = {
  host: HostClient;
  api: Api;
  repo: Repo;
  pr: PullRequest;
  meId: string;
  /** Called after a change on Bitbucket, to read the PR again. */
  onChanged: () => void;
  /** Extra entries for the "More" row, such as "Refresh" where the host has no header buttons. */
  extra?: { label: string; run: () => void }[];
  /** Jira links found for this PR; included in the agent chip. */
  jiraLinks?: readonly JiraLink[];
};

type Action = { key?: 'merge'; label: string; variant: 'default' | 'outline' | 'ghost' | 'destructive'; run: () => void; primary?: boolean; setup?: (button: ButtonHandle) => void };

export const handOff = async (host: HostClient, api: Api, repo: Repo, pr: PullRequest, jiraLinks: readonly JiraLink[] = []) => {
  try {
    const diff = await api.diff(repo, pr);
    await host.attach(pullRequestChip(repo, pr, diff, jiraLinks));
    await say(host, 'success', t('handedOff', { id: pr.id }));
  } catch (error) {
    await say(host, 'error', t('handOffFailed', { error: describeError(error) }));
  }
};

export const mountPrActions = (parent: HTMLElement, context: PrActionsContext) => {
  const { host, api, repo, pr, meId, onChanged } = context;
  const root = box(parent, 'bb-stack');
  root.style.gap = '6px';
  const row = box(root, 'bb-row');
  const more = box(root, 'bb-row');
  more.hidden = true;
  const drawer = box(root, 'bb-stack');
  const isAuthor = pr.author.id === meId;
  const review = myReview(pr, meId);
  const open = pr.state === 'OPEN';
  let mergeButton: ButtonHandle | null = null;

  /** Runs a change; `work` may return its own message instead of `done`. */
  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      const message = await work();
      await say(host, 'success', typeof message === 'string' ? message : done);
      onChanged();
    } catch (error) {
      await say(host, 'error', describeError(error, { write: true }));
    }
  };

  const cancelButton = (parentRow: HTMLElement) =>
    mountButton(parentRow, { label: t('cancel'), variant: 'ghost', size: 'xs', onClick: () => clear(drawer) });

  const showMerge = async () => {
    clear(drawer);
    drawer.append(el('div', 'bb-muted bb-small', t('mergeCheckLoading')));
    const check = await api.mergeCheck(repo, pr.id).catch(() => null);
    if (check && !check.canMerge) {
      clear(drawer);
      const card = box(drawer, 'bb-card bb-stack');
      card.append(el('div', 'bb-small', t('mergeBlocked')));
      const blockers = check.blockers.slice(0, 1);
      if (blockers.length === 0) card.append(el('div', 'bb-small bb-muted', t('mergeCheckUnknown')));
      for (const blocker of blockers) {
        const entry = box(card, 'bb-stack');
        entry.style.gap = '2px';
        entry.append(el('div', 'bb-small', `• ${blocker.title}`));
        if (blocker.detail) entry.append(el('div', 'bb-small bb-muted', blocker.detail));
      }
      cancelButton(box(drawer, 'bb-row'));
      return;
    }
    clear(drawer);
    drawer.append(el('div', 'bb-muted bb-small', t('loadingStrategies')));
    try {
      const { strategies, fallback } = await api.mergeStrategies(repo, pr.destination.branch.name);
      clear(drawer);
      const intro = [t('mergeInto', { branch: isolate(pr.destination.branch.name) })];
      drawer.append(el('div', 'bb-small', intro.join(' ')));
      const choices = box(drawer, 'bb-row');
      const ordered = [fallback, ...strategies.filter((strategy) => strategy !== fallback)].filter((strategy) => strategies.includes(strategy));
      for (const strategy of ordered) {
        mountButton(choices, {
          label: strategyLabel(strategy),
          variant: strategy === fallback ? 'default' : 'outline',
          size: 'xs',
          onClick: () => {
            clear(drawer);
            void run(async () => {
              const { queued } = await api.merge(repo, pr.id, strategy);
              return queued ? t('mergeStarted', { id: pr.id }) : undefined;
            }, t('merged', { id: pr.id }));
          },
        });
      }
      cancelButton(choices);
    } catch (error) {
      clear(drawer);
      mountBanner(drawer, { tone: 'error', title: t('strategiesFailed'), body: describeError(error) });
    }
  };

  const showDecline = () => {
    clear(drawer);
    mountBanner(drawer, {
      tone: 'warning',
      title: t('declineTitle', { id: pr.id }),
      body: t('declineBody'),
      action: { label: t('decline'), onClick: () => { clear(drawer); void run(() => api.decline(repo, pr.id), t('declined', { id: pr.id })); } },
    });
    cancelButton(box(drawer, 'bb-row'));
  };

  const actions: Action[] = [];
  if (open && !isAuthor) {
    actions.push({
      label: review.approved ? t('unapprove') : t('approve'),
      variant: review.approved ? 'outline' : 'default',
      primary: true,
      run: () => void run(
        () => api.approve(repo, pr.id, !review.approved),
        review.approved ? t('unapproved') : t('approved', { id: pr.id }),
      ),
    });
    actions.push({
      label: review.changesRequested ? t('unrequestChanges') : t('requestChanges'),
      variant: 'outline',
      primary: true,
      run: () => void run(
        () => api.requestChanges(repo, pr.id, !review.changesRequested),
        review.changesRequested ? t('changesUnrequested') : t('changesRequested'),
      ),
    });
  }
  if (open && !pr.draft) {
    actions.push({
      key: 'merge',
      label: t('merge'),
      variant: isAuthor ? 'default' : 'outline',
      primary: isAuthor,
      run: () => void showMerge(),
      setup: (button) => { mergeButton = button; },
    });
  }
  if (open && isAuthor) {
    actions.push({
      label: pr.draft ? t('readyForReview') : t('toDraft'),
      variant: pr.draft ? 'default' : 'outline',
      primary: pr.draft,
      run: () => void run(
        () => api.updatePullRequest(repo, pr, { draft: !pr.draft }),
        pr.draft ? t('isReady', { id: pr.id }) : t('isDraft', { id: pr.id }),
      ),
    });
  }
  actions.push({
    label: t('toAgent'),
    variant: 'outline',
    primary: isAuthor || !open,
    run: () => void handOff(host, api, repo, pr, context.jiraLinks),
  });
  if (open) actions.push({ label: t('decline'), variant: 'destructive', run: showDecline });

  const place = (target: HTMLElement, action: Action) => {
    const button = mountButton(target, { label: action.label, variant: action.variant, size: 'xs', onClick: action.run });
    action.setup?.(button);
  };

  /** A hint before the click; the click reads the check again and never merges while blocked. */
  const refreshMergeCheck = () => {
    if (!open || pr.draft) return;
    void api.mergeCheck(repo, pr.id)
      .then((check) => {
        if (check.canMerge) return;
        mergeButton?.update({ label: t('mergeBlocked'), variant: 'outline' });
      })
      .catch(() => {});
  };

  const addToggle = () => {
    if (more.childElementCount === 0) return;
    const toggleSlot = el('span');
    row.append(toggleSlot);
    const toggle = mountButton(toggleSlot, {
      label: `${t('more')} ▾`,
      variant: 'ghost',
      size: 'xs',
      onClick: () => {
        more.hidden = !more.hidden;
        if (more.hidden) {
          row.append(toggleSlot);
          toggle.update({ label: `${t('more')} ▾` });
        } else {
          more.append(toggleSlot);
          toggle.update({ label: `${t('less')} ▴` });
        }
      },
    });
  };

  for (const action of actions.filter((entry) => entry.primary)) place(row, action);
  for (const action of actions.filter((entry) => !entry.primary)) {
    place(more, { ...action, variant: action.variant === 'destructive' ? 'destructive' : 'ghost' });
  }
  for (const entry of context.extra ?? []) mountButton(more, { label: entry.label, variant: 'ghost', size: 'xs', onClick: entry.run });
  addToggle();
  refreshMergeCheck();
  return root;
};
