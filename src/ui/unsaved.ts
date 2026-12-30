import { useSyncExternalStore } from 'react';
import type { SaveState } from './App';

/** Общий реестр несохранённого: операции записи и черновики. Успех одной записи не снимает сбой другой. */
type Op = { state: 'saving' | 'failed'; group: string };

export type UnsavedMark = {
  key: string;
  caseId?: string | null;
  entityType?: string;
  entityId?: string;
  field?: string;
  value?: unknown;
  text: string;
  at: number;
  payload?: unknown;
  match?: string;
  create?: boolean;
};
const JOURNAL = 'anes.unsaved.';
const marks = new Map<string, UnsavedMark>();
const ops = new Map<string, Op>();
const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let seq = 0;
let version = 0;

function emit() {
  version++;
  for (const l of listeners) l();
}

export function beginWrite(group: string): string {
  const id = 'w' + (++seq);
  ops.set(id, { state: 'saving', group });
  emit();
  return id;
}

export function endWrite(id: string, ok: boolean) {
  const op = ops.get(id);
  if (!op) return;
  if (ok) {
    for (const [k, v] of ops) if (v.group === op.group && v.state === 'failed') ops.delete(k);
    ops.delete(id);
  } else {
    ops.set(id, { state: 'failed', group: op.group });
  }
  emit();
}

export async function trackWrite<T>(group: string, fn: () => Promise<T>): Promise<T> {
  const id = beginWrite(group);
  try {
    const result = await fn();
    endWrite(id, true);
    return result;
  } catch (e) {
    endWrite(id, false);
    throw e;
  }
}

export function setDraftUnsaved(key: string, unsaved: boolean, note = 'Есть несохранённый черновик.') {
  const had = drafts.has(key);
  if (unsaved) drafts.set(key, note);
  else drafts.delete(key);
  if (had !== unsaved || unsaved) emit();
}

export function noteDraftWriteError(key: string) {
  drafts.set('err:' + key, 'Черновик не записался в память браузера. Не закрывайте форму, пока данные не сохранены в карту.');
  emit();
}

export function clearDraftWriteError(key: string) {
  if (drafts.delete('err:' + key)) emit();
}

export function failedGroups(): string[] {
  return [...ops.values()].filter(v => v.state === 'failed').map(v => v.group);
}

export function clearWriteFailures(group: string) {
  let changed = false;
  for (const [k, v] of ops) if (v.group === group && v.state === 'failed') { ops.delete(k); changed = true; }
  if (changed) emit();
}

export function unsavedState(): SaveState {
  let saving = false;
  let failed = drafts.size > 0 || marks.size > 0;
  for (const op of ops.values()) {
    if (op.state === 'saving') saving = true;
    else failed = true;
  }
  if (saving) return 'saving';
  if (failed) return 'failed';
  return 'saved';
}

export function unsavedNotes(): string[] {
  return [...new Set([...drafts.values(), ...[...marks.values()].map(m => m.text)])];
}

let marksSnap: UnsavedMark[] = [];
let marksSnapVersion = -1;
export function unsavedMarks(): UnsavedMark[] {
  if (marksSnapVersion !== version) {
    marksSnap = [...marks.values()].sort((a, b) => a.at - b.at);
    marksSnapVersion = version;
  }
  return marksSnap;
}

export function useUnsavedMarks(): UnsavedMark[] {
  return useSyncExternalStore(subscribe, unsavedMarks, unsavedMarks);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useUnsavedState(): SaveState {
  return useSyncExternalStore(subscribe, unsavedState, unsavedState);
}

export function useUnsavedNotes(): string {
  return useSyncExternalStore(subscribe, () => unsavedNotes().join('\n'), () => '');
}

const DRAFT_PREFIX = 'anes.draft.';
const DICT_PREFIX = 'anes.dictation.';
const LIMIT_PREFIX = 'anes.limit.';
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;

function draftAlive(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const d = JSON.parse(raw) as { t?: number };
    return typeof d.t === 'number' && Date.now() - d.t <= MAX_AGE_MS;
  } catch { return false; }
}

/** После перезагрузки черновики в localStorage снова считаются несохранёнными. */
export function scanStoredDrafts() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(DICT_PREFIX) && draftAlive(localStorage.getItem(k))) drafts.set(k, 'Есть несохранённый черновик диктовки.');
      else if (k.startsWith(LIMIT_PREFIX)) drafts.set(k, 'Есть несохранённый предел анализа.');
      else if (k.startsWith('anes.casepending.')) drafts.set(k, 'Правка карты не сохранена.');
      else if (k.startsWith(DRAFT_PREFIX) && draftAlive(localStorage.getItem(k))) drafts.set(k, 'Есть несохранённый черновик.');
    }
  } catch { /* хранилище недоступно */ }
  emit();
}

export function limitDraftKey(id: string, field: string) { return LIMIT_PREFIX + id + ':' + field; }

export function readLimitDraft(id: string, field: string): string | null {
  try { return localStorage.getItem(limitDraftKey(id, field)); } catch { return null; }
}

export function writeLimitDraft(id: string, field: string, value: string) {
  const key = limitDraftKey(id, field);
  try {
    localStorage.setItem(key, value);
    clearDraftWriteError(key);
  } catch {
    noteDraftWriteError(key);
  }
  setDraftUnsaved(key, true, 'Есть несохранённый предел анализа.');
}

