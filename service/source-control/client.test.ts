import { describe, expect, test } from 'bun:test';

import { createApi, type Forge } from './client.ts';
import type { Call } from './types.ts';

const instance = 'https://bitbucket.example.com';
const call: Call = {
  session: { instance, handle: 'handle', user: { id: 7, login: 'mona' } },
  identity: { provider: 'ext-bitbucket', instance },
};

const setup = (retryReads?: boolean) => {
  const requests: string[] = [];
  const forge: Forge = {
    request: async (_handle, request) => {
      requests.push(`${request.method} ${request.path}`);
      return { status: 503, headers: { 'retry-after': '0' }, body: '{"message":"busy"}' };
    },
  };
  const api = createApi(call, forge, retryReads === undefined ? {} : { retryReads });
  return { api, requests };
};

describe('source-control API transport', () => {
  test('retryReads false disables the provider GET retry layer', async () => {
    const off = setup(false);
    await expect(off.api.request('GET', '/rest/api/1.0/users')).rejects.toMatchObject({ status: 503, message: 'busy' });
    expect(off.requests).toEqual(['GET /rest/api/1.0/users']);

    const on = setup();
    await expect(on.api.request('GET', '/rest/api/1.0/users')).rejects.toMatchObject({ status: 503, message: 'busy' });
    expect(on.requests).toEqual(Array(3).fill('GET /rest/api/1.0/users'));
  });
});
