import { normalizeBitbucketDiff, parseBitbucketDiff } from '../../src/shared/bitbucket-diff.ts';
import type { MappedFile } from './types.ts';

export const normalizeDiff = normalizeBitbucketDiff;

export type DiffLineType = 'ADDED' | 'REMOVED' | 'CONTEXT';

/** Map a side and file line number to the Bitbucket comment anchor line type. */
export const diffLineTypes = (diff: string): Map<string, DiffLineType> => {
  const types = new Map<string, DiffLineType>();
  for (const { file } of splitDiff(normalizeDiff(diff)).values()) {
    let oldLine = 0;
    let newLine = 0;
    for (const row of (file.patch ?? '').split('\n')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        continue;
      }
      if ((oldLine === 0 && newLine === 0) || row.startsWith('\\')) continue;
      if (row.startsWith('+')) {
        types.set(`${file.path}|new|${newLine}`, 'ADDED');
        newLine += 1;
      } else if (row.startsWith('-')) {
        types.set(`${file.path}|old|${oldLine}`, 'REMOVED');
        oldLine += 1;
      } else if (row.startsWith(' ')) {
        types.set(`${file.path}|new|${newLine}`, 'CONTEXT');
        types.set(`${file.path}|old|${oldLine}`, 'CONTEXT');
        oldLine += 1;
        newLine += 1;
      }
    }
  }
  return types;
};

export const splitDiff = (diff: string): Map<string, { file: MappedFile; patch: string }> => {
  const parts = new Map<string, { file: MappedFile; patch: string }>();
  for (const parsed of parseBitbucketDiff(diff)) {
    const status: MappedFile['status'] = parsed.status === 'deleted' ? 'removed' : parsed.status === 'binary' ? 'modified' : parsed.status;
    const file: MappedFile = {
      path: parsed.path,
      status,
      additions: parsed.additions,
      deletions: parsed.deletions,
      changes: parsed.additions + parsed.deletions,
      patch: parsed.patch,
    };
    parts.set(file.path, { file, patch: parsed.patch });
  }
  return parts;
};
