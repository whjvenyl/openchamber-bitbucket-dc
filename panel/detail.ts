import type { HostClient } from '@openchamber/sdk';
import {
  mountBadge,
  mountBanner,
  mountButton,
  mountCheckbox,
  mountList,
  mountSelect,
  mountSpinner,
  mountTabs,
  mountTextField,
} from '@openchamber/sdk/ui';

import {
  describeError,
  say,
  type Api,
  type Comment,
  type CommentAnchor,
  type CommitStatus,
  type PullRequest,
  type Repo,
  type User,
} from '../src/client/api.ts';
import { mountPrActions } from '../src/ui/actions.ts';
import { mountBackButton } from '../src/ui/back.ts';
import { box, clear, el } from '../src/ui/dom.ts';
import { createDiffIndex, renderDiffContext, renderDiffTree, type DiffFile, type DiffLine, type DiffMarkerLookup } from '../src/ui/diff.ts';
import { relativeTime, t } from '../src/ui/i18n/index.ts';
import { renderPrSummary } from '../src/ui/summary.ts';

type DetailTab = 'about' | 'diff' | 'comments' | 'tasks' | 'reviewers';

export type DetailViewOptions = {
  host: HostClient;
  api: Api;
  root: HTMLElement;
  begin: () => number;
  current: () => number;
  showList: () => void;
  renderBodyText: (parent: HTMLElement, text: string) => void;
};

