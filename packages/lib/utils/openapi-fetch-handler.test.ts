import { createOpenApiFetchHandler } from '@documenso/trpc/utils/openapi-fetch-handler';
import { initTRPC } from '@trpc/server';
import type { OpenApiMeta } from 'trpc-to-openapi';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

/**
 * Solid Ten Sign (final31 test, T1): one request with a content type that tRPC does not know
 * ended the Node process through an unhandled rejection inside `trpc-to-openapi`.
 */
const t = initTRPC.meta<OpenApiMeta>().create();

const router = t.router({
  echo: t.procedure
    .meta({ openapi: { method: 'POST', path: '/echo' } })
    .input(z.object({ name: z.string() }))
    .output(z.object({ name: z.string() }))
    .mutation(({ input }) => input),
  read: t.procedure
    .meta({ openapi: { method: 'GET', path: '/read' } })
    .input(z.object({ name: z.string() }))
    .output(z.object({ name: z.string() }))
    .query(({ input }) => input),
});

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

const call = async (path: string, init: RequestInit) => {
  const response = await createOpenApiFetchHandler({
    endpoint: '/api/v2',
    router,
    createContext: async () => ({}),
    req: new Request(`http://localhost/api/v2${path}`, init),
  });

  // Let a stray rejection reach the process before the test looks.
  await new Promise((resolve) => setTimeout(resolve, 20));

  return response;
};

describe('createOpenApiFetchHandler: a request tRPC cannot read does not reject unhandled', () => {
  beforeAll(() => {
    process.on('unhandledRejection', onUnhandled);
  });

  afterAll(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  it('answers a JSON POST', async () => {
    const response = await call('/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'a' });
  });

  it('answers a multipart POST', async () => {
    const body = new FormData();
    body.set('name', 'b');

    const response = await call('/echo', { method: 'POST', body });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'b' });
  });

  it('answers a GET without a content type', async () => {
    const response = await call('/read?name=c', { method: 'GET' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'c' });
  });

  it.each([
    ['application/x-www-form-urlencoded', 'name=x'],
    ['text/plain', 'name=x'],
    ['application/xml', '<a/>'],
  ])('refuses content type %s with 415', async (contentType, body) => {
    const response = await call('/echo', { method: 'POST', headers: { 'content-type': contentType }, body });

    expect(response.status).toBe(415);
    expect((await response.json()).code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('refuses a POST without a content type with 415', async () => {
    const response = await call('/echo', { method: 'POST' });

    expect(response.status).toBe(415);
  });

  it('refuses a broken connectionParams value with 400', async () => {
    const response = await call('/echo?connectionParams=%7Bbroken', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a' }),
    });

    expect(response.status).toBe(400);
  });

  it('refuses the same on a route that does not exist', async () => {
    const response = await call('/nothing', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });

    expect([404, 415]).toContain(response.status);
  });

  it('left no unhandled rejection', () => {
    expect(unhandled).toEqual([]);
  });
});
