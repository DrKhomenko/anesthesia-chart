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
  patientName?: string;
  legacy?: boolean;
  path?: string;
  /** Pull принёс другое значение этого поля: правка врача сохранена, серверное значение лежит здесь до выбора врача. */
  serverConflict?: boolean;
  serverValue?: unknown;
};
const JOURNAL = 'anes.unsaved.';
const marks = new Map<string, UnsavedMark>();
const persistedMarks = new Set<string>();
let quotaError = '';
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

const queuedWrites = new Set<number>();
export async function waitForWrites(): Promise<void> {
  while ([...ops.values()].some(o => o.state === 'saving') || queuedWrites.size > 0) {
    await new Promise<void>(resolve => {
      const done = () => { listeners.delete(done); resolve(); };
      listeners.add(done);
    });
  }
}
export function holdPendingWrite(): () => void {
  const key = ++seq;
  queuedWrites.add(key);
  return () => { queuedWrites.delete(key); emit(); };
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
  if (!failed) {
    try {
      if (typeof localStorage !== 'undefined') for (let i = 0; i < localStorage.length; i++) {
        if (localStorage.key(i)?.startsWith('anes.draft.manual-volume:')) { failed = true; break; }
      }
    } catch { /* хранилище недоступно */ }
  }
  if (failed) return 'failed';
  return 'saved';
}

export function unsavedNotes(): string[] {
  return [...new Set(drafts.values())];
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
      else if (k.startsWith('anes.casepending.')) { /* старый ключ не удаляем: его показывает migrateLegacy */ }
      else if (k.startsWith(DRAFT_PREFIX + 'manual-volume:')) { if (!drafts.has(k)) drafts.set(k, 'Есть несохранённый объём препарата. Черновик остаётся на устройстве.'); }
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
  try {
    localStorage.setItem(markKey(mark.key), JSON.stringify(mark));
    persistedMarks.add(mark.key);
    if (quotaError && ![...marks.keys()].some(k => !persistedMarks.has(k))) quotaError = '';
  } catch {
    persistedMarks.delete(mark.key);
    quotaError = 'Отметка не записалась в память браузера: недостаточно места. Не закрывайте карту, пока правка не сохранена.';
  }
  emit();
}

let weightResolved: ((caseId: string) => void) | undefined;
export function onWeightConflictResolved(fn: (caseId: string) => void) { weightResolved = fn; }

export function dropMark(key: string) {
  const removed = marks.get(key);
  if (removed?.serverConflict && removed.caseId && (removed.path || removed.field) === 'weightKg') {
    const caseId = removed.caseId;
    // Вне текущей транзакции: пересчитать дозы, сохранённые без расчёта.
    setTimeout(() => weightResolved?.(caseId), 0);
  }
  const had = marks.delete(key);
  persistedMarks.delete(key);
  try { localStorage.removeItem(markKey(key)); } catch { /* ignore */ }
  if (had) emit();
}

export function quotaMessage(): string { return quotaError; }
export function useQuotaMessage(): string {
  return useSyncExternalStore(subscribe, quotaMessage, quotaMessage);
}


const FIELD_RU: Record<string, string> = {
  stage: 'этап',
  tempC: 'температура, °C',
  patientName: 'кличка',
  weightKg: 'вес, кг',
  anesthesiaStartAt: 'начало анестезии',
  anesthesiaEndAt: 'конец анестезии',
  surgeryStartAt: 'начало операции',
  surgeryEndAt: 'конец операции',
  'recovery.tempAtExtubation': 'температура при экстубации, °C',
  'recovery.transferTo': 'перевод',
  'recovery.extubatedAt': 'экстубация',
  'recovery.quality': 'качество пробуждения',
  'recovery.notes': 'заметки пробуждения',
  doseValue: 'доза',
  route: 'путь введения',
  hr: 'пульс',
  spo2: 'сатурация, %',
};