export const createDetailView = ({ host, api, root, begin, current, showList, renderBodyText }: DetailViewOptions) => {
  const showDetail = async (repo: Repo, id: number, tab: DetailTab = 'about') => {
    const mine = begin();
    clear(root);
    const top = box(root, 'bb-row');
    mountBackButton(top, { label: t('backToList'), size: 'sm', onClick: () => void showList() });
    top.append(el('div', 'bb-grow'));
    mountButton(top, { label: t('refresh'), size: 'sm', variant: 'ghost', onClick: () => void showDetail(repo, id, active) });
    const body = box(root, 'bb-stack');
    mountSpinner(body, { size: 'sm', label: t('loadingPr', { id }) });

    let active: DetailTab = tab;
    let pr: PullRequest;
    let statuses: CommitStatus[] | null;
    let meId: string;
    try {
      const [loaded, me] = await Promise.all([api.pullRequest(repo, id), api.me(repo)]);
      pr = loaded;
      meId = me.id;
      statuses = await api.statuses(repo, pr).catch(() => null);
    } catch (error) {
      if (mine !== current()) return;
      clear(body);
      mountBanner(body, { tone: 'error', title: t('prLoadFailed', { id }), body: describeError(error), action: { label: t('retry'), onClick: () => void showDetail(repo, id, tab) } });
      return;
    }
    if (mine !== current()) return;
    clear(body);
    renderPrSummary(body, host, pr, statuses);
    mountPrActions(body, { host, api, repo, pr, meId, onChanged: () => void showDetail(repo, id, active) });

    const tabItems: { id: DetailTab; label: string; count?: number }[] = [
      { id: 'about', label: t('description') },
      { id: 'diff', label: t('tabDiff') },
      { id: 'comments', label: t('tabComments'), count: pr.comment_count || undefined },
      ...(repo.instance.kind === 'dc' || pr.task_count > 0
        ? [{ id: 'tasks' as const, label: t('tabTasks'), count: pr.task_count || undefined }]
        : []),
      { id: 'reviewers', label: t('tabReviewers'), count: pr.reviewers.length || undefined },
    ];
    const tabs = mountTabs(box(body), {
      activeId: active,
      items: tabItems,
      onChange: (next) => {
        active = next as DetailTab;
        tabs.update({ activeId: active });
        show();
      },
    });
    const panes: Record<DetailTab, HTMLElement> = {
      about: box(body, 'bb-stack'),
      diff: box(body, 'bb-stack'),
      comments: box(body, 'bb-stack'),
      tasks: box(body, 'bb-stack'),
      reviewers: box(body, 'bb-stack'),
    };
    const drawn = new Set<DetailTab>();
    const show = () => {
      for (const [key, pane] of Object.entries(panes)) pane.hidden = key !== active;
      if (drawn.has(active)) return;
      drawn.add(active);
      if (active === 'about') drawAbout(panes.about, repo, pr, () => void showDetail(repo, id, 'about'));
      if (active === 'diff') void drawDiff(panes.diff, repo, pr, () => void showDetail(repo, id, 'diff'));
      if (active === 'comments') void drawComments(panes.comments, repo, pr, meId, () => void showDetail(repo, id, 'comments'));
      if (active === 'tasks') void drawTasks(panes.tasks, repo, pr, () => void showDetail(repo, id, 'tasks'));
      if (active === 'reviewers') void drawReviewers(panes.reviewers, repo, pr, () => void showDetail(repo, id, 'reviewers'));
    };
    show();
  };

  const drawAbout = (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
    clear(pane);
    const text = box(pane, 'bb-card');
    if (pr.description.trim()) renderBodyText(text, pr.description);
    else text.append(el('div', 'bb-muted', t('noDescription')));
    if (pr.state !== 'OPEN') return;
    mountButton(box(pane, 'bb-row'), {
      label: t('editTitleDescription'),
      size: 'sm',
      variant: 'outline',
      onClick: () => {
        clear(pane);
        const draft = { title: pr.title, description: pr.description };
        const title = mountTextField(box(pane), { label: t('title'), value: draft.title, onChange: (value) => { draft.title = value; title.update({ value }); } });
        const description = mountTextField(box(pane), {
          label: t('description'),
          value: draft.description,
          multiline: true,
          rows: 10,
          onChange: (value) => { draft.description = value; description.update({ value }); },
        });
        const errorRoot = box(pane);
        const row = box(pane, 'bb-row');
        const save = mountButton(row, {
          label: t('save'),
          size: 'sm',
          onClick: async () => {
            if (!draft.title.trim()) {
              title.update({ error: t('titleEmpty') });
              return;
            }
            save.update({ loading: true, disabled: true });
            try {
              await api.updatePullRequest(repo, pr, { title: draft.title.trim(), description: draft.description });
              await say(host, 'success', t('updated', { id: pr.id }));
              reload();
            } catch (error) {
              save.update({ loading: false, disabled: false });
              clear(errorRoot);
              mountBanner(errorRoot, { tone: 'error', title: t('notSaved'), body: describeError(error, { write: true }) });
            }
          },
        });
        mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => drawAbout(pane, repo, pr, reload) });
      },
    });
  };

  const drawDiff = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
    mountSpinner(pane, { size: 'sm', label: t('loadingDiff') });
    try {
      const commentsPromise: Promise<Comment[]> = api.comments(repo, pr.id).catch(() => []);
      const [diff, comments] = await Promise.all([api.diff(repo, pr), commentsPromise]);
      clear(pane);
      if (!diff.trim()) {
        pane.append(el('div', 'bb-muted', t('diffEmpty')));
        return;
      }

      const known = new Set(comments.map((comment) => comment.id));
      const byParent = new Map<number | null, Comment[]>();
      for (const comment of comments) {
        const parent = comment.parent && known.has(comment.parent.id) ? comment.parent.id : null;
        byParent.set(parent, [...(byParent.get(parent) ?? []), comment]);
      }
      const openRoots = (byParent.get(null) ?? []).filter(
        (comment) =>
          Boolean(comment.anchor?.path) &&
          comment.anchor?.line !== undefined &&
          !comment.anchor.orphaned &&
          !comment.deleted &&
          !comment.threadResolved &&
          !(comment.task && comment.taskState === 'RESOLVED'),
      );
      const matches = (anchor: NonNullable<Comment['anchor']>, line: DiffLine) => {
        if (anchor.line === undefined) return false;
        const preferOld = anchor.fileType === 'FROM' || anchor.lineType === 'REMOVED';
        if (preferOld) return line.oldLine === anchor.line;
        if (line.kind === 'del') return false;
        return line.newLine === anchor.line;
      };
      const threadsFor = (file: DiffFile, line: DiffLine) =>
        openRoots.filter((comment) => {
          const anchor = comment.anchor;
          return Boolean(anchor && anchor.path === file.path && matches(anchor, line));
        });
      const markers: DiffMarkerLookup = {
        line: (file, line) => threadsFor(file, line).length,
        file: (path) => openRoots.filter((comment) => comment.anchor?.path === path).length,
      };

      let panel: { element: HTMLElement; row: HTMLElement } | null = null;
      const closePanel = () => {
        panel?.element.remove();
        panel?.row.classList.remove('composing');
        panel = null;
      };

      const changeTask = async (comment: Comment, resolved: boolean) => {
        try {
          await api.setTask(repo, pr, comment, resolved);
          await say(host, 'success', t('taskUpdated'));
          reload();
        } catch (error) {
          await say(host, 'error', describeError(error, { write: true }));
        }
      };
      const changeThread = async (comment: Comment, resolved: boolean) => {
        try {
          await api.setThreadResolved(repo, pr, comment, resolved);
          await say(host, 'success', t('threadUpdated'));
          reload();
        } catch (error) {
          await say(host, 'error', describeError(error, { write: true }));
        }
      };

      const openReply = (node: HTMLElement, root: Comment) => {
        node.querySelector('.bb-thread-reply-box')?.remove();
        const holder = box(node, 'bb-thread-reply-box');
        let text = '';
        const field = mountTextField(holder, {
          label: t('reply'),
          value: '',
          multiline: true,
          rows: 2,
          placeholder: t('markdown'),
          onChange: (value) => {
            text = value;
            field.update({ value });
          },
        });
        const actions = box(holder, 'bb-row');
        const send = mountButton(actions, {
          label: t('send'),
          size: 'sm',
          onClick: async () => {
            if (!text.trim()) return;
            send.update({ loading: true, disabled: true });
            try {
              await api.reply(repo, pr.id, root.id, text.trim());
              await say(host, 'success', t('commentSent'));
              reload();
            } catch (error) {
              send.update({ loading: false, disabled: false });
              await say(host, 'error', describeError(error, { write: true }));
            }
          },
        });
        mountButton(actions, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => holder.remove() });
        holder.scrollIntoView({ block: 'nearest' });
      };

      const drawThreadComment = (parent: HTMLElement, comment: Comment, depth: number, root: Comment) => {
        const node = box(parent, depth > 0 ? 'bb-thread-reply' : 'bb-thread-root');
        const meta = box(node, 'bb-row bb-small bb-muted');
        meta.append(el('span', undefined, t('authorTime', { author: comment.user.display_name, time: relativeTime(comment.created_on) })));
        if (comment.task) {
          mountBadge(meta, {
            label: comment.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
            tone: comment.taskState === 'RESOLVED' ? 'success' : 'warning',
          });
        }
        renderBodyText(box(node), comment.content.raw);
        if (depth === 0) {
          const actions = box(node, 'bb-row');
          mountButton(actions, { label: t('reply'), size: 'xs', variant: 'ghost', onClick: () => openReply(node, root) });
          if (repo.instance.kind === 'dc' && comment.canTransition !== false) {
            const task = Boolean(comment.task);
            mountButton(actions, {
              label: task ? (comment.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask')) : comment.threadResolved ? t('reopenTask') : t('resolveTask'),
              size: 'xs',
              variant: 'outline',
              onClick: () => void (task ? changeTask(comment, comment.taskState !== 'RESOLVED') : changeThread(comment, !comment.threadResolved)),
            });
          }
        }
        for (const reply of (byParent.get(comment.id) ?? []).filter((entry) => !entry.deleted)) drawThreadComment(node, reply, depth + 1, root);
      };

      const openThread = (file: DiffFile, line: DiffLine, row: HTMLElement) => {
        const roots = threadsFor(file, line);
        if (roots.length === 0) return;
        const same = panel?.row === row && panel.element.classList.contains('bb-inline-thread');
        closePanel();
        if (same) return;
        row.classList.add('composing');
        const thread = el('div', 'bb-inline-thread');
        row.after(thread);
        panel = { element: thread, row };
        const card = box(thread, 'bb-card bb-stack');
        for (const root of roots) {
          const node = box(card, 'bb-thread');
          drawThreadComment(node, root, 0, root);
        }
        thread.scrollIntoView({ block: 'nearest' });
      };

      const openComposer = (file: DiffFile, line: DiffLine, row: HTMLElement) => {
        const lineNo = line.kind === 'del' ? line.oldLine : line.newLine ?? line.oldLine;
        if (lineNo === undefined) return;
        const anchor: CommentAnchor =
          line.kind === 'del'
            ? { path: file.path, line: lineNo, lineType: 'REMOVED', fileType: 'FROM' }
            : { path: file.path, line: lineNo, lineType: line.kind === 'add' ? 'ADDED' : 'CONTEXT', fileType: 'TO' };

        closePanel();
        row.classList.add('composing');
        const composer = el('div', 'bb-inline-composer');
        row.after(composer);
        panel = { element: composer, row };
        const card = box(composer, 'bb-card bb-stack');
        card.append(el('div', 'bb-small bb-muted', t('commentOnLine', { path: file.path, line: String(lineNo) })));

        let text = '';
        let task = false;
        const field = mountTextField(card, {
          label: t('newComment'),
          value: '',
          multiline: true,
          rows: 3,
          placeholder: t('markdown'),
          onChange: (value) => {
            text = value;
            field.update({ value });
          },
        });
        if (repo.instance.kind === 'dc') mountCheckbox(card, { label: t('taskComment'), checked: false, onChange: (checked) => { task = checked; } });

        const actions = box(card, 'bb-row');
        const send = mountButton(actions, {
          label: t('send'),
          size: 'sm',
          onClick: async () => {
            if (!text.trim()) return;
            send.update({ loading: true, disabled: true });
            try {
              await api.comment(repo, pr.id, text.trim(), { task, anchor });
              await say(host, 'success', t('commentSent'));
              reload();
            } catch (error) {
              send.update({ loading: false, disabled: false });
              await say(host, 'error', describeError(error, { write: true }));
            }
          },
        });
        mountButton(actions, { label: t('cancel'), variant: 'ghost', size: 'sm', onClick: closePanel });
        composer.scrollIntoView({ block: 'nearest' });
      };

      renderDiffTree(pane, diff, { onLine: openComposer, markers, onMarker: openThread });
    } catch (error) {
      clear(pane);
      mountBanner(pane, { tone: 'error', title: t('diffFailed'), body: describeError(error) });
    }
  };

  const drawComments = async (pane: HTMLElement, repo: Repo, pr: PullRequest, meId: string, reload: () => void) => {
    mountSpinner(pane, { size: 'sm', label: t('loadingComments') });
    let comments: Comment[];
    let diff: string | null = null;
    const diffPromise = api.diff(repo, pr).then((text) => { diff = text; }, () => null);
    try {
      comments = await api.comments(repo, pr.id);
    } catch (error) {
      clear(pane);
      mountBanner(pane, { tone: 'error', title: t('commentsFailed'), body: describeError(error) });
      return;
    }
    await diffPromise;
    const diffIndex = diff ? createDiffIndex(diff) : null;
    clear(pane);
    const byParent = new Map<number | null, Comment[]>();
    const known = new Set(comments.map((comment) => comment.id));
    for (const comment of comments) {
      const parent = comment.parent && known.has(comment.parent.id) ? comment.parent.id : null;
      byParent.set(parent, [...(byParent.get(parent) ?? []), comment]);
    }

    let replyTo: number | null = null;
    let replyInfo: HTMLElement;
    const setReply = (id: number | null) => {
      replyTo = id;
      clear(replyInfo);
      if (id === null) return;
      const row = box(replyInfo, 'bb-row bb-small bb-muted');
      row.append(el('span', undefined, t('replyingTo', { id })));
      mountButton(row, { label: t('cancel'), size: 'xs', variant: 'ghost', onClick: () => setReply(null) });
    };
    const changeTask = async (comment: Comment, resolved: boolean) => {
      try {
        await api.setTask(repo, pr, comment, resolved);
        await say(host, 'success', t('taskUpdated'));
        reload();
      } catch (error) {
        await say(host, 'error', describeError(error, { write: true }));
      }
    };
    const changeThread = async (comment: Comment, resolved: boolean) => {
      try {
        await api.setThreadResolved(repo, pr, comment, resolved);
        await say(host, 'success', t('threadUpdated'));
        reload();
      } catch (error) {
        await say(host, 'error', describeError(error, { write: true }));
      }
    };
    const startEdit = (comment: Comment, root: HTMLElement) => {
      clear(root);
      let text = comment.content.raw;
      const field = mountTextField(root, {
        label: t('edit'),
        value: text,
        multiline: true,
        rows: 3,
        onChange: (value) => {
          text = value;
          field.update({ value });
        },
      });
      const row = box(root, 'bb-row');
      const save = mountButton(row, {
        label: t('save'),
        size: 'sm',
        onClick: async () => {
          if (!text.trim()) return;
          save.update({ loading: true, disabled: true });
          try {
            await api.editComment(repo, pr, comment, text.trim());
            await say(host, 'success', t('commentUpdated'));
            reload();
          } catch (error) {
            save.update({ loading: false, disabled: false });
            await say(host, 'error', describeError(error, { write: true }));
          }
        },
      });
      mountButton(row, { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => clear(root) });
    };

    const startDelete = (comment: Comment, root: HTMLElement) => {
      clear(root);
      mountBanner(root, {
        tone: 'warning',
        title: t('deleteCommentTitle'),
        body: t('deleteCommentBody'),
        action: {
          label: t('deleteComment'),
          onClick: async () => {
            clear(root);
            try {
              await api.deleteComment(repo, pr, comment);
              await say(host, 'success', t('commentDeleted'));
              reload();
            } catch (error) {
              await say(host, 'error', describeError(error, { write: true }));
            }
          },
        },
      });
      mountButton(box(root, 'bb-row'), { label: t('cancel'), size: 'sm', variant: 'ghost', onClick: () => clear(root) });
    };

    const draw = (parent: number | null, depth: number) => {
      for (const comment of byParent.get(parent) ?? []) {
        const node = box(pane, depth > 0 ? 'bb-comment reply' : 'bb-comment');
        const meta = box(node, 'bb-row bb-small bb-muted');
        meta.append(el('span', undefined, t('authorTime', { author: comment.user.display_name, time: relativeTime(comment.created_on) })));
        if (comment.anchor) {
          meta.append(el('span', 'bb-mono', `${comment.anchor.path}${comment.anchor.line !== undefined ? `:${comment.anchor.line}` : ''}`));
        }
        if (comment.task) {
          mountBadge(meta, {
            label: comment.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
            tone: comment.taskState === 'RESOLVED' ? 'success' : 'warning',
          });
        } else if (comment.threadResolved) {
          mountBadge(meta, { label: t('taskResolved'), tone: 'success' });
        }
        if (comment.anchor && diffIndex) {
          const context = diffIndex.context(comment.anchor);
          if (context) renderDiffContext(node, context);
        }
        renderBodyText(box(node), comment.content.raw);
        const editRoot = box(node);
        const actions = box(node, 'bb-row');
        mountButton(actions, { label: t('reply'), size: 'xs', variant: 'ghost', onClick: () => setReply(comment.id) });
        if (repo.instance.kind === 'dc' && comment.task && comment.canTransition !== false) {
          mountButton(actions, {
            label: comment.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask'),
            size: 'xs',
            variant: 'outline',
            onClick: () => void changeTask(comment, comment.taskState !== 'RESOLVED'),
          });
        } else if (repo.instance.kind === 'dc' && depth === 0 && comment.canTransition !== false) {
          mountButton(actions, {
            label: comment.threadResolved ? t('reopenTask') : t('resolveTask'),
            size: 'xs',
            variant: 'outline',
            onClick: () => void changeThread(comment, !comment.threadResolved),
          });
        }
        if (comment.user.id === meId) {
          mountButton(actions, { label: t('edit'), size: 'xs', variant: 'ghost', onClick: () => startEdit(comment, editRoot) });
          mountButton(actions, { label: t('deleteComment'), size: 'xs', variant: 'ghost', onClick: () => startDelete(comment, editRoot) });
        }
        draw(comment.id, depth + 1);
      }
    };
    if (comments.length === 0) pane.append(el('div', 'bb-muted', t('noComments')));
    else draw(null, 0);

    replyInfo = box(pane);
    let text = '';
    const field = mountTextField(box(pane), {
      label: t('newComment'),
      value: '',
      multiline: true,
      rows: 3,
      placeholder: t('markdown'),
      onChange: (value) => { text = value; field.update({ value }); },
    });
    const send = mountButton(box(pane, 'bb-row'), {
      label: t('send'),
      size: 'sm',
      onClick: async () => {
        if (!text.trim()) return;
        send.update({ loading: true, disabled: true });
        try {
          if (replyTo === null) await api.comment(repo, pr.id, text.trim());
          else await api.reply(repo, pr.id, replyTo, text.trim());
          await say(host, 'success', t('commentSent'));
          reload();
        } catch (error) {
          send.update({ loading: false, disabled: false });
          await say(host, 'error', describeError(error, { write: true }));
        }
      },
    });
  };

  const drawTasks = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
    mountSpinner(pane, { size: 'sm', label: t('loadingComments') });
    let comments: Comment[];
    let diff: string | null = null;
    const diffPromise = api.diff(repo, pr).then((text) => { diff = text; }, () => null);
    try {
      comments = await api.comments(repo, pr.id);
    } catch (error) {
      clear(pane);
      mountBanner(pane, { tone: 'error', title: t('commentsFailed'), body: describeError(error) });
      return;
    }
    await diffPromise;
    const diffIndex = diff ? createDiffIndex(diff) : null;
    clear(pane);
    const tasks = comments.filter((comment) => comment.task);
    if (tasks.length === 0) {
      pane.append(el('div', 'bb-muted', t('noTasks')));
      return;
    }
    const changeTask = async (comment: Comment) => {
      try {
        await api.setTask(repo, pr, comment, comment.taskState !== 'RESOLVED');
        await say(host, 'success', t('taskUpdated'));
        reload();
      } catch (error) {
        await say(host, 'error', describeError(error, { write: true }));
      }
    };
    const ordered = [...tasks].sort((a, b) => (a.taskState === 'RESOLVED' ? 1 : 0) - (b.taskState === 'RESOLVED' ? 1 : 0));
    for (const task of ordered) {
      const card = box(pane, 'bb-card bb-stack');
      const meta = box(card, 'bb-row bb-small bb-muted');
      meta.append(el('span', undefined, t('authorTime', { author: task.user.display_name, time: relativeTime(task.created_on) })));
      if (task.anchor) {
        meta.append(el('span', 'bb-mono', `${task.anchor.path}${task.anchor.line !== undefined ? `:${task.anchor.line}` : ''}`));
      }
      mountBadge(meta, {
        label: task.taskState === 'RESOLVED' ? t('taskResolved') : t('taskOpen'),
        tone: task.taskState === 'RESOLVED' ? 'success' : 'warning',
      });
      if (task.anchor && diffIndex) {
        const context = diffIndex.context(task.anchor);
        if (context) renderDiffContext(card, context);
      }
      renderBodyText(box(card), task.content.raw);
      if (repo.instance.kind === 'dc' && task.canTransition !== false) {
        mountButton(box(card, 'bb-row'), {
          label: task.taskState === 'RESOLVED' ? t('reopenTask') : t('resolveTask'),
          size: 'xs',
          variant: 'outline',
          onClick: () => void changeTask(task),
        });
      }
    }
  };

  const drawReviewers = async (pane: HTMLElement, repo: Repo, pr: PullRequest, reload: () => void) => {
    const chosen = new Map<string, string>(pr.reviewers.map((user) => [user.id, user.display_name]));
    const stateOf = (id: string) => {
      const participant = pr.participants.find((entry) => entry.user.id === id);
      if (participant?.approved) return { label: t('listApproved'), tone: 'success' as const };
      if (participant?.state === 'changes_requested') return { label: t('listChanges'), tone: 'warning' as const };
      return null;
    };
    const listRoot = box(pane, 'bb-stack');
    const addRoot = box(pane);
    const saveRoot = box(pane, 'bb-row');
    let members: User[] = [];
    let reviewTimer: ReturnType<typeof setTimeout> | undefined;

    const drawChosen = () => {
      clear(listRoot);
      if (chosen.size === 0) listRoot.append(el('div', 'bb-muted', t('noReviewers')));
      for (const [id, name] of chosen) {
        const row = box(listRoot, 'bb-row');
        row.append(el('div', 'bb-grow', name));
        const state = stateOf(id);
        if (state) mountBadge(row, state);
        if (pr.state === 'OPEN') mountButton(row, { label: t('remove'), size: 'xs', variant: 'ghost', onClick: () => { chosen.delete(id); drawChosen(); drawAdd(); } });
      }
    };
    /** Data Center has too many users for a client-side list: ask the server. */
    const drawSearch = () => {
      let query = '';
      let results: User[] = [];
      const resultsRoot = box(addRoot, 'bb-stack');
      let field: ReturnType<typeof mountTextField>;
      const search = async (text: string) => {
        try {
          const found = await api.searchUsers(repo, text);
          if (query.trim() !== text) return;
          results = found.filter((user) => user.id !== pr.author.id && !chosen.has(user.id));
          clear(resultsRoot);
          if (results.length === 0) {
            resultsRoot.append(el('div', 'bb-small bb-muted', t('emptySearch')));
            return;
          }
          mountList(resultsRoot, {
            ariaLabel: t('addReviewer'),
            items: results.map((user) => ({ id: user.id, title: user.display_name, subtitle: user.nickname })),
            onSelect: (id) => {
              const user = results.find((entry) => entry.id === id);
              if (!user) return;
              chosen.set(user.id, user.display_name);
              query = '';
              field.update({ value: '' });
              clear(resultsRoot);
              drawChosen();
            },
          });
        } catch (error) {
          clear(resultsRoot);
          mountBanner(resultsRoot, { tone: 'warning', title: t('membersUnavailable'), body: describeError(error) });
        }
      };
      field = mountTextField(addRoot, {
        label: t('addReviewer'),
        value: '',
        placeholder: t('name'),
        onChange: (value) => {
          query = value;
          clearTimeout(reviewTimer);
          const text = value.trim();
          if (text.length < 2) {
            clear(resultsRoot);
            return;
          }
          reviewTimer = setTimeout(() => void search(text), 300);
        },
      });
    };

    const drawAdd = () => {
      clearTimeout(reviewTimer);
      clear(addRoot);
      if (pr.state !== 'OPEN') return;
      if (repo.instance.kind === 'dc') {
        drawSearch();
        return;
      }
      if (members.length === 0) return;
      const options = members
        .filter((user) => user.id !== pr.author.id && !chosen.has(user.id))
        .map((user) => ({ id: user.id, label: user.display_name, hint: user.nickname }));
      if (options.length === 0) return;
      mountSelect(addRoot, {
        value: null,
        placeholder: t('addReviewer'),
        searchable: true,
        searchPlaceholder: t('name'),
        options,
        onChange: (id) => {
          const user = members.find((member) => member.id === id);
          if (user) chosen.set(user.id, user.display_name);
          drawChosen();
          drawAdd();
        },
      });
    };
    drawChosen();
    if (pr.state !== 'OPEN') return;
    const save = mountButton(saveRoot, {
      label: t('saveReviewers'),
      size: 'sm',
      onClick: async () => {
        save.update({ loading: true, disabled: true });
        try {
          await api.updatePullRequest(repo, pr, { reviewers: [...chosen.keys()] });
          await say(host, 'success', t('reviewersUpdated'));
          reload();
        } catch (error) {
          save.update({ loading: false, disabled: false });
          await say(host, 'error', describeError(error, { write: true }));
        }
      },
    });
    if (repo.instance.kind === 'dc') {
      drawAdd();
    } else {
      try {
        members = await api.members(repo);
        drawAdd();
      } catch (error) {
        mountBanner(addRoot, { tone: 'warning', title: t('membersUnavailable'), body: describeError(error) });
      }
    }
  };

  return { show: showDetail };
};
