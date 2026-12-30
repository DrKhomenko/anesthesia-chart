import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChartDB, newCase } from '../db/db';
import { syncOnce } from './engine';
import { icuClient, type SyncClient } from './client';
import { toRemote } from './core';

// Настоящий сервер icu-sync 1.5.2 (7b98205) в памяти, вымышленные данные.
const SRV = '/workspace/icu-sync-server/src/';
const NOW = Date.parse('2026-12-30T18:00:00.000Z'), H = 3600000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
let now = NOW;
let store: any, server: any, base = '';
beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { openStore } = await import(SRV + 'db.js');
  const { createApp } = await import(SRV + 'app.js');
  store = openStore(':memory:');
  server = createApp({ store, auth: { checkAccess: () => true }, limiter: null, log: () => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
afterAll(() => { server.closeAllConnections(); server.close(); store.close(); vi.restoreAllMocks(); });

async function putCase(d: ChartDB, id: string, updatedAt: string, extra: Record<string, unknown> = {}) {
  const c = { ...newCase(), id, patientName: 'Кличка-тест', deviceId: 'ipad', updatedAt, version: 1, syncState: 'pending', ...extra };
  await d.cases.put(c as never);
  return c;
}

describe('icu-sync 1.5.2: ответ push с results', () => {
  it('сценарий Тестировщика: A из будущего, затем удаление B с другого устройства, 10 повторов A — на iPad удаление B', async () => {
    now = NOW;
    const d = new ChartDB('skew-anes-1');
    const A = await putCase(d, 'case-skew-1', at(2 * H));
    const client = icuClient(base, 'test');
    let cur = await syncOnce(client, null, d);
    // Другое устройство удаляет запись через секунду.
    now = NOW + 1000;
    store.anesthesia.push([{ tbl: 'cases', id: A.id, data: { id: A.id, patientName: 'Кличка-тест' }, updated_at: at(1000), version: 2, device_id: 'other', deleted_at: at(1000) }]);
    // iPad повторяет A 10 раз (запись снова в очереди) и синхронизируется.
    for (let i = 0; i < 10; i++) {
      now = NOW + 2000 + i * 1000;
      await d.cases.update(A.id, { syncState: 'pending' } as never);
      cur = await syncOnce(client, JSON.stringify(cur.cursor), d);
    }
    const local = (await d.cases.get(A.id))!;
    expect(local.deletedAt).toBe(at(1000));
  });

  it('stored со сдвигом: исходное updatedAt остаётся, серверное время хранится отдельно, повтор уходит с исходным временем', async () => {
    now = NOW + 100000;
    const d = new ChartDB('skew-anes-2');
    const A = await putCase(d, 'case-skew-2', at(100000 + 2 * H));
    const client = icuClient(base, 'test');
    const sent: string[] = [];
    const spy: SyncClient = { push: rows => { sent.push(...rows.map(r => r.updated_at)); return client.push(rows); }, pull: (t, s, l) => client.pull(t, s, l) };
    await syncOnce(spy, null, d);
    const local = (await d.cases.get(A.id))! as never as Record<string, unknown>;
    expect(local.updatedAt).toBe(A.updatedAt);
    expect(local.syncState).toBe('synced');
    expect(local.serverUpdatedAt).toBe(at(100000));
    await d.cases.update(A.id, { syncState: 'pending' } as never);
    await syncOnce(spy, null, d);
    expect(sent).toEqual([A.updatedAt, A.updatedAt]);
    expect(((await d.cases.get(A.id))! as never as Record<string, unknown>).updatedAt).toBe(A.updatedAt);
  });

  it('свежая локальная правка после отправки не теряется при rejected/duplicate', async () => {
    now = NOW + 200000;
    const d = new ChartDB('skew-anes-3');
    const A = await putCase(d, 'case-skew-3', at(200000 + 2 * H));
    const client = icuClient(base, 'test');
    await syncOnce(client, null, d);
    now = NOW + 201000;
    store.anesthesia.push([{ tbl: 'cases', id: A.id, data: { id: A.id, patientName: 'B' }, updated_at: at(201000), version: 2, device_id: 'other', deleted_at: null }]);
    // Пока идёт отправка повтора, врач правит запись.
    const slow: SyncClient = { push: async rows => { const r = await client.push(rows); await d.cases.update(A.id, { patientName: 'свежая правка', updatedAt: at(200000 + 3 * H), version: 3, syncState: 'pending' } as never); return r; }, pull: (t, s, l) => client.pull(t, s, l) };
    await d.cases.update(A.id, { syncState: 'pending' } as never);
    await syncOnce(slow, null, d);
    const local = (await d.cases.get(A.id))! as never as Record<string, unknown>;
    expect(local.patientName).toBe('свежая правка');
  });

  it('старый сервер 1.5.1 без results: поведение прежнее', async () => {
    const d = new ChartDB('skew-anes-4');
    const A = await putCase(d, 'case-skew-4', at(0));
    const old: SyncClient = { push: async () => [], pull: async () => [] };
    await syncOnce(old, null, d);
    const local = (await d.cases.get(A.id))! as never as Record<string, unknown>;
    expect(local.syncState).toBe('synced');
    expect(local.updatedAt).toBe(A.updatedAt);
    expect(local.serverUpdatedAt).toBeUndefined();
    expect(toRemote('cases', local as never).data.serverUpdatedAt).toBeUndefined();
  });
});

