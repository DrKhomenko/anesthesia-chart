import { useEffect, useRef, useState } from 'react';
import { db, saveWithAudit, type CaseRec } from '../db/db';
import { runSync } from '../sync/run';
import { hasTimes } from '../core/icuLink';
import { beginWrite, endWrite, rememberCaseFields, setDraftUnsaved } from './unsaved';

/** Текущий сброс черновика открытой карты — чтобы уйти к списку, не потеряв правку за последние 400 мс. */
let flusher: (() => Promise<void>) | null = null;
export function setCaseFlusher(fn: (() => Promise<void>) | null): void {
  flusher = fn;
}
export async function flushOpenCase(): Promise<void> {
  if (flusher) await flusher();
}

let caseQueue: Promise<unknown> = Promise.resolve();
/** Следующая запись карты ждёт, пока предыдущая обновит и базу, и открытый экран. */
export function serializeCaseWrites<T>(fn: () => Promise<T>): Promise<T> {
  const result = caseQueue.then(fn);
  caseQueue = result.catch(() => undefined);
  return result;
}

/** Правка открытой карты снаружи экрана (диктовка): идёт через тот же черновик, чтобы экран её не затёр. */
let patcher: ((fn: (c: CaseRec) => Partial<CaseRec>) => void) | null = null;
let openReader: ((id: string) => CaseRec | undefined) | null = null;
let openApplier: ((id: string, patch: Partial<CaseRec>, saved: CaseRec) => void) | null = null;

/** Карта для атомарной записи: учитываем ещё не сброшенные правки открытого экрана. */
export async function caseForWrite(id: string): Promise<CaseRec | undefined> {
  const stored = await db.cases.get(id);
  const opened = openReader?.(id);
  if (!opened) return stored;
  if (!stored?.savedDraftIds) return opened;
  return { ...opened, savedDraftIds: [...new Set([...stored.savedDraftIds, ...(opened.savedDraftIds ?? [])])] };
}

export async function writeCaseChanges(id: string, current: CaseRec, patch: Partial<CaseRec>, reason?: string): Promise<CaseRec> {
  return saveWithAudit(db.cases, 'Case', { ...current, ...patch }, { caseId: id, reason: reason ?? null });
}

/** Вызывать после успешной транзакции, чтобы экран не затёр записанные данные. */
export function applyCommittedCase(id: string, patch: Partial<CaseRec>, saved: CaseRec): void {
  openApplier?.(id, patch, saved);
  if ('anesthesiaStartAt' in patch || 'surgeryStartAt' in patch || 'surgeryEndAt' in patch || 'anesthesiaEndAt' in patch) {
    if (saved.icuLink && hasTimes(saved)) void runSync();
  }
}

export function patchOpenCase(fn: (c: CaseRec) => Partial<CaseRec>): boolean {
  if (!patcher) return false;
  patcher(fn);
  return true;
}

/** Карта в памяти + автосохранение в IndexedDB через 400 мс после правки. */
export function useCaseDraft(id: string, onSaved: (state: 'saving' | 'saved') => void) {
  const [c, setC] = useState<CaseRec | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef<CaseRec | null>(null);
  const dirtyFields = useRef<Record<string, unknown>>({});
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  useEffect(() => { db.cases.get(id).then(r => { if (r) { latest.current = r; setC(r); } }); }, [id]);
  const flush = () => serializeCaseWrites(flushNow);
  const flushNow = async () => {
    window.clearTimeout(timer.current); timer.current = undefined;
    if (!latest.current) return;
    const token = beginWrite('case-flush:' + id);
    let saved;
    try {
      saved = await db.transaction('rw', db.cases, db.audit, async () => {
        const current = latest.current!;
        const stored = await db.cases.get(current.id);
        const ids = stored?.savedDraftIds ? [...new Set([...stored.savedDraftIds, ...(current.savedDraftIds ?? [])])] : current.savedDraftIds;
        return saveWithAudit(db.cases, 'Case', ids ? { ...current, savedDraftIds: ids } : current, { caseId: current.id });
      });
    } catch (e) {
      endWrite(token, false);
      setDraftUnsaved('case-pending:' + id, true, 'Правка карты не сохранена.');
      try { if (latest.current) localStorage.setItem('anes.casepending.' + id, JSON.stringify({ t: Date.now(), data: latest.current })); } catch { /* ignore */ }
      throw e;
    }
    endWrite(token, true);
    latest.current = { ...latest.current, version: saved.version, updatedAt: saved.updatedAt, syncState: saved.syncState };
    if (!timer.current) { dirtyFields.current = {}; setDraftUnsaved('case-pending:' + id, false); }
    onSavedRef.current('saved');
    // Связанная с ОРИТ карта: отмеченное время анестезии уходит в лист ОРИТ сразу, не дожидаясь минутного цикла.
    if (saved.icuLink && hasTimes(saved)) void runSync();
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const persist = () => {
      if (!timer.current || !latest.current) return;
      rememberCaseFields(id, dirtyFields.current);
      void flushRef.current();
    };
    window.addEventListener('pagehide', persist);
    window.addEventListener('beforeunload', persist);
    return () => {
      window.removeEventListener('pagehide', persist);
      window.removeEventListener('beforeunload', persist);
    };
  }, [id]);
  useEffect(() => {
    const run = () => flushRef.current();
    setCaseFlusher(run);
    return () => {
      setCaseFlusher(null);
      if (timer.current) void run();
    };
  }, [id]);
  const update = (patch: Partial<CaseRec>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...patch }; setC(latest.current); onSaved('saving');
    setDraftUnsaved('case-pending:' + id, true, 'Правка карты ещё не записана.');
    dirtyFields.current = { ...dirtyFields.current, ...(patch as Record<string, unknown>) };
    rememberCaseFields(id, patch as Record<string, unknown>);
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { void flushRef.current(); }, 400);
  };
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    patcher = fn => { if (latest.current) updateRef.current(fn(latest.current)); };
    const read = (caseId: string) => latest.current?.id === caseId ? latest.current : undefined;
    const apply = (caseId: string, patch: Partial<CaseRec>, saved: CaseRec) => {
      if (latest.current?.id !== caseId) return;
      latest.current = { ...latest.current, ...patch, version: saved.version, updatedAt: saved.updatedAt, syncState: saved.syncState };
      setC(latest.current);
    };
    openReader = read; openApplier = apply;
    return () => {
      patcher = null;
      if (openReader === read) { openReader = null; openApplier = null; }
    };
  }, [id]);
  return { c, update, flush };
}