const SKIP_PATH = new Set(['updatedAt', 'version', 'syncState', 'deviceId', 'savedDraftIds', 'weightConfirmedAt', 'createdAt', 'id', 'draftId', 'totalMg', 'volumeMl', 'weightKgUsed']);

const STAGE_RU: Record<string, string> = { header: 'шапка', premed: 'премедикация', induction: 'индукция', maintenance: 'поддержание', recovery: 'пробуждение', closed: 'закрыта' };
const TRANSFER_RU: Record<string, string> = { ward: 'стационар', icu: 'ОРИТ', home: 'домой' };

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function flattenLeaves(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (isPlain(value)) {
    const keys = Object.keys(value);
    if (!keys.length && prefix) out[prefix] = value;
    for (const k of keys) flattenLeaves(value[k], prefix ? prefix + '.' + k : k, out);
    return out;
  }
  if (prefix) out[prefix] = value;
  return out;
}

export function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (!isPlain(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function writePath<T>(obj: T, path: string, value: unknown): T {
  const parts = path.split('.');
  const root: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]];
    cur[parts[i]] = isPlain(next) ? { ...next } : {};
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
  return root as T;
}

function sameValue(a: unknown, b: unknown) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function shownValue(path: string, value: unknown): string {
  if (value == null || value === '') return 'пусто';
  if (path === 'stage') return STAGE_RU[String(value)] ?? String(value);
  if (path === 'recovery.transferTo') return TRANSFER_RU[String(value)] ?? String(value);
  if (typeof value === 'object') return Array.isArray(value) ? value.join(', ') : 'изменено';
  return String(value);
}

function doseUnitRu(unit: unknown) {
  return unit === 'mcg/kg' ? 'мкг/кг' : unit === 'mg/kg' ? 'мг/кг' : String(unit);
}

function labelOf(path: string, row?: Record<string, unknown>): string {
  if (path === 'doseValue' && row?.doseUnit) return 'доза, ' + doseUnitRu(row.doseUnit);
  return FIELD_RU[path] ?? path;
}

