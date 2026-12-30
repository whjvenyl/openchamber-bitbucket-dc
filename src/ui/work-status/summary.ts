import type { HostClient } from '@openchamber/sdk';
import { openPullRequest, pipelineStateLabel, pipelineSummary, reviewSummary, type CommitStatus, type MergeCheck, type PullRequest, type Repo } from '../../client/api.ts';
import type { JiraLink } from '../../shared/jira-links.ts';
import { box, el } from '../primitives/dom.ts';
import { isolate, relativeTime, t } from '../../i18n/index.ts';

const STATE_KEYS = { OPEN: 'stateOpen', MERGED: 'stateMerged', DECLINED: 'stateDeclined', SUPERSEDED: 'stateSuperseded' } as const;

export const TONE_COLOR = { success: 'var(--oc-success-text)', error: 'var(--oc-error-text)', warning: 'var(--oc-warning-text)', info: 'var(--oc-info-text)' };

/**
 * Two lines for Work Status: the title cut to one line (full text on hover),
 * then a status line. The source branch is the checked-out one, so it is left out.
 */
export const renderPrCompact = (parent: HTMLElement, host: HostClient, repo: Repo, pr: PullRequest, statuses: CommitStatus[] | null, meId: string, mergeCheck?: MergeCheck | null, options: { branchView?: boolean; jiraLinks?: readonly JiraLink[] } = {}) => {
  const root = box(parent, 'bb-stack');
  root.style.gap = '2px';
  const head = box(root, 'bb-row');
  head.style.flexWrap = 'nowrap';
  head.style.gap = '4px';
  const title = head.appendChild(el('div', 'bb-title bb-ellipsis bb-grow', `#${pr.id} ${pr.title}`));
  title.title = `${pr.title}\n${t('openInBitbucket')}`;
  const open = () => void openPullRequest(host, pr, options);
  title.addEventListener('click', open);
  const external = head.appendChild(el('button', 'bb-ext', '↗'));
  external.type = 'button';
  external.title = t('openInBitbucket');
  external.setAttribute('aria-label', t('openInBitbucket'));
  external.addEventListener('click', open);

  if (options.jiraLinks && options.jiraLinks.length > 0) {
    const jira = box(root, 'bb-row bb-small bb-muted');
    jira.style.gap = '4px';
    jira.append(el('span', undefined, t('jiraLinks')));
    options.jiraLinks.forEach((link, index) => {
      if (index > 0) jira.append(el('span', undefined, '·'));
      const button = jira.appendChild(el('button', 'bb-link', isolate(link.key)));
      button.type = 'button';
      button.title = link.url;
      button.addEventListener('click', () => void host.openUrl(link.url));
    });
  }

  const line = box(root, 'bb-meta bb-small bb-muted');
  const part = (text: string, color?: string, hint?: string) => {
    const span = line.appendChild(el('span', undefined, text));
    if (color) span.style.color = color;
    if (hint) span.title = hint;
    return span;
  };
  if (pr.state !== 'OPEN') part(t(STATE_KEYS[pr.state]), pr.state === 'MERGED' ? TONE_COLOR.success : undefined);
  else if (pr.draft) part(t('listDraft'));
  const pipeline = statuses ? pipelineSummary(statuses) : null;
  if (pipeline) {
    const span = part(`● ${pipelineStateLabel(pipeline.state)}`, TONE_COLOR[pipeline.tone], t('pipeline', { state: pipelineStateLabel(pipeline.state) }));
    if (pipeline.url) {
      span.classList.add('bb-link');
      span.addEventListener('click', () => void host.openUrl(pipeline.url!));
    }
  }
  const { approvals, changes } = reviewSummary(pr);
  if (approvals.length > 0) part(`✓ ${approvals.length}`, TONE_COLOR.success, t('approvedBy', { names: approvals.join(', ') }));
  if (changes.length > 0) part(t('needsChanges', { count: changes.length }), TONE_COLOR.warning, t('changesBy', { names: changes.join(', ') }));
  if (mergeCheck) {
    if (mergeCheck.canMerge) part(t('mergeReady'), TONE_COLOR.success);
    else {
      const reason = mergeCheck.blockers[0]?.title;
      part(`⛔ ${t('mergeBlocked')}`, TONE_COLOR.warning, reason ?? t('mergeCheckUnknown'));
      if (reason) part(`· ${reason}`, undefined, reason);
    }
  }
  if (pr.comment_count > 0) part(t('comments', { count: pr.comment_count }));
  if (pr.task_count > 0) part(t('tasks', { count: pr.task_count }), TONE_COLOR.warning);
  part(isolate(`${repo.slug} → ${pr.destination.branch.name}`));
  const time = relativeTime(pr.updated_on);
  part(pr.author.id === meId ? time : t('authorTime', { author: pr.author.display_name, time }));
  return root;
};
