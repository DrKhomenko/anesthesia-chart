// Мост «наркозная карта ↔ лист ОРИТ» через сервер клиники. Только добавление событий kind:'anesthesia' в таблицу events ОРИТ; схема сервера не меняется.
// Отправка идёт только после явного действия врача в карте (отмечено время индукции/конца) и только если на этом устройстве включена синхронизация.
import { db as defaultDb, deviceId, type ChartDB, type CaseRec } from '../db/db';
import { cancelledLinks, desiredKey, desiredOf, icuEventRow, needsIcuSend, planFromRow, PLAN_WINDOW_MS, type IcuPlan } from '../core/icuLink';
import { icuPullIcuRows, icuPushIcuRows, type IcuServerRow } from './client';

export interface BridgeOps { push(rows: IcuServerRow[]): Promise<void>; pull(since: string, afterId: string | null, limit: number): Promise<IcuServerRow[]> }
export const realOps = (url: string, token: string): BridgeOps => ({ push: rows => icuPushIcuRows(url, token, rows), pull: (s, a, l) => icuPullIcuRows(url, token, s, a, l) });

const SENT = (caseId: string) => `anes.icuSent.${caseId}`;
const ls = (): Storage | null => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
/** Запасная память на время сеанса, если localStorage недоступен: без неё карта слала бы одно и то же каждую минуту. */
const mem = new Map<string, string>();
export const getSent = (caseId: string): string | null => { try { return ls()?.getItem(SENT(caseId)) ?? mem.get(caseId) ?? null; } catch { return mem.get(caseId) ?? null; } };
const setSent = (caseId: string, key: string) => { mem.set(caseId, key); try { ls()?.setItem(SENT(caseId), key); } catch { /* память переполнена — отправим повторно, id детерминированный */ } };
/** Только для тестов. */
export const resetSentMemory = () => mem.clear();

/** Что ждёт отправки в ОРИТ: карты со связью, у которых отмеченное время/процедура отличаются от отправленного. */
export async function pendingIcu(database: ChartDB = defaultDb): Promise<CaseRec[]> {
  const cases = await database.cases.filter(c => !!c.icuLink).toArray();
  return cases.filter(c => needsIcuSend(desiredOf(c), getSent(c.id)));
}
/** Отправить ждущие состояния в ОРИТ. Ошибка сети не теряет ничего: отметка «отправлено» ставится только после ответа сервера. */
export async function flushIcuLinks(ops: BridgeOps, database: ChartDB = defaultDb, now = new Date()): Promise<{ sent: number; pending: number }> {
  const todo = await pendingIcu(database);
  if (!todo.length) return { sent: 0, pending: 0 };
  const rows = todo.map(c => icuEventRow(c, c.icuLink!, desiredOf(c), { deviceId: deviceId(), now }));
  await ops.push(rows);
  todo.forEach(c => setSent(c.id, desiredKey(desiredOf(c))));
  return { sent: todo.length, pending: 0 };
}

/** Запросы «Анестезия» из ОРИТ за последние 36 ч, ещё не превращённые в карту и не убранные. Только чтение; забор страницами по курсору сервера. */
export async function fetchIcuPlans(ops: BridgeOps, database: ChartDB = defaultDb, now = new Date()): Promise<IcuPlan[]> {
  let since = new Date(now.getTime() - PLAN_WINDOW_MS).toISOString(); let after: string | null = null;
  const rows: IcuServerRow[] = [];
  for (let page = 0; page < 12; page++) {
    const got = await ops.pull(since, after, 1000);
    rows.push(...got.filter(r => r.tbl === 'events'));
    const last = got[got.length - 1] as (IcuServerRow & { server_updated_at?: string }) | undefined;
    if (got.length < 1000 || !last?.server_updated_at) break;
    since = last.server_updated_at; after = last.id;
  }
  const cx = cancelledLinks(rows);
  const used = new Set((await database.cases.toArray()).map(c => c.icuLink?.linkId).filter(Boolean) as string[]);
  const byLink = new Map<string, IcuPlan>();
  for (const r of rows) { const p = planFromRow(r); if (p && !cx.has(p.linkId) && !used.has(p.linkId) && !byLink.has(p.linkId)) byLink.set(p.linkId, p); }
  return [...byLink.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * Все строки ОРИТ с сервера (только чтение), страницами по курсору. Нужны сутки листа (days) и анализы (events kind:'lab'),
 * которые могли быть записаны задолго до запроса, поэтому читаем с начала. limitRows — защита от бесконечного цикла.
 */
export async function pullAllIcuRows(ops: BridgeOps, maxPages = 200): Promise<IcuServerRow[]> {
  let since = ''; let after: string | null = null;
  const rows: IcuServerRow[] = [];
  for (let page = 0; page < maxPages; page++) {
    const got = await ops.pull(since, after, 1000);
    rows.push(...got.filter(r => r.tbl === 'days' || r.tbl === 'events' || r.tbl === 'patients' || r.tbl === 'refSets'));
    const last = got[got.length - 1] as (IcuServerRow & { server_updated_at?: string }) | undefined;
    if (got.length < 1000 || !last?.server_updated_at) break;
    since = last.server_updated_at; after = last.id;
  }
  return rows;
}
