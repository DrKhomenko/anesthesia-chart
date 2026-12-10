import type { Table } from 'dexie';
import { db as defaultDb, uuid, type ChartDB, type AuditEntry } from '../db/db';
import { SYNC_TABLES, decideMerge, fromRemote, naturalKey, newer, toRemote, parseCursor, SyncHttpError, errorBrief, type Cursor, type LocalRow, type RemoteRow, type RemoteTable, type SyncStep, type SyncTable } from './core';
import type { SyncClient } from './client';

export interface FailedItem { key: string; step: SyncStep; error: string }
export interface SyncResult { pushed: number; pulled: number; received: number; conflicts: number; failed: FailedItem[]; cursor: Cursor }
const BATCH = 200;
const hasKey = (o: unknown, k: string) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const tableOf = (d: ChartDB, t: SyncTable) => (d as unknown as Record<string, Table<LocalRow, string>>)[t];

/** Сколько записей ждёт отправки (все таблицы синхронизации). */
export async function countPending(d: ChartDB = defaultDb): Promise<number> {
  let n = 0;
  for (const t of SYNC_TABLES) n += await tableOf(d, t).filter(r => r.syncState === 'pending').count();
  return n;
}

/** Поставить в очередь отправки ВСЕ локальные записи (первый вход, смена сервера). Время и версии записей не меняются. */
export async function queueAllForSend(d: ChartDB = defaultDb): Promise<number> {
  let n = 0;
  for (const t of SYNC_TABLES) {
    const tbl = tableOf(d, t);
    await d.transaction('rw', tbl, async () => { n += await tbl.toCollection().modify((r: LocalRow) => { r.syncState = 'pending'; }); });
  }
  return n;
}

/** Отправка пачки. Если сервер отклонил пачку из-за одной плохой записи (HTTP 400/413), делим пополам: хорошие уходят, плохая остаётся в очереди и попадает в failed. */
async function pushChunk(client: SyncClient, t: SyncTable, chunk: LocalRow[], failed: FailedItem[]): Promise<{ sent: LocalRow[]; rejected: Set<string> }> {
  const remote: RemoteRow[] = []; const ok: LocalRow[] = [];
  for (const r of chunk) {
    try { remote.push(toRemote(t, r)); ok.push(r); } catch (e) { failed.push({ key: `${t}:${r.id}`, step: 'push', error: errorBrief(e) }); }
  }
  if (!remote.length) return { sent: [], rejected: new Set() };
  try {
    return { sent: ok, rejected: new Set(await client.push(remote)) };
  } catch (e) {
    const h = e instanceof SyncHttpError ? e : null;
    if (!h || (h.status !== 400 && h.status !== 413 && h.status !== 422)) throw e;
    if (ok.length === 1) { failed.push({ key: `${t}:${ok[0].id}`, step: 'push', error: `HTTP ${h.status}: ${h.message}`.slice(0, 200) }); return { sent: [], rejected: new Set() }; }
    const mid = Math.ceil(ok.length / 2);
    const a = await pushChunk(client, t, ok.slice(0, mid), failed), b = await pushChunk(client, t, ok.slice(mid), failed);
    return { sent: [...a.sent, ...b.sent], rejected: new Set([...a.rejected, ...b.rejected]) };
  }
}

