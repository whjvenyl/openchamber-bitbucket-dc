import type { DcUser } from '../../src/shared/work-status-mapping.ts';
import { ForwardError, type ForwardInput, type ForwardResult } from './proxy.ts';

export type Forwarder = (input: ForwardInput) => Promise<ForwardResult>;

export type CurrentBitbucketUser = {
  login: string;
  raw: DcUser | null;
};

/** Reads the signed-in login from X-AUSERNAME and the user record when available. */
export const readCurrentUser = async (forward: Forwarder, server: string, token: string): Promise<CurrentBitbucketUser> => {
  const properties = await forward({
    server,
    token,
    method: 'GET',
    path: '/rest/api/1.0/application-properties',
    accept: 'application/json',
  });
  const login = properties.headers?.['x-ausername'];
  if (!login) throw new ForwardError('Could not read the signed-in Bitbucket user. Check the HTTP access token.', 'NO_USER', 401);
  let raw: DcUser | null = null;
  try {
    const answer = await forward({
      server,
      token,
      method: 'GET',
      path: `/rest/api/1.0/users/${encodeURIComponent(login)}`,
      accept: 'application/json',
    });
    if (answer.status >= 200 && answer.status < 300) {
      const parsed: unknown = JSON.parse(answer.body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as DcUser;
    }
  } catch {
    // fall back to the login from X-AUSERNAME
  }
  return { login, raw };
};
