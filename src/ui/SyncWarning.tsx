import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getLocalSettings } from '../db/db';
import { SYNC_TABLES } from '../sync/core';
import { syncConfigured } from '../sync/run';
import { flushOpenCase } from './useCase';
import { useUnsavedMarks, type UnsavedMark } from './unsaved';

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
  return { off, count, oldest, now, stale: count > 0 && oldest !== null && Math.max(now, Date.now()) - oldest > 3_600_000 };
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

export const isWeightConflict = (m: UnsavedMark) => !!m.serverConflict && m.entityType === 'Case' && !!m.caseId && (m.path || m.field) === 'weightKg';

/** Отправка остановлена, пока врач не выберет вес. */
export function WeightConflictSyncError() {
  const all = useUnsavedMarks();
  const conflicts = all.filter(isWeightConflict);
  const names = useLiveQuery(async () => {
    const out: Record<string, string> = {};
    for (const m of unsavedWeightIds(all)) out[m] = (await db.cases.get(m))?.patientName || 'Без клички';
    return out;
  }, [all]);
  if (!conflicts.length) return null;
  return <>{conflicts.map(m => <div key={m.key} role="alert" className="note weight-conflict-sync" style={{ margin: '8px 12px 0', flex: 'none', color: 'var(--red-text)', background: 'color-mix(in srgb,var(--red) 10%,var(--card))' }}>
    Карта «{names?.[m.caseId!] || m.patientName || 'Без клички'}» не отправлена полностью: на этом устройстве и на сервере указан разный вес пациента.
    Данные сохранены на этом устройстве. Откройте вкладку «Шапка» и выберите правильный вес — после этого карточка и введения препаратов отправятся при следующей синхронизации.{' '}
    <a href={'#/case/' + m.caseId + '/header'} style={{ color: 'inherit', textDecoration: 'underline' }} onClick={e => {
      e.preventDefault();
      void flushOpenCase().then(() => { location.hash = '/case/' + m.caseId + '/header'; });
    }}>Открыть «Шапка» и выбрать вес</a>
  </div>)}</>;
}
const unsavedWeightIds = (all: UnsavedMark[]) => all.filter(isWeightConflict).map(m => m.caseId!);
