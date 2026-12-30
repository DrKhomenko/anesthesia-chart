import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getLocalSettings } from '../db/db';
import { SYNC_TABLES } from '../sync/core';
import { syncConfigured } from '../sync/run';
import { flushOpenCase } from './useCase';

export async function pendingCases(): Promise<{ count: number; oldest: number | null }> {
  const ids = new Set<string>();
  let oldest: number | null = null;
  for (const t of SYNC_TABLES) {
    const rows = await db.table(t).filter(r => r.syncState === 'pending').toArray();
    for (const r of rows) {
      const id = t === 'cases' ? r.id : r.caseId;
      if (typeof id !== 'string' || !id) continue;
      ids.add(id);
      // shortcut: возраст считается от последней правки записи, отдельного времени постановки в очередь нет.
      const at = Date.parse(r.updatedAt || r.createdAt || '');
      if (Number.isFinite(at) && (oldest === null || at < oldest)) oldest = at;
    }
  }
  return { count: ids.size, oldest };
}

export function useSyncWarning() {
  const data = useLiveQuery(async () => ({ settings: await getLocalSettings(), pending: await pendingCases() }), []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(i);
  }, []);
  if (!data) return null;
  const off = !syncConfigured(data.settings);
  const { count, oldest } = data.pending;
  if (!off && count === 0) return null;
  return { off, count, stale: count > 0 && oldest !== null && Math.max(now, Date.now()) - oldest > 3_600_000 };
}

export type SyncWarningData = ReturnType<typeof useSyncWarning>;

export function SyncWarning({ data, place = '' }: { data: SyncWarningData; place?: string }) {
  if (!data) return null;
  if (data.off) return <div role="status" className={'sync-warning sync-warning-off ' + place}>
    <span>Синхронизация выключена · не отправлено: {data.count} ·</span>
    <button type="button" aria-label="Настройки синхронизации" onClick={() => void (async () => { await flushOpenCase(); location.hash = '/settings/sync'; })()}>Настройки</button>
  </div>;
  return <div role="status" className={`sync-warning ${data.stale ? 'stale' : ''} ${place}`}>
    {data.count > 0 && <span>Не отправлено карт: {data.count}</span>}
  </div>;
}