function timeText(at: number) {
  return new Date(at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function fieldText(path: string, value: unknown, at: number, row?: Record<string, unknown>, name?: string) {
  const who = name ? '«' + name + '»: ' : '';
  return 'Не сохранено: ' + who + labelOf(path, row) + ' = ' + shownValue(path, value) + ' · ' + timeText(at);
}

export function rememberCaseFields(caseId: string, patch: Record<string, unknown>, before?: Record<string, unknown>, patientName?: string) {
  const at = Date.now();
  const prev = flattenLeaves(before ?? {});
  const next = flattenLeaves({ ...(before ?? {}), ...patch });
  const patchLeaves = flattenLeaves(patch);
  for (const path of Object.keys(patchLeaves)) {
    if (SKIP_PATH.has(path) || path.split('.').some(p => SKIP_PATH.has(p))) continue;
    if (before && sameValue(prev[path], next[path])) continue;
    const value = next[path];
    putMark({
      key: 'Case:' + caseId + ':' + path,
      caseId, entityType: 'Case', entityId: caseId, field: path, path, value, at,
      patientName,
      text: fieldText(path, value, at, undefined, patientName),
      payload: { caseId, field: path, value },
    });
  }
}

/** Pull записал карту с сервера. Несохранённую правку врача он не снимает, кроме случая, когда сервер принёс то же значение. */
export function notePulledCase(saved: Record<string, unknown> & { id: string }, prev: Record<string, unknown> | undefined) {
  const savedLeaves = flattenLeaves(saved);
  const prevLeaves = prev ? flattenLeaves(prev) : {};
  for (const m of [...marks.values()]) {
    if (m.legacy || m.entityType !== 'Case' || m.entityId !== saved.id) continue;
    const path = m.path ?? m.field;
    if (!path) continue;
    const now = savedLeaves[path];
    if (sameValue(now, m.value)) { dropMark(m.key); continue; }
    if (prev && sameValue(prevLeaves[path], now)) continue;
    putMark({ ...m, serverConflict: true, serverValue: now });
  }
}

function reconcile(entityType: string, saved: Record<string, unknown> & { id: string }, prev: Record<string, unknown> | undefined) {
  const savedLeaves = flattenLeaves(saved);
  const prevLeaves = prev ? flattenLeaves(prev) : {};
  for (const m of [...marks.values()]) {
    if (m.legacy) continue;
    if (m.entityType !== entityType || m.entityId !== saved.id) continue;
    if (m.create) { dropMark(m.key); continue; }
    const path = m.path ?? m.field;
    if (!path) continue;
    const now = savedLeaves[path];
    if (sameValue(now, m.value)) { dropMark(m.key); continue; }
    const changed = !!prev && !sameValue(prevLeaves[path], now);
    if (changed && Date.now() >= m.at) dropMark(m.key);
  }
}

function drugMatch(row: Record<string, unknown>, caseId?: string | null) {
  return ['DrugAdmin', caseId ?? row.caseId ?? '', row.drugId ?? '', row.drugNameSnapshot ?? '', row.doseValue ?? '', row.phase ?? ''].join('|');
}

export function noteWriteFailed(entityType: string, row: Record<string, unknown> & { id: string }, caseId?: string | null, create = false, prev?: Record<string, unknown>) {
  const at = Date.now();
  const cid = caseId ?? (typeof row.caseId === 'string' ? row.caseId : null);
  if (entityType === 'Case') {
    const before = prev ?? {};
    const prevLeaves = flattenLeaves(before);
    const nextLeaves = flattenLeaves(row);
    for (const path of new Set([...Object.keys(prevLeaves), ...Object.keys(nextLeaves)])) {
      if (SKIP_PATH.has(path) || path.split('.').some(p => SKIP_PATH.has(p))) continue;
      if (sameValue(prevLeaves[path], nextLeaves[path])) continue;
      const value = nextLeaves[path];
      putMark({
        key: 'Case:' + row.id + ':' + path,
        caseId: row.id, entityType: 'Case', entityId: row.id, field: path, path, value, at,
        patientName: typeof row.patientName === 'string' ? row.patientName : undefined,
        text: fieldText(path, value, at, row, typeof row.patientName === 'string' ? row.patientName : undefined),
      });
    }
    return;
  }
  if (create || !prev) {
    const name = String(row.drugNameSnapshot ?? row.name ?? row.title ?? '');
    const dose = row.doseValue != null && row.doseValue !== '' ? ', доза ' + row.doseValue + (row.doseUnit ? ' ' + doseUnitRu(row.doseUnit) : '') : '';
    const text = entityType === 'DrugAdmin'
      ? 'Не сохранено: препарат ' + (name || 'без названия') + dose + ' · ' + timeText(at)
      : 'Не сохранено: ' + entityLabel(entityType) + (name ? ' «' + name + '»' : '') + ' · ' + timeText(at);
    putMark({
      key: 'write:' + entityType + ':' + row.id,
      caseId: cid, entityType, entityId: row.id, value: row, payload: row, at, text, create: true,
      match: entityType === 'DrugAdmin' ? drugMatch(row, cid) : entityType + ':' + row.id,
    });
    return;
  }
  const prevLeaves = flattenLeaves(prev);
  const nextLeaves = flattenLeaves(row);
  if (entityType === 'DrugAdmin' && !sameValue(prev.volumeMl, row.volumeMl)) {
    const name = String(row.drugNameSnapshot ?? '');
    putMark({
      key: 'DrugAdmin:' + row.id + ':volumeMl',
      caseId: cid, entityType, entityId: row.id, field: 'volumeMl', path: 'volumeMl', value: row.volumeMl, at,
      payload: row,
      text: 'Не сохранено: ' + (name ? 'препарат ' + name + ', ' : '') + 'объём, мл = ' + shownValue('volumeMl', row.volumeMl) + ' · ' + timeText(at),
    });
  }
  for (const path of new Set([...Object.keys(prevLeaves), ...Object.keys(nextLeaves)])) {
    if (SKIP_PATH.has(path) || path.split('.').some(p => SKIP_PATH.has(p))) continue;
    if (sameValue(prevLeaves[path], nextLeaves[path])) continue;
    const value = nextLeaves[path];
    const name = String(row.drugNameSnapshot ?? '');
    putMark({
      key: entityType + ':' + row.id + ':' + path,
      caseId: cid, entityType, entityId: row.id, field: path, path, value, at,
      payload: row,
      text: 'Не сохранено: ' + (name ? 'препарат ' + name + ', ' : '') + labelOf(path, row) + ' = ' + shownValue(path, value) + ' · ' + timeText(at),
    });
  }
}

function entityLabel(entityType: string) {
  return ({ VitalTick: 'показатели', CaseTimer: 'таймер', Infusion: 'инфузия', RegionalBlock: 'блокада', DrugAdmin: 'препарат' } as Record<string, string>)[entityType] ?? 'запись';
}

export function noteWriteSaved(entityType: string, row: Record<string, unknown> & { id: string }, caseId?: string | null, prev?: Record<string, unknown>) {
  if (entityType === 'Case') {
    for (const [k, v] of ops) if (v.state === 'failed' && v.group === 'case-flush:' + row.id) ops.delete(k);
  }
  reconcile(entityType, row, prev);
  if (entityType !== 'DrugAdmin') { emit(); return; }
  const match = drugMatch(row, caseId);
  for (const m of [...marks.values()]) {
    if (!m.create || m.entityType !== 'DrugAdmin' || m.match !== match) continue;
    dropMark(m.key);
    for (const [k, v] of ops) if (v.state === 'failed' && v.group === 'DrugAdmin:' + m.entityId) ops.delete(k);
  }
  emit();
}

export function dropVitalMarks(caseId: string) {
  for (const m of [...marks.values()]) {
    if (m.entityType === 'VitalTick' && m.caseId === caseId) dropMark(m.key);
  }
  for (const [k, v] of ops) if (v.state === 'failed' && (v.group.startsWith('VitalTick:') || v.group.startsWith('vital:' + caseId))) ops.delete(k);
  emit();
}

export function legacyNotices(): UnsavedMark[] {
  return [...marks.values()].filter(m => m.legacy);
}
function migrateLegacy() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('anes.casepending.')) {
        const caseId = k.slice('anes.casepending.'.length);
        const key = 'legacy:' + k;
        if (!marks.has(key)) {
          let patientName = '';
          try {
            const raw = JSON.parse(localStorage.getItem(k) || 'null') as { data?: { patientName?: string } } | null;
            patientName = raw?.data?.patientName || '';
          } catch { /* ignore */ }
          marks.set(key, { key, legacy: true, caseId, entityType: 'Case', entityId: caseId, patientName, text: 'Была несохранённая правка в карте.', at: 0 });
        }
      }
    }
    for (const m of [...marks.values()]) {
      if (m.legacy) continue;
      const path = m.path ?? m.field ?? '';
      const oldCase = m.key.startsWith('case:') || (m.entityType === 'Case' && path && !path.includes('.') && isPlain(m.value));
      const oldWrite = m.key.startsWith('write:Case:');
      if (oldCase || oldWrite) {
        m.legacy = true;
        m.text = 'Была несохранённая правка в карте.';
      }
    }
  } catch { /* ignore */ }
}

export function scanJournal() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(JOURNAL)) continue;
      const m = readMark(k.slice(JOURNAL.length));
      if (m?.key) { marks.set(m.key, m); persistedMarks.add(m.key); }
    }
    for (const key of [...marks.keys()]) {
      if (!persistedMarks.has(key)) continue;
      if (!localStorage.getItem(markKey(key))) { marks.delete(key); persistedMarks.delete(key); }
    }
    migrateLegacy();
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
  persistedMarks.clear();
  quotaError = '';
  emit();
}
