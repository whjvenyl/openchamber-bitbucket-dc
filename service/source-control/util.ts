import type { DcUser, Input } from './types.ts';

export const text = (input: Input, key: string): string => {
  const value = input[key];
  return String(value) === value ? value : '';
};

export const integer = (input: Input, key: string): number => {
  const value = input[key];
  return Number.isSafeInteger(value) ? Number(value) : 0;
};

export const objectOf = (input: Input, key: string): Input => {
  const value = input[key];
  return Object(value) === value && !Array.isArray(value) && value !== null ? Object(value) : {};
};

export const selectorOf = (input: Input, key: string): { owner: string; name: string } | undefined => {
  const value = input[key];
  if (Object(value) !== value || Array.isArray(value) || value === null) return undefined;
  const object: Input = Object(value);
  const owner = text(object, 'owner');
  const name = text(object, 'name') || text(object, 'repo');
  return owner && name ? { owner, name } : undefined;
};

export const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const normalizeOwner = (owner: string) => (owner.startsWith('~') ? owner : owner.toUpperCase());

export const isoTime = (value?: number): string | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

export const httpUrl = (value?: string): string | undefined => {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
};

export const userKeyOf = (user: DcUser) => String(user.id ?? user.name ?? user.slug ?? '').toLowerCase();

const restPrefixFor = (module: string, owner: string, slug: string) => {
  const project = owner.startsWith('~') ? `/users/${encodeURIComponent(owner.slice(1))}` : `/projects/${encodeURIComponent(owner.toUpperCase())}`;
  return `/rest/${module}${project}/repos/${encodeURIComponent(slug)}`;
};

export const restPrefix = (owner: string, slug: string) => restPrefixFor('api/1.0', owner, slug);

export const gitRestPrefix = (owner: string, slug: string) => restPrefixFor('git/latest', owner, slug);

export const webPath = (owner: string, slug: string) => {
  const project = owner.startsWith('~') ? `/users/${encodeURIComponent(owner.slice(1))}` : `/projects/${encodeURIComponent(owner.toUpperCase())}`;
  return `${project}/repos/${encodeURIComponent(slug)}`;
};