export function clearLimitDraft(id: string, field: string) {
  const key = limitDraftKey(id, field);
  try { localStorage.removeItem(key); } catch { /* ignore */ }
  setDraftUnsaved(key, false);
}

export function hasUnsavedLimits(): boolean {
  for (const k of drafts.keys()) if (k.startsWith(LIMIT_PREFIX)) return true;
  return false;
}


function markKey(key: string) { return JOURNAL + key; }

function readMark(key: string): UnsavedMark | null {
  try {
    const raw = localStorage.getItem(markKey(key));
    if (!raw) return null;
    return JSON.parse(raw) as UnsavedMark;
  } catch { return null; }
}

export function putMark(mark: UnsavedMark) {
  marks.set(mark.key, mark);
  try { localStorage.setItem(markKey(mark.key), JSON.stringify(mark)); } catch { noteDraftWriteError(mark.key); }
  emit();
}

export function dropMark(key: string) {
  const had = marks.delete(key);
  try { localStorage.removeItem(markKey(key)); } catch { /* ignore */ }
  if (had) emit();
}

const FIELD_RU: Record<string, string> = {
  stage: 'этап', tempC: 'температура', patientName: 'кличка', weightKg: 'вес',
  anesthesiaStartAt: 'начало анестезии', anesthesiaEndAt: 'конец анестезии',
  surgeryStartAt: 'начало операции', surgeryEndAt: 'конец операции',
  extubationAt: 'экстубация', recovery: 'пробуждение',
};

export function rememberCaseFields(caseId: string, patch: Record<string, unknown>) {
  const at = Date.now();
  for (const [field, value] of Object.entries(patch)) {
    if (field === 'savedDraftIds' || field === 'updatedAt' || field === 'version' || field === 'syncState') continue;
    const label = FIELD_RU[field] ?? field;
    const shown = value == null ? 'пусто' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    putMark({
      key: 'case:' + caseId + ':' + field,
      caseId, entityType: 'Case', entityId: caseId, field, value, at,
      text: 'Не сохранено: ' + label + ' = ' + shown,
      payload: { caseId, field, value },
    });
  }
}

function sameValue(a: unknown, b: unknown) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function noteCaseSaved(saved: Record<string, unknown> & { id: string }) {
  for (const m of [...marks.values()]) {
    if (m.entityType !== 'Case' || m.entityId !== saved.id || !m.field) continue;
    if (sameValue(saved[m.field], m.value)) dropMark(m.key);
  }
  emit();
}

function drugMatch(row: Record<string, unknown>, caseId?: string | null) {
  return ['DrugAdmin', caseId ?? row.caseId ?? '', row.drugId ?? '', row.drugNameSnapshot ?? '', row.doseValue ?? '', row.phase ?? ''].join('|');
}

export function noteWriteFailed(entityType: string, row: Record<string, unknown> & { id: string }, caseId?: string | null, create = false) {
  const name = String(row.drugNameSnapshot ?? row.name ?? row.title ?? '');
  const text = entityType === 'DrugAdmin'
    ? 'Не сохранено: препарат ' + (name || 'без названия') + (row.doseValue ? ', доза ' + row.doseValue : '')
    : 'Не сохранено: запись ' + entityType + (name ? ' «' + name + '»' : '');
  putMark({
    key: 'write:' + entityType + ':' + row.id,
    caseId: caseId ?? (typeof row.caseId === 'string' ? row.caseId : null),
    entityType, entityId: row.id, value: row, payload: row, at: Date.now(), text, create,
    match: entityType === 'DrugAdmin' ? drugMatch(row, caseId) : entityType + ':' + row.id,
  });
}

export function noteWriteSaved(entityType: string, row: Record<string, unknown> & { id: string }, caseId?: string | null) {
  dropMark('write:' + entityType + ':' + row.id);
  if (entityType === 'Case') noteCaseSaved(row as Record<string, unknown> & { id: string });
  if (entityType !== 'DrugAdmin') return;
  const match = drugMatch(row, caseId);
  for (const m of [...marks.values()]) {
    if (!m.create || m.entityType !== 'DrugAdmin' || m.match !== match) continue;
    if (m.entityId === row.id) { dropMark(m.key); continue; }
    dropMark(m.key);
    for (const [k, v] of ops) if (v.state === 'failed' && v.group === 'DrugAdmin:' + m.entityId) ops.delete(k);
  }
  emit();
}

export function scanJournal() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(JOURNAL)) continue;
      const m = readMark(k.slice(JOURNAL.length));
      if (m?.key) marks.set(m.key, m);
    }
    for (const key of [...marks.keys()]) {
      if (!localStorage.getItem(markKey(key))) marks.delete(key);
    }
  } catch { /* ignore */ }
  emit();
}

export function listenUnsavedStorage() {
  const onStorage = (e: StorageEvent) => {
    if (e.key && !(e.key.startsWith(JOURNAL) || e.key.startsWith(DRAFT_PREFIX) || e.key.startsWith(DICT_PREFIX) || e.key.startsWith(LIMIT_PREFIX) || e.key.startsWith('anes.casepending.'))) return;
    scanStoredDrafts();
    scanJournal();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function resetUnsavedForTests() {
  ops.clear();
  drafts.clear();
  marks.clear();
  emit();
}
