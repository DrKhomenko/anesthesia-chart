// Диагноз и анализы связанного листа ОРИТ для наркозной карты: чтение с сервера ОРИТ и кэш на устройстве (localStorage),
// чтобы показывать их без сети и в PDF. В запись карты ничего не пишется — данные ОРИТ остаются данными ОРИТ.
import { useEffect, useState } from 'react';
import type { CaseRec } from '../db/db';
import { icuClinicalFromRows, type IcuClinical } from '../core/icuClinical';
import { pullAllIcuRows, realOps } from './icuBridge';
import { ensureSessionForRead, migrateSyncSettings, syncSkipReason } from './run';

const KEY = (dayId: string) => 'anes.icuClinical.' + dayId;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(f => f());
export const onIcuClinicalChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

const mem = new Map<string, IcuClinical>();
function readStored(dayId: string): IcuClinical | null {
  try { const s = localStorage.getItem(KEY(dayId)); return s ? (JSON.parse(s) as IcuClinical) : null; } catch { return null; }
}
export const cachedIcuClinical = (dayId: string | undefined): IcuClinical | null => (dayId ? mem.get(dayId) ?? readStored(dayId) : null);
function store(v: IcuClinical) {
  mem.set(v.dayId, v);
  try { localStorage.setItem(KEY(v.dayId), JSON.stringify(v)); } catch { /* нет места — останется в памяти */ }
  emit();
}

const inflight = new Map<string, Promise<IcuClinical | null>>();
const lastTry = new Map<string, number>();
const MIN_GAP_MS = 60_000;

/** Обновить из ОРИТ. null — синхронизация не настроена, нет сети или ошибка (остаётся кэш). */
export async function refreshIcuClinical(c: Pick<CaseRec, 'icuLink'>, force = false): Promise<IcuClinical | null> {
  const link = c.icuLink;
  if (!link) return null;
  const prev = inflight.get(link.dayId);
  if (prev) return prev;
  if (!force && Date.now() - (lastTry.get(link.dayId) ?? 0) < MIN_GAP_MS) return cachedIcuClinical(link.dayId);
  const p = (async () => {
    lastTry.set(link.dayId, Date.now());
    try {
      const st = await migrateSyncSettings();
      if (syncSkipReason(st, navigator.onLine)) return null;
      const token = await ensureSessionForRead(st);
      if (!token) return null;
      const rows = await pullAllIcuRows(realOps(st.syncUrl!, token));
      const v = icuClinicalFromRows(rows, link);
      store(v);
      return v;
    } catch { return null; }
  })().finally(() => inflight.delete(link.dayId));
  inflight.set(link.dayId, p);
  return p;
}

/** Данные ОРИТ для карты: сразу из кэша, затем обновление с сервера (при открытии и раз в 2 мин, пока карта открыта). */
export function useIcuClinical(c: CaseRec | null | undefined): IcuClinical | null {
  const dayId = c?.icuLink?.dayId;
  const [, force] = useState(0);
  useEffect(() => { const off = onIcuClinicalChange(() => force(x => x + 1)); return () => { off(); }; }, []);
  useEffect(() => {
    if (!c?.icuLink) return;
    void refreshIcuClinical(c);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refreshIcuClinical(c, true); }, 120_000);
    return () => clearInterval(t);
  }, [dayId, c?.id]);
  return cachedIcuClinical(dayId);
}
