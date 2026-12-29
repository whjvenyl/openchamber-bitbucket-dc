import { describe, expect, test } from 'bun:test';
import type { IncomingHttpHeaders } from 'node:http';

import { fetchImage, type BinaryAnswer, type BinaryRequester } from './images.ts';
import { ForwardError } from './proxy.ts';

const server = 'https://example.com/bitbucket';
const answer = (status: number, headers: Record<string, string>, body: Buffer | string = ''): BinaryAnswer => ({
  status,
  headers: headers as IncomingHttpHeaders,
  body: Buffer.isBuffer(body) ? body : Buffer.from(body),
});

const failure = async (promise: Promise<unknown>): Promise<ForwardError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ForwardError) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
};

const redirect = (location: string, status = 302): BinaryAnswer => answer(status, { location });

describe('image proxy', () => {
  test('fetches an image from the configured server and returns a data URL', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const binary: BinaryRequester = async (url, headers) => {
      calls.push({ url: url.href, headers });
      return answer(200, { 'content-type': 'image/png; charset=binary' }, 'png');
    };
    expect(await fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/raw/image.png' }, { binary })).toEqual({
      dataUrl: 'data:image/png;base64,cG5n',
    });
    expect(calls).toEqual([{
      url: 'https://example.com/bitbucket/raw/image.png',
      headers: {
        accept: 'image/*,*/*;q=0.8',
        'user-agent': 'Mozilla/5.0 (compatible; OpenChamber Bitbucket Data Center)',
        authorization: 'Bearer tok',
      },
    }]);
  });

  test('rejects credentials, other origins, paths outside the context and oversized URLs', async () => {
    const binary: BinaryRequester = async () => answer(200, { 'content-type': 'image/png' }, 'png');
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://user:pw@example.com/bitbucket/a.png' }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://other.example.com/bitbucket/a.png' }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/other/a.png' }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket2/a.png' }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
    expect(await failure(fetchImage({ server, token: 'tok', url: `https://example.com/bitbucket/${'a'.repeat(5000)}` }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'not-a-url' }, { binary }))).toMatchObject({ code: 'BAD_IMAGE_URL', status: 400 });
  });

  test('follows same-origin redirects and keeps the token for them', async () => {
    const seen: string[] = [];
    const binary: BinaryRequester = async (url, headers) => {
      seen.push(`${url.href} ${headers.authorization}`);
      if (url.pathname.endsWith('/one.png')) return redirect('/bitbucket/two.png');
      return answer(200, { 'content-type': 'image/jpeg' }, 'jpg');
    };
    expect(await fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/one.png' }, { binary })).toEqual({
      dataUrl: 'data:image/jpeg;base64,anBn',
    });
    expect(seen).toEqual([
      'https://example.com/bitbucket/one.png Bearer tok',
      'https://example.com/bitbucket/two.png Bearer tok',
    ]);
  });

  test('rejects unsafe redirects, missing locations, loops and too many redirects', async () => {
    const offOrigin: BinaryRequester = async () => redirect('https://evil.example.com/image.png');
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a.png' }, { binary: offOrigin }))).toMatchObject({ code: 'BAD_IMAGE_URL' });
    const offPath: BinaryRequester = async () => redirect('/other/a.png');
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a.png' }, { binary: offPath }))).toMatchObject({ code: 'BAD_IMAGE_URL' });
    const noLocation: BinaryRequester = async () => answer(302, {});
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a.png' }, { binary: noLocation }))).toMatchObject({ code: 'IMAGE_FAILED' });
    const loop: BinaryRequester = async (url) => redirect(url.href);
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a.png' }, { binary: loop }))).toMatchObject({ message: 'The image URL redirects in a loop.' });
    let hop = 0;
    const tooMany: BinaryRequester = async () => redirect(`https://example.com/bitbucket/${++hop}.png`);
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/0.png' }, { binary: tooMany }))).toMatchObject({ message: 'The image redirected too many times.' });
  });

  test('rejects non-image, empty, failed and oversized answers', async () => {
    const binary = (response: BinaryAnswer): BinaryRequester => async () => response;
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a' }, { binary: binary(answer(200, { 'content-type': 'text/html' }, 'html')) }))).toMatchObject({ code: 'NOT_IMAGE', status: 415 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a' }, { binary: binary(answer(200, { 'content-type': 'image/png' }, '')) }))).toMatchObject({ code: 'IMAGE_FAILED', status: 502 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a' }, { binary: binary(answer(500, { 'content-type': 'image/png' }, 'x')) }))).toMatchObject({ code: 'IMAGE_FAILED', status: 502 });
    expect(await failure(fetchImage({ server, token: 'tok', url: 'https://example.com/bitbucket/a' }, { binary: binary(answer(200, { 'content-type': 'image/png' }, Buffer.alloc(2_000_001))) }))).toMatchObject({ code: 'IMAGE_TOO_LARGE', status: 413 });
  });
});
