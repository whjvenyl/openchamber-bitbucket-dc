import type {
  SourceControlJson,
  SourceControlJsonObject,
  SourceControlMutationResult,
  SourceControlReconcileData,
} from '@openchamber/sdk';

import { createApi, type Forge, type ServiceContext } from './client.ts';
import { diffLineTypes } from './diff.ts';
import { reviewDraftKey, type DraftStore } from './drafts.ts';
import { CallError } from './errors.ts';
import {
  findPullComment,
  hasComment,
  mergeStrategyFor,
  NOT_APPLIED,
  OUTCOME_UNKNOWN,
  pullPath,
  readResolved,
  repoRef,
  resolveMutationTarget,
  reviewStatusOf,
  reviewerNames,
} from './mutation-support.ts';
import { gitRemoteUrl, readActivities, readPull, repoPathOf, type RemoteUrl } from './repository.ts';
import type { Call, DcPullRequest, Handler, Input } from './types.ts';
import { gitRestPrefix, integer, objectOf, pageOf, text } from './util.ts';

export type MutationDependencies = {
  forge: Forge;
  remoteUrl?: RemoteUrl;
  drafts: DraftStore;
};

export const createMutationHandlers = ({ forge, remoteUrl = gitRemoteUrl, drafts }: MutationDependencies): Record<string, Handler> => {
  const ctxOf = (call: Call): ServiceContext => ({ call, api: createApi(call, forge), remoteUrl });

  const unsupported = async (): Promise<SourceControlJson> => {
    throw new CallError('This Bitbucket provider does not support this operation.', 501, 'UNSUPPORTED');
  };

  const perform = async (ctx: ServiceContext, input: Input): Promise<SourceControlMutationResult> => {
    const kind = text(input, 'kind');
    const normalized = objectOf(input, 'input');
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    const path = providerTarget.number ? pullPath(providerTarget, number) : repoPathOf(providerTarget);

    switch (kind) {
      case 'change-request-create': {
        const head = text(target, 'head');
        const base = text(target, 'base');
        if (!head || !base) throw new CallError('head and base are required', 400, 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT');
        const body: SourceControlJsonObject = {
          title: text(normalized, 'title'),
          fromRef: { id: `refs/heads/${head}`, repository: repoRef(providerTarget.headOwner ?? providerTarget.owner, providerTarget.headName ?? providerTarget.name) },
          toRef: { id: `refs/heads/${base}`, repository: repoRef(providerTarget.owner, providerTarget.name) },
        };
        if (Object.hasOwn(normalized, 'body')) body.description = text(normalized, 'body');
        if (normalized.draft === true) body.draft = true;
        const created = await ctx.api.json<DcPullRequest>('POST', `${repoPathOf(providerTarget)}/pull-requests`, { body });
        if (!created?.id) throw new CallError('Bitbucket did not return the created pull request', 502);
        return { number: created.id };
      }

      case 'change-request-update': {
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: text(normalized, 'title'),
          description: Object.hasOwn(normalized, 'body') ? text(normalized, 'body') : pull.description ?? '',
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }

      case 'change-request-base': {
        const base = text(normalized, 'base').replace(/^refs\/heads\//, '');
        if (!base) throw new CallError('base is required', 400, 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT');
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can change their target branch', 409);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? '',
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
          toRef: { id: `refs/heads/${base}` },
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }

      case 'change-request-comment': {
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json('POST', `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, 'body') },
        });
        return {};
      }

      case 'change-request-comment-update': {
        const commentId = text(normalized, 'commentId');
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment) throw new CallError('The comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const version = comment.version ?? 0;
        await ctx.api.json('PUT', `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(version) },
          body: { text: text(normalized, 'body'), version },
        });
        return {};
      }

      case 'change-request-comment-delete': {
        const commentId = text(normalized, 'commentId');
        const comment = await findPullComment(ctx, providerTarget, number, commentId);
        if (!comment) throw new CallError('The comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        await ctx.api.request('DELETE', `${path}/comments/${encodeURIComponent(commentId)}`, {
          query: { version: String(comment.version ?? 0) },
        });
        return {};
      }

      case 'change-request-thread-reply': {
        const threadId = text(normalized, 'threadId');
        const parentId = Number(threadId);
        if (!Number.isSafeInteger(parentId) || parentId <= 0) {
          throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        }
        const parent = await findPullComment(ctx, providerTarget, number, threadId);
        if (!parent) throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const pull = await readPull(ctx, providerTarget, number);
        await ctx.api.json('POST', `${path}/comments`, {
          query: { version: String(pull.version ?? 0) },
          body: { text: text(normalized, 'body'), parent: { id: parentId } },
        });
        return {};
      }

      case 'change-request-thread-resolve': {
        const threadId = text(normalized, 'threadId');
        const comment = await findPullComment(ctx, providerTarget, number, threadId);
        if (!comment) throw new CallError('The thread is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        const version = comment.version ?? 0;
        await ctx.api.json('PUT', `${path}/comments/${encodeURIComponent(threadId)}`, {
          query: { version: String(version) },
          body: { version, threadResolved: normalized.resolved === true },
        });
        return {};
      }

      case 'change-request-review-comment': {
        const login = ctx.call.session.user?.login;
        if (!login) throw new CallError('A review needs a signed-in account', 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be reviewed', 409);
        const position = objectOf(normalized, 'position');
        const pathValue = text(position, 'path');
        const line = integer(position, 'line') || null;
        if (!pathValue || line === null) throw new CallError('Line comments need a path and line', 422);
        drafts.addComment(reviewDraftKey(ctx.call, providerTarget, number), {
          path: pathValue,
          side: text(position, 'side') === 'old' ? 'old' : 'new',
          line,
          startLine: integer(position, 'startLine') || null,
          body: text(normalized, 'body'),
          author: login,
          headSha: (pull.fromRef.latestCommit ?? '').toLowerCase(),
        });
        return {};
      }

      case 'change-request-review-comment-update': {
        const commentId = text(normalized, 'commentId');
        const key = reviewDraftKey(ctx.call, providerTarget, number);
        if (!drafts.updateComment(key, commentId, text(normalized, 'body'))) {
          throw new CallError('The draft comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        }
        return {};
      }

      case 'change-request-review-comment-delete': {
        const commentId = text(normalized, 'commentId');
        const key = reviewDraftKey(ctx.call, providerTarget, number);
        if (!drafts.deleteComment(key, commentId)) {
          throw new CallError('The draft comment is not on this pull request', 409, 'SOURCE_CONTROL_MUTATION_TARGET_INVALID');
        }
        return {};
      }

      case 'change-request-review-discard':
        drafts.discard(reviewDraftKey(ctx.call, providerTarget, number));
        return {};

      case 'change-request-review-dismiss': {
        const login = ctx.call.session.user?.login;
        if (!login) throw new CallError('A review needs a signed-in account', 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be reviewed', 409);
        await ctx.api.json('PUT', `${path}/participants/${encodeURIComponent(login)}`, {
          query: { version: String(pull.version ?? 0) },
          body: { status: 'UNAPPROVED' },
        });
        return {};
      }

      case 'change-request-review': {
        const verdict = text(normalized, 'verdict');
        if (verdict !== 'approve' && verdict !== 'request-changes' && verdict !== 'comment') {
          throw new CallError('Bitbucket reviews take approve, request-changes or comment verdicts', 400);
        }
        const login = ctx.call.session.user?.login;
        if (!login) throw new CallError('A review needs a signed-in account', 401);
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be reviewed', 409);
        const wantedHead = text(target, 'headSha');
        if (wantedHead && pull.fromRef.latestCommit && pull.fromRef.latestCommit !== wantedHead) {
          throw new CallError('The pull request head changed', 409, 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH');
        }
        if (verdict !== 'comment') {
          const status = verdict === 'approve' ? 'APPROVED' : 'NEEDS_WORK';
          await ctx.api.json('PUT', `${path}/participants/${encodeURIComponent(login)}`, {
            query: { version: String(pull.version ?? 0) },
            body: { status },
          });
        }
        const draftKey = reviewDraftKey(ctx.call, providerTarget, number);
        const draft = drafts.get(draftKey);
        if (draft) {
          if (draft.comments.length > 0) {
            const needsDiff = draft.comments.some((comment) => comment.line !== null);
            const lineTypes = needsDiff ? diffLineTypes(await ctx.api.text(`${path}/diff`)) : new Map<string, 'ADDED' | 'REMOVED' | 'CONTEXT'>();
            for (const draftComment of draft.comments) {
              const current = await readPull(ctx, providerTarget, number);
              const commentBody: SourceControlJsonObject = { text: draftComment.body };
              if (draftComment.line !== null) {
                const lineType = lineTypes.get(`${draftComment.path}|${draftComment.side}|${draftComment.line}`)
                  ?? (draftComment.side === 'old' ? 'REMOVED' : 'ADDED');
                commentBody.anchor = {
                  path: draftComment.path,
                  line: draftComment.line,
                  lineType,
                  fileType: draftComment.side === 'old' ? 'FROM' : 'TO',
                };
              }
              await ctx.api.json('POST', `${path}/comments`, {
                query: { version: String(current.version ?? 0) },
                body: commentBody,
              });
              drafts.deleteComment(draftKey, draftComment.id);
            }
          } else {
            drafts.discard(draftKey);
          }
        }
        let commented = false;
        const bodyText = text(normalized, 'body');
        if (bodyText) {
          const updated = await readPull(ctx, providerTarget, number);
          await ctx.api.json('POST', `${path}/comments`, {
            query: { version: String(updated.version ?? 0) },
            body: { text: bodyText },
          });
          commented = true;
        }
        return { commented };
      }

      case 'change-request-state': {
        const state = text(normalized, 'state');
        const pull = await readPull(ctx, providerTarget, number);
        if (state === 'closed') {
          if (pull.state === 'OPEN') {
            await ctx.api.json('POST', `${path}/decline`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== 'DECLINED') {
            throw new CallError('Only open pull requests can be declined', 409);
          }
          return { state: 'closed' };
        }
        if (state === 'open') {
          if (pull.state === 'DECLINED') {
            await ctx.api.json('POST', `${path}/reopen`, { query: { version: String(pull.version ?? 0) } });
          } else if (pull.state !== 'OPEN') {
            throw new CallError('Only declined pull requests can be reopened', 409);
          }
          return { state: 'open' };
        }
        throw new CallError('state must be open or closed', 400);
      }

      case 'change-request-reviewers': {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean) : [];
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? '',
          reviewers: names.map((name) => ({ user: { name } })),
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return {};
      }

      case 'change-request-merge': {
        const method = text(normalized, 'method');
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be merged', 409);
        const strategyId = await mergeStrategyFor(ctx, providerTarget, method);
        const response = await ctx.api.request('POST', `${path}/merge`, {
          query: { version: String(pull.version ?? 0) },
          body: { version: pull.version ?? 0, strategyId },
        });
        if (response.status === 202) return { merged: false, outcome: 'queued' };
        const after = await readPull(ctx, providerTarget, number);
        return { merged: after.state === 'MERGED' };
      }

      case 'change-request-ready':
      case 'change-request-draft': {
        const draft = kind === 'change-request-draft';
        const pull = await readPull(ctx, providerTarget, number);
        const body: SourceControlJsonObject = {
          version: pull.version ?? 0,
          title: pull.title,
          description: pull.description ?? '',
          reviewers: reviewerNames(pull).map((name) => ({ user: { name } })),
          draft,
        };
        await ctx.api.json('PUT', path, { query: { version: String(pull.version ?? 0) }, body });
        return draft ? { draft: true } : { ready: true };
      }

      case 'change-request-rebase': {
        const pull = await readPull(ctx, providerTarget, number);
        if (pull.state !== 'OPEN') throw new CallError('Only open pull requests can be rebased', 409);
        const wantedHead = text(target, 'headSha');
        if (wantedHead && pull.fromRef.latestCommit && pull.fromRef.latestCommit !== wantedHead) {
          throw new CallError('The pull request head changed', 409, 'SOURCE_CONTROL_MUTATION_TARGET_MISMATCH');
        }
        await ctx.api.json('POST', `${gitRestPrefix(providerTarget.owner, providerTarget.name)}/pull-requests/${number}/rebase`, {
          body: { version: pull.version ?? 0 },
        });
        return {};
      }

      default:
        throw new CallError(`${kind} is not a write this Bitbucket provider offers`, 501, 'UNSUPPORTED');
    }
  };

  const reconcile = async (ctx: ServiceContext, input: Input): Promise<SourceControlReconcileData> => {
    const kind = text(input, 'kind');
    const normalized = objectOf(input, 'input');
    const { providerTarget, target } = readResolved(input);
    const number = providerTarget.number ?? 0;
    switch (kind) {
      case 'change-request-create': {
        const head = text(target, 'head');
        const base = text(target, 'base');
        const page = pageOf<{ id?: unknown; fromRef?: { displayId?: unknown }; toRef?: { displayId?: unknown } }>(
          await ctx.api.json('GET', `${repoPathOf(providerTarget)}/pull-requests`, {
            query: { state: 'OPEN', at: `refs/heads/${head}`, direction: 'OUTGOING', limit: '20' },
          }),
          'pull request page',
        );
        const match = page.values.find((pull) => pull.fromRef?.displayId === head && pull.toRef?.displayId === base);
        return match && typeof match.id === 'number' ? { state: 'succeeded', result: { number: match.id } } : OUTCOME_UNKNOWN;
      }
      case 'change-request-update': {
        const pull = await readPull(ctx, providerTarget, number);
        const titleMatches = pull.title === text(normalized, 'title');
        const bodyMatches = !Object.hasOwn(normalized, 'body') || (pull.description ?? '') === text(normalized, 'body');
        return titleMatches && bodyMatches ? { state: 'succeeded', result: {} } : OUTCOME_UNKNOWN;
      }
      case 'change-request-base': {
        const pull = await readPull(ctx, providerTarget, number);
        const base = text(normalized, 'base').replace(/^refs\/heads\//, '');
        return pull.toRef.displayId === base ? { state: 'succeeded', result: {} } : NOT_APPLIED;
      }
      case 'change-request-review-dismiss': {
        const login = ctx.call.session.user?.login;
        if (!login) return OUTCOME_UNKNOWN;
        const pull = await readPull(ctx, providerTarget, number);
        const status = reviewStatusOf(pull, login);
        return status === 'APPROVED' || status === 'NEEDS_WORK' ? NOT_APPLIED : { state: 'succeeded', result: {} };
      }
      case 'change-request-comment-update': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'commentId'));
        return comment && (comment.text ?? '') === text(normalized, 'body')
          ? { state: 'succeeded', result: {} }
          : OUTCOME_UNKNOWN;
      }
      case 'change-request-comment-delete': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'commentId'));
        return comment ? NOT_APPLIED : { state: 'succeeded', result: {} };
      }
      case 'change-request-thread-resolve': {
        const comment = await findPullComment(ctx, providerTarget, number, text(normalized, 'threadId'));
        const resolved = comment?.threadResolved === true || comment?.state === 'RESOLVED';
        return comment && resolved === (normalized.resolved === true)
          ? { state: 'succeeded', result: {} }
          : NOT_APPLIED;
      }
      case 'change-request-review': {
        const login = ctx.call.session.user?.login;
        if (!login) return OUTCOME_UNKNOWN;
        const pull = await readPull(ctx, providerTarget, number);
        const verdict = text(normalized, 'verdict');
        if (verdict === 'approve' || verdict === 'request-changes') {
          const wanted = verdict === 'approve' ? 'APPROVED' : 'NEEDS_WORK';
          if (reviewStatusOf(pull, login) !== wanted) return NOT_APPLIED;
        }
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        if (draft && draft.comments.length > 0) return NOT_APPLIED;
        const bodyText = text(normalized, 'body');
        const commented = bodyText ? hasComment(await readActivities(ctx, providerTarget, number), login, bodyText) : false;
        if (bodyText && !commented) return NOT_APPLIED;
        return { state: 'succeeded', result: { commented } };
      }
      case 'change-request-review-comment': {
        const position = objectOf(normalized, 'position');
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        const line = integer(position, 'line') || null;
        const landed = draft?.comments.some((comment) => (
          comment.path === text(position, 'path')
          && comment.side === (text(position, 'side') === 'old' ? 'old' : 'new')
          && comment.line === line
          && comment.body === text(normalized, 'body')
        ));
        return landed ? { state: 'succeeded', result: {} } : OUTCOME_UNKNOWN;
      }
      case 'change-request-review-comment-update': {
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        const comment = draft?.comments.find((entry) => entry.id === text(normalized, 'commentId'));
        return comment && comment.body === text(normalized, 'body')
          ? { state: 'succeeded', result: {} }
          : NOT_APPLIED;
      }
      case 'change-request-review-comment-delete': {
        const draft = drafts.get(reviewDraftKey(ctx.call, providerTarget, number));
        return draft?.comments.some((entry) => entry.id === text(normalized, 'commentId'))
          ? NOT_APPLIED
          : { state: 'succeeded', result: {} };
      }
      case 'change-request-review-discard':
        return drafts.get(reviewDraftKey(ctx.call, providerTarget, number)) ? NOT_APPLIED : { state: 'succeeded', result: {} };
      case 'change-request-state': {
        const pull = await readPull(ctx, providerTarget, number);
        const wanted = text(normalized, 'state');
        const actual = pull.state === 'OPEN' ? 'open' : pull.state === 'DECLINED' ? 'closed' : 'merged';
        return actual === wanted ? { state: 'succeeded', result: { state: wanted } } : NOT_APPLIED;
      }
      case 'change-request-reviewers': {
        const names = Array.isArray(normalized.names) ? normalized.names.map((value) => String(value)).filter(Boolean).sort() : [];
        const pull = await readPull(ctx, providerTarget, number);
        const actual = reviewerNames(pull).sort();
        return actual.length === names.length && actual.every((name, index) => name === names[index])
          ? { state: 'succeeded', result: {} }
          : NOT_APPLIED;
      }
      case 'change-request-merge': {
        const pull = await readPull(ctx, providerTarget, number);
        return pull.state === 'MERGED' ? { state: 'succeeded', result: { merged: true } } : NOT_APPLIED;
      }
      case 'change-request-ready':
      case 'change-request-draft': {
        const pull = await readPull(ctx, providerTarget, number);
        const wantsDraft = kind === 'change-request-draft';
        if (pull.draft === wantsDraft) {
          return { state: 'succeeded', result: wantsDraft ? { draft: true } : { ready: true } };
        }
        return NOT_APPLIED;
      }
      default:
        return OUTCOME_UNKNOWN;
    }
  };

  return {
    'mutation.resolveTarget': async (call, input) => resolveMutationTarget(ctxOf(call), input),
    'mutation.perform': async (call, input) => (await perform(ctxOf(call), input)) as SourceControlJson,
    'mutation.reconcile': async (call, input) => (await reconcile(ctxOf(call), input)) as SourceControlJson,
    resolveChangeRequestSource: unsupported,
  };
};
