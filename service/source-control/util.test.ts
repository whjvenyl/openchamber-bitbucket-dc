import { describe, expect, test } from 'bun:test';

import {
  decode,
  gitRestPrefix,
  httpUrl,
  integer,
  isoTime,
  normalizeOwner,
  objectOf,
  restPrefix,
  selectorOf,
  text,
  userKeyOf,
  webPath,
} from './util.ts';

describe('provider helpers', () => {
  test('reads text, integers and objects without coercing wrong types', () => {
    expect(text({ a: ' hello ', b: 2, c: null }, 'a')).toBe(' hello ');
    expect(text({ a: 2 }, 'a')).toBe('');
    expect(text({}, 'missing')).toBe('');
    expect(integer({ a: 3, b: 2.5, c: '4', d: Number.MAX_SAFE_INTEGER + 1 }, 'a')).toBe(3);
    expect(integer({ b: 2.5 }, 'b')).toBe(0);
    expect(integer({ c: '4' }, 'c')).toBe(0);
    expect(integer({ d: Number.MAX_SAFE_INTEGER + 1 }, 'd')).toBe(0);
    expect(integer({}, 'missing')).toBe(0);
    expect(objectOf({ a: { x: 1 }, b: [1], c: null }, 'a')).toEqual({ x: 1 });
    expect(objectOf({ b: [1] }, 'b')).toEqual({});
    expect(objectOf({ c: null }, 'c')).toEqual({});
  });

  test('reads repository selectors with name or repo fallback', () => {
    expect(selectorOf({ project: { owner: 'PROJ', name: 'repo' } }, 'project')).toEqual({ owner: 'PROJ', name: 'repo' });
    expect(selectorOf({ project: { owner: 'PROJ', repo: 'repo' } }, 'project')).toEqual({ owner: 'PROJ', name: 'repo' });
    expect(selectorOf({ project: { owner: 'PROJ' } }, 'project')).toBeUndefined();
    expect(selectorOf({ project: null }, 'project')).toBeUndefined();
    expect(selectorOf({ project: ['PROJ', 'repo'] }, 'project')).toBeUndefined();
    expect(selectorOf({}, 'project')).toBeUndefined();
  });

  test('decodes safely, normalizes owners, dates and http URLs', () => {
    expect(decode('a%20b')).toBe('a b');
    expect(decode('%E0%A4%A')).toBe('%E0%A4%A');
    expect(normalizeOwner('proj')).toBe('PROJ');
    expect(normalizeOwner('~jdoe')).toBe('~jdoe');
    expect(isoTime(0)).toBeUndefined();
    expect(isoTime(-1)).toBeUndefined();
    expect(isoTime(Number.NaN)).toBeUndefined();
    expect(isoTime(Date.parse('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(httpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(httpUrl('http://example.com/a')).toBe('http://example.com/a');
    expect(httpUrl('javascript:alert(1)')).toBeUndefined();
    expect(httpUrl('not a url')).toBeUndefined();
    expect(httpUrl(undefined)).toBeUndefined();
  });

  test('keys users and builds REST and web paths', () => {
    expect(userKeyOf({ id: 7, name: 'Mona' })).toBe('7');
    expect(userKeyOf({ name: 'Mona', slug: 'mona' })).toBe('mona');
    expect(userKeyOf({ slug: 'mona' })).toBe('mona');
    expect(userKeyOf({ displayName: 'Mona' })).toBe('');
    expect(restPrefix('proj', 'my repo')).toBe('/rest/api/1.0/projects/PROJ/repos/my%20repo');
    expect(restPrefix('~jdoe', 'repo')).toBe('/rest/api/1.0/users/jdoe/repos/repo');
    expect(gitRestPrefix('proj', 'my repo')).toBe('/rest/git/latest/projects/PROJ/repos/my%20repo');
    expect(gitRestPrefix('~jdoe', 'repo')).toBe('/rest/git/latest/users/jdoe/repos/repo');
    expect(webPath('proj', 'my repo')).toBe('/projects/PROJ/repos/my%20repo');
    expect(webPath('~jdoe', 'repo')).toBe('/users/jdoe/repos/repo');
  });
});
