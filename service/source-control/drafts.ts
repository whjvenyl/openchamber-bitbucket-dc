import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { CallError } from './errors.ts';
import type { Call, Project } from './types.ts';

export type DraftSide = 'old' | 'new';
export type DraftComment = {
  id: string;
  path: string;
  side: DraftSide;
  line: number | null;
  startLine: number | null;
  body: string;
  author: string | null;
};
export type ReviewDraft = {
  id: string;
  body: string;
  comments: DraftComment[];
  headSha: string;
  updatedAt: number;
};
export type NewDraftComment = {
  path: string;
  side: DraftSide;
  line: number | null;
  startLine: number | null;
  body: string;
  author: string | null;
  headSha: string;
};

export type DraftStore = {
  get(key: string): ReviewDraft | null;
  addComment(key: string, comment: NewDraftComment): DraftComment;
  updateComment(key: string, commentId: string, body: string): boolean;
  deleteComment(key: string, commentId: string): boolean;
  discard(key: string): void;
};

export const reviewDraftKey = (call: Call, project: Pick<Project, 'owner' | 'name'>, number: number): string => {
  const login = call.session.user?.login;
  if (!login) throw new CallError('A review needs a signed-in account', 401);
  return [
    'review',
    call.identity.provider,
    call.session.instance,
    login.toLowerCase(),
    project.owner.toUpperCase(),
    project.name.toLowerCase(),
    String(number),
  ].join('|');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const storedComment = (value: unknown): DraftComment | null => {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' && value.id ? value.id : '';
  const path = typeof value.path === 'string' && value.path ? value.path : '';
  const side = value.side === 'old' || value.side === 'new' ? value.side : null;
  const line = value.line === null || (typeof value.line === 'number' && Number.isSafeInteger(value.line) && value.line > 0)
    ? value.line
    : undefined;
  const startLine = value.startLine === null || (typeof value.startLine === 'number' && Number.isSafeInteger(value.startLine) && value.startLine > 0)
    ? value.startLine
    : undefined;
  const body = typeof value.body === 'string' ? value.body : null;
  const author = value.author === null || typeof value.author === 'string' ? value.author : undefined;
  if (!id || !path || !side || line === undefined || startLine === undefined || body === null || author === undefined) return null;
  return { id, path, side, line, startLine, body, author };
};

const storedDraft = (value: unknown): ReviewDraft | null => {
  if (!isRecord(value) || !Array.isArray(value.comments)) return null;
  const comments = value.comments.map(storedComment).filter((comment): comment is DraftComment => comment !== null);
  return {
    id: typeof value.id === 'string' && value.id ? value.id : 'draft',
    body: typeof value.body === 'string' ? value.body : '',
    comments,
    headSha: typeof value.headSha === 'string' ? value.headSha : '',
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
  };
};

export const createDraftStore = (dataDir: string): DraftStore => {
  const directory = dataDir.trim();
  const file = directory ? join(directory, 'review-drafts.json') : '';
  const memory = new Map<string, ReviewDraft>();

  const readAll = (): Record<string, unknown> => {
    if (!file) return Object.fromEntries(memory);
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!isRecord(parsed)) return {};
      return parsed;
    } catch {
      return {};
    }
  };

  const writeAll = (all: Record<string, unknown>) => {
    if (!file) {
      memory.clear();
      for (const [key, draft] of Object.entries(all)) {
        const stored = storedDraft(draft);
        if (stored) memory.set(key, stored);
      }
      return;
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(all), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, file);
    chmodSync(file, 0o600);
  };

  const draftOf = (all: Record<string, unknown>, key: string): ReviewDraft | null => storedDraft(all[key]);

  const get = (key: string): ReviewDraft | null => draftOf(readAll(), key);

  return {
    get,
    addComment: (key, input) => {
      const all = readAll();
      const draft: ReviewDraft = draftOf(all, key) ?? {
        id: `draft-${randomUUID()}`,
        body: '',
        comments: [],
        headSha: input.headSha,
        updatedAt: Date.now(),
      };
      const comment: DraftComment = {
        id: `comment-${randomUUID()}`,
        path: input.path,
        side: input.side,
        line: input.line,
        startLine: input.startLine,
        body: input.body,
        author: input.author,
      };
      draft.comments.push(comment);
      draft.headSha = input.headSha;
      draft.updatedAt = Date.now();
      all[key] = draft;
      writeAll(all);
      return comment;
    },
    updateComment: (key, commentId, body) => {
      const all = readAll();
      const draft = draftOf(all, key);
      const comment = draft?.comments.find((entry) => entry.id === commentId);
      if (!draft || !comment) return false;
      comment.body = body;
      draft.updatedAt = Date.now();
      all[key] = draft;
      writeAll(all);
      return true;
    },
    deleteComment: (key, commentId) => {
      const all = readAll();
      const draft = draftOf(all, key);
      if (!draft) return false;
      const index = draft.comments.findIndex((entry) => entry.id === commentId);
      if (index < 0) return false;
      draft.comments.splice(index, 1);
      if (draft.comments.length === 0) delete all[key];
      else {
        draft.updatedAt = Date.now();
        all[key] = draft;
      }
      writeAll(all);
      return true;
    },
    discard: (key) => {
      const all = readAll();
      if (!Object.hasOwn(all, key)) return;
      delete all[key];
      writeAll(all);
    },
  };
};
