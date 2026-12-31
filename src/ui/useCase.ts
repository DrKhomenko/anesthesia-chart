import { useEffect, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import { db, saveWithAudit, type CaseRec } from '../db/db';
import { runSync } from '../sync/run';
import { hasTimes } from '../core/icuLink';
import { serverSeenUnchanged, type LocalRow } from '../sync/core';
import { beginWrite, dropMark, endWrite, flattenLeaves, readPath, rememberCaseFields, setDraftUnsaved, unsavedMarks, writePath } from './unsaved';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Текущий сброс черновика открытой карты — чтобы уйти к списку, не потеряв правку за последние 400 мс. */
let flusher: (() => Promise<void>) | null = null;
export function setCaseFlusher(fn: (() => Promise<void>) | null): void {
  flusher = fn;
}
const fieldFlushers = new Set<() => Promise<void>>();
export function registerCaseFlusher(fn: () => Promise<void>): () => void {
  fieldFlushers.add(fn);
  return () => { fieldFlushers.delete(fn); };
}
export async function flushOpenCase(): Promise<void> {
  await Promise.all([...fieldFlushers].map(fn => fn()));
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
  let next: CaseRec = { ...current, ...patch };
  const conflicts = unsavedMarks().filter(m => m.serverConflict && m.entityType === 'Case' && m.caseId === id);
  if (conflicts.length) {
    // Диктовка и запись показателей не выбирают вес за врача: спорные поля остаются в базе как были.
    const stored = await db.cases.get(id);
    const changed = flattenLeaves(patch);
    for (const m of conflicts) {
      const path = m.path || m.field;
      if (stored && path && !(path in changed)) next = writePath(next, path, readPath(stored, path));
    }
  }
  return saveWithAudit(db.cases, 'Case', next, { caseId: id, reason: reason ?? null });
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
  /** Только листья, которые врач изменил в этой вкладке: пишем их поверх свежей записи базы. */
  const dirtyLeaves = useRef<Record<string, unknown>>({});
  /** Последняя известная запись базы и значения, от которых начаты несохранённые правки. */
  const known = useRef<CaseRec | null>(null);
  const dirtyBase = useRef<Record<string, unknown>>({});

  const forgetDirty = (path: string) => {
    const value = dirtyLeaves.current[path];
    delete dirtyLeaves.current[path];
    delete dirtyBase.current[path];
    for (const m of unsavedMarks()) {
      if (m.legacy || m.entityType !== 'Case' || (m.entityId ?? m.caseId) !== id) continue;
      if ((m.path ?? m.field) === path && same(m.value, value)) dropMark(m.key);
    }
  };

  const conflictPaths = (caseId: string) => new Set(unsavedMarks()
    .filter(m => m.serverConflict && m.entityType === 'Case' && m.caseId === caseId)
    .map(m => m.path || m.field));

  /** Более поздняя запись поля другим источником на этом устройстве отменяет старую несохранённую правку этого поля.
   *  Запись, пришедшая с сервера (pull), правку не снимает: часы другого устройства могут спешить. */
  const stalePaths = (stored: CaseRec | undefined): string[] => {
    if (!stored || serverSeenUnchanged(stored as unknown as LocalRow)) return [];
    return Object.keys(dirtyLeaves.current).filter(path => path in dirtyBase.current && !same(readPath(stored, path), dirtyBase.current[path]));
  };

  const receiveStored = (stored: CaseRec, explicit?: Partial<CaseRec>) => {
    const prev = known.current;
    let shown = latest.current ?? stored;
    if (prev) {
      const a = flattenLeaves(prev), b = flattenLeaves(stored);
      for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!same(a[path], b[path])) shown = writePath(shown, path, b[path]);
      }
    }
    const stale = new Set(stalePaths(stored));
    // Pull: совпавшее с сервером значение правки снимаем, разошедшееся оставляем поверх серверного.
    if (serverSeenUnchanged(stored as unknown as LocalRow)) {
      for (const path of Object.keys(dirtyLeaves.current)) if (same(readPath(stored, path), dirtyLeaves.current[path])) stale.add(path);
    }
    if (explicit) {
      for (const path of Object.keys(dirtyLeaves.current)) {
        if (!(path.split('.')[0] in explicit)) continue;
        // При повторе или отбрасывании остальные несохранённые поля передаются со своими значениями.
        if (same(readPath(explicit, path), readPath(stored, path))) stale.add(path);
      }
    }
    for (const path of stale) {
      forgetDirty(path);
      shown = writePath(shown, path, readPath(stored, path));
    }
    for (const [path, value] of Object.entries(dirtyLeaves.current)) shown = writePath(shown, path, value);
    for (const m of unsavedMarks()) {
      if (!m.serverConflict || m.entityType !== 'Case' || m.caseId !== id) continue;
      const path = m.path || m.field;
      if (path) shown = writePath(shown, path, m.value);
    }
    known.current = stored;
    latest.current = shown;
    setC(shown);
  };
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const receiveRef = useRef(receiveStored);
  receiveRef.current = receiveStored;
  useEffect(() => {
    let active = true;
    const sub = liveQuery(() => db.cases.get(id)).subscribe({
      next: () => {
        void serializeCaseWrites(async () => {
          if (!active) return;
          const r = await db.cases.get(id);
          if (!active || !r) return;
          if (!latest.current) {
            known.current = r;
            let shown = r;
            for (const m of unsavedMarks()) {
              if (!m.serverConflict || m.entityType !== 'Case' || m.caseId !== id) continue;
              const path = m.path || m.field;
              if (path) shown = writePath(shown, path, m.value);
            }
            latest.current = shown; setC(shown);
          } else receiveRef.current(r);
        });
      },
      error: () => {
        // Если наблюдение недоступно, карта всё равно должна открыться; следующая запись проверит базу.
        void db.cases.get(id).then(r => {
          if (active && r && !latest.current) { known.current = r; latest.current = r; setC(r); }
        });
      },
    });
    return () => { active = false; sub.unsubscribe(); };
  }, [id]);
  const flush = () => serializeCaseWrites(flushNow);
  const flushNow = async () => {
    window.clearTimeout(timer.current); timer.current = undefined;
    if (!latest.current) return;
    const token = beginWrite('case-flush:' + id);
    let saved: CaseRec;
    let written: Record<string, unknown> = {};
    let stale: [string, unknown][] = [];
    try {
      saved = await db.transaction('rw', db.cases, db.audit, async () => {
        const current = latest.current!;
        const stored = await db.cases.get(current.id);
        const ids = stored?.savedDraftIds ? [...new Set([...stored.savedDraftIds, ...(current.savedDraftIds ?? [])])] : current.savedDraftIds;
        let base: CaseRec = stored ?? current;
        stale = stalePaths(stored).map(path => [path, dirtyLeaves.current[path]]);
        written = {};
        for (const [path, value] of Object.entries(dirtyLeaves.current)) {
          if (stale.some(([p]) => p === path)) continue;
          // Пока врач не выбрал, серверное значение остаётся в базе, а правка — в отметке.
          if (conflictPaths(current.id).has(path)) continue;
          written[path] = value;
          base = writePath(base, path, value);
        }
        return saveWithAudit(db.cases, 'Case', ids ? { ...base, savedDraftIds: ids } : base, { caseId: current.id });
      });
    } catch (e) {
      endWrite(token, false);
      throw e;
    }
    endWrite(token, true);
    for (const [path, value] of stale) {
      if (path in dirtyLeaves.current && same(dirtyLeaves.current[path], value)) forgetDirty(path);
      else if (path in dirtyLeaves.current) dirtyBase.current[path] = readPath(saved, path);
    }
    known.current = saved;
    for (const path of Object.keys(written)) dirtyBase.current[path] = readPath(saved, path);
    if (!timer.current) { dirtyFields.current = {}; dirtyLeaves.current = {}; dirtyBase.current = {}; }
    // Экран подтягивает свежую запись базы; свои ещё не записанные правки и отметки остаются сверху.
    let shown: CaseRec = saved;
    for (const [path, value] of Object.entries(dirtyLeaves.current)) shown = writePath(shown, path, value);
    for (const m of unsavedMarks()) {
      if (m.legacy || m.entityType !== 'Case' || m.caseId !== id) continue;
      const path = m.path || m.field;
      if (path) shown = writePath(shown, path, m.value);
    }
    latest.current = shown;
    setC(shown);
    onSavedRef.current('saved');
    // Связанная с ОРИТ карта: отмеченное время анестезии уходит в лист ОРИТ сразу, не дожидаясь минутного цикла.
    if (saved.icuLink && hasTimes(saved)) void runSync();
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const persist = () => {
      if (!timer.current || !latest.current) return;
      rememberCaseFields(id, dirtyLeaves.current, undefined, latest.current.patientName);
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
    const before = latest.current;
    latest.current = { ...latest.current, ...patch }; setC(latest.current); onSaved('saving');
    dirtyFields.current = { ...dirtyFields.current, ...(patch as Record<string, unknown>) };
    const prevLeaves = flattenLeaves(before);
    const nextLeaves = flattenLeaves(latest.current);
    for (const path of Object.keys(flattenLeaves(patch))) {
      if (JSON.stringify(prevLeaves[path] ?? null) !== JSON.stringify(nextLeaves[path] ?? null)) {
        dirtyLeaves.current[path] = nextLeaves[path];
        dirtyBase.current[path] = readPath(known.current ?? before, path);
      }
    }
    rememberCaseFields(id, patch as Record<string, unknown>, before as unknown as Record<string, unknown>, before.patientName);
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { void flushRef.current(); }, 400);
  };
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    patcher = fn => { if (latest.current) updateRef.current(fn(latest.current)); };
    const read = (caseId: string) => latest.current?.id === caseId ? latest.current : undefined;
    const apply = (caseId: string, patch: Partial<CaseRec>, saved: CaseRec) => {
      if (latest.current?.id !== caseId) return;
      receiveRef.current(saved, patch);
      latest.current = { ...latest.current!, version: saved.version, updatedAt: saved.updatedAt, syncState: saved.syncState };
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