/** Один проход: отправить всё «ждёт отправки», затем забрать новое с сервера. Очередь — это сами записи с syncState = pending. */
export async function syncOnce(client: SyncClient, cursorStr: string | null | undefined, d: ChartDB = defaultDb): Promise<SyncResult> {
  let pushed = 0, pulled = 0, received = 0, conflicts = 0;
  const failed: FailedItem[] = [];
  for (const t of SYNC_TABLES) {
    const pending = await tableOf(d, t).filter(r => r.syncState === 'pending').toArray();
    for (let i = 0; i < pending.length; i += BATCH) {
      const { sent, rejected } = await pushChunk(client, t, pending.slice(i, i + BATCH), failed);
      await d.transaction('rw', tableOf(d, t), async () => {
        for (const r of sent) {
          // Отклонённая сервером (там правка позже) остаётся pending — при заборе станет конфликтом и попадёт в историю.
          if (rejected.has(`${t}:${r.id}`)) continue;
          const cur = await tableOf(d, t).get(r.id);
          // Пока шла отправка, запись могла измениться — тогда она остаётся в очереди.
          if (cur && cur.updatedAt === r.updatedAt && cur.version === r.version) await tableOf(d, t).update(r.id, { syncState: 'synced' } as never);
        }
      });
      pushed += sent.length;
    }
  }
  const cursor = parseCursor(cursorStr);
  for (const rt of ['cases', 'records'] as RemoteTable[]) {
    for (;;) {
      const rows = await client.pull(rt, cursor[rt], 500);
      if (!rows.length) break;
      for (const row of rows) {
        received++;
        if (!(SYNC_TABLES as readonly string[]).includes(row.tbl)) { cursor[rt] = row.server_updated_at ?? cursor[rt]; continue; }
        try {
          const r = await applyRow(d, row);
          if (r.applied) pulled++;
          if (r.conflict) conflicts++;
        } catch (e) {
          failed.push({ key: `${row.tbl}:${row.id}`, step: 'apply', error: errorBrief(e) });
        }
        cursor[rt] = row.server_updated_at ?? cursor[rt];
      }
      if (rows.length < 500) break;
    }
  }
  return { pushed, pulled, received, conflicts, failed, cursor };
}

async function applyRow(d: ChartDB, row: RemoteRow): Promise<{ applied: boolean; conflict: boolean }> {
  const t = row.tbl;
  const tbl = tableOf(d, t);
  return d.transaction('rw', tbl, d.audit, async () => {
    const remote = fromRemote(row);
    let local = await tbl.get(row.id);
    // Справочники (породы, пороги, лимиты, рамки веса) каждое устройство заводит само с разными id. Одинаковые по смыслу — одна запись:
    // побеждает более поздняя, на всех устройствах одинаково. Иначе справочник удвоился бы, а рамка веса (уникальна по виду) не сохранилась бы.
    const nk = naturalKey(t, remote);
    if (nk && !local) {
      const dup = (await tbl.toArray()).find(x => x.id !== row.id && naturalKey(t, x) === nk);
      if (dup) {
        if (newer(remote, dup) < 0) return { applied: false, conflict: false };
        await tbl.delete(dup.id);
        if (dup.syncState === 'pending') {
          const entry: AuditEntry = { id: uuid(), caseId: null, entityType: t, entityId: dup.id, field: '*', oldValue: JSON.stringify(dup), newValue: JSON.stringify(row.data), changedBy: 'синхронизация', changedAt: new Date().toISOString(), deviceId: row.device_id, reason: 'Такая же запись справочника с другого устройства новее — взята она, локальная версия сохранена здесь' };
          await d.audit.add(entry);
        }
        local = undefined;
      }
    }
    const dec = decideMerge(local, remote);
    if (dec === 'insert' || dec === 'apply' || dec === 'applyConflict') {
      // Фото-снимки живут только на своём устройстве — не затираем.
      if (t === 'vitals' && local) { remote.thumbnailMonitor = local.thumbnailMonitor ?? null; remote.thumbnailMachine = local.thumbnailMachine ?? null; }
      // Владелец синхронизируется. Но если в пришедшей записи ключа ownerName нет вовсе (её записал старый клиент или старый сервер 1.1.0
      // вырезал поле), это не «владелец очищен» — свой владелец остаётся. Явное ownerName: '' с другого устройства очищает поле.
      if (t === 'cases' && local && !hasKey(row.data, 'ownerName') && typeof local.ownerName === 'string') remote.ownerName = local.ownerName;
      await tbl.put(remote);
      if (dec === 'applyConflict') {
        const entry: AuditEntry = { id: uuid(), caseId: (row.case_id ?? null), entityType: t, entityId: row.id, field: '*',
          oldValue: JSON.stringify(local), newValue: JSON.stringify(row.data), changedBy: 'синхронизация', changedAt: new Date().toISOString(),
          deviceId: row.device_id, reason: 'Конфликт: на другом устройстве правка позже — взята она, локальная версия сохранена здесь' };
        await d.audit.add(entry);
        return { applied: true, conflict: true };
      }
      return { applied: true, conflict: false };
    }
    if (dec === 'same' && local?.syncState === 'pending') await tbl.update(row.id, { syncState: 'synced' } as never);
    return { applied: false, conflict: false };
  });
}

