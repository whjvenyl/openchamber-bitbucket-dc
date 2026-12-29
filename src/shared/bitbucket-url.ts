// Pure Bitbucket Data Center URL parsing shared by the guest client and the
// host service. Keep this module free of DOM, HostClient and i18n imports.

export type BitbucketRepoTarget = { owner: string; slug: string };
export type BitbucketStoredRepoTarget = BitbucketRepoTarget & { origin?: string };

const dcHost = (origin: string): string => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const dcOwner = (owner: string) => (owner.startsWith('~') ? owner : owner.toUpperCase());

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const cleanSlug = (slug: string) => decode(slug).replace(/\.git$/i, '');

const repoFromParts = (host: string, rawParts: string[], dcOrigin?: string): BitbucketRepoTarget | null => {
  let parts = rawParts;
  if (dcOrigin && host === dcHost(dcOrigin)) {
    try {
      const base = new URL(dcOrigin).pathname.split('/').filter(Boolean);
      if (base.length > 0 && base.every((segment, index) => parts[index] === segment)) parts = parts.slice(base.length);
    } catch {
      // the settings validator rejects a bad origin before this
    }
  }
  if (parts[0]?.toLowerCase() === 'scm') parts = parts.slice(1);
  if (!dcOrigin || host !== dcHost(dcOrigin) || parts.length !== 2) return null;
  const [owner, slug] = parts as [string, string];
  if (!owner || !slug) return null;
  return { owner: dcOwner(owner), slug: cleanSlug(slug) };
};

const repoFromUrl = (value: string, dcOrigin?: string): BitbucketRepoTarget | null => {
  try {
    const url = new URL(value.trim());
    return repoFromParts(url.hostname.toLowerCase(), url.pathname.split('/').filter(Boolean), dcOrigin);
  } catch {
    return null;
  }
};

/** A Data Center remote on the configured host, such as `ssh://git@host:7999/PROJECT/repo.git`. */
export const parseBitbucketRemote = (url: string, dcOrigin?: string): BitbucketRepoTarget | null => {
  if (!dcOrigin) return null;
  const text = url.trim();
  if (!text) return null;
  if (/^[a-z+]+:\/\//i.test(text)) return repoFromUrl(text, dcOrigin);
  const match = /^(?:[^@/\s]+@)?([^/:\s]+):(.+)$/.exec(text);
  if (!match?.[1] || !match[2]) return null;
  return repoFromParts(match[1].toLowerCase(), match[2].replace(/\\/g, '/').split('/').filter(Boolean), dcOrigin);
};

/** A repository typed by hand: `PROJECT/repo` or a full Data Center clone URL. */
export const parseBitbucketRepoInput = (value: string, dcOrigin?: string): BitbucketRepoTarget | null => {
  if (!dcOrigin) return null;
  const text = value.trim();
  if (!text) return null;
  if (/^[a-z+]+:\/\//i.test(text)) return repoFromUrl(text, dcOrigin);
  if (/^[^/\s]+@[^/:\s]+:/.test(text)) return parseBitbucketRemote(text, dcOrigin);
  const parts = text.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length >= 3 && /[.:]/.test(parts[0]!)) {
    const rest = parts.slice(1);
    if (rest[0]?.toLowerCase() === 'scm') rest.shift();
    return repoFromParts(parts[0]!.replace(/:\d+$/, '').toLowerCase(), rest, dcOrigin);
  }
  if (parts.length !== 2) return null;
  const [owner, slug] = parts as [string, string];
  if (!owner || !slug) return null;
  return { owner: dcOwner(owner), slug: cleanSlug(slug) };
};

export const serializeBitbucketRepo = (target: { origin: string; owner: string; slug: string }) =>
  JSON.stringify({ k: 'dc', o: target.origin, w: target.owner, s: target.slug });

export const parseStoredBitbucketRepo = (value: string, dcOrigin?: string): BitbucketStoredRepoTarget | null => {
  try {
    const data = JSON.parse(value) as { k?: string; o?: string; w?: string; s?: string };
    if (data.k === 'dc' && data.w && data.s) {
      return { origin: data.o ?? dcOrigin ?? '', owner: data.w, slug: data.s };
    }
  } catch {
    // older entries are plain text
  }
  return parseBitbucketRepoInput(value, dcOrigin);
};
