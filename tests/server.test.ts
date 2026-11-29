import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/src/app.ts';
import { PLANS, Store } from '../server/src/db.ts';

const translate = vi.fn(async (req: any) => req.items.map((i: any) => `vi:${i.text}`));
const store = new Store(':memory:');
const app = createApp({ store, adminToken: 'admin', llm: { baseUrl: 'x', apiKey: 'k', model: 'm' }, translate });
let base = '';

beforeAll(async () => {
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterAll(() => app.close());

const call = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
  }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

describe('server', () => {
  it('admin tạo license, client dịch, có cache và tính hạn mức', async () => {
    expect((await call('/admin/licenses', { method: 'POST', body: '{}', token: 'bad' })).status).toBe(401);
    const created = await call('/admin/licenses', { method: 'POST', token: 'admin', body: JSON.stringify({ name: 'Sơn', plan: 'free' }) });
    expect(created.status).toBe(201);
    const key = created.body.key as string;
    expect(key).toMatch(/^vs_live_/);

    expect((await call('/v1/translate', { method: 'POST', body: '{}' })).status).toBe(401);

    const body = JSON.stringify({ items: [{ text: 'Hello', dur: 1 }], sourceLang: 'en', targetLang: 'vi', context: [] });
    const r1 = await call('/v1/translate', { method: 'POST', token: key, body });
    expect(r1.status).toBe(200);
    expect(r1.body.translations).toEqual(['vi:Hello']);
    expect(r1.body.usage.used).toBe(5);

    const r2 = await call('/v1/translate', { method: 'POST', token: key, body });
    expect(r2.body.cached).toBe(true);
    expect(translate).toHaveBeenCalledTimes(1);

    const me = await call('/v1/me', { token: key });
    expect(me.body).toMatchObject({ name: 'Sơn', usage: { plan: 'free', used: 5, limit: PLANS.free!.monthlyChars } });
  });

  it('chặn khi vượt hạn mức và khi license bị khóa', async () => {
    const { key, license } = store.createLicense('t', 'free');
    store.addUsage(license.id, PLANS.free!.monthlyChars);
    const body = JSON.stringify({ items: [{ text: 'Something new', dur: 1 }], targetLang: 'vi' });
    expect((await call('/v1/translate', { method: 'POST', token: key, body })).status).toBe(402);
    await call(`/admin/licenses/${license.id}`, { method: 'PATCH', token: 'admin', body: JSON.stringify({ active: false }) });
    expect((await call('/v1/me', { token: key })).status).toBe(403);
  });
});
