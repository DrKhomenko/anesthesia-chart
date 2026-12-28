// Справочник пациентов ОРИТ и их анализы: чтение с сервера ОРИТ (только чтение) и кэш в памяти на время сеанса.
import { useEffect, useState } from 'react';
import { pullAllIcuRows, realOps } from './icuBridge';
import { ensureSessionForRead, migrateSyncSettings, syncSkipReason } from './run';
import type { IcuRowLike } from '../core/icuReader';

export interface IcuRowsState { rows: IcuRowLike[] | null; fetchedAt: string | null; /** Почему данных нет: синхронизация не настроена, нет сети, ошибка. */ problem: string | null }

let cache: IcuRowsState = { rows: null, fetchedAt: null, problem: null };
let inflight: Promise<IcuRowsState> | null = null;
const listeners = new Set<() => void>();

export async function loadIcuRows(force = false): Promise<IcuRowsState> {
  if (inflight) return inflight;
  if (!force && cache.rows && cache.fetchedAt && Date.now() - Date.parse(cache.fetchedAt) < 60_000) return cache;
  inflight = (async () => {
    try {
      const st = await migrateSyncSettings();
      const skip = syncSkipReason(st, typeof navigator === 'undefined' ? true : navigator.onLine);
      if (skip) return { ...cache, problem: skip };
      const token = await ensureSessionForRead(st);
      if (!token) return { ...cache, problem: 'не удалось войти на сервер клиники' };
      const rows = await pullAllIcuRows(realOps(st.syncUrl!, token));
      cache = { rows, fetchedAt: new Date().toISOString(), problem: null };
      return cache;
    } catch { return { ...cache, problem: 'нет связи с сервером клиники' }; }
  })().finally(() => { inflight = null; listeners.forEach(f => f()); });
  return inflight;
}

export function useIcuRows(enabled: boolean): IcuRowsState {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force(x => x + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  useEffect(() => { if (enabled) void loadIcuRows(); }, [enabled]);
  return cache;
}
