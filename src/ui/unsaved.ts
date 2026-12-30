import { useSyncExternalStore } from 'react';
import type { SaveState } from './App';

/** Общий реестр несохранённого: операции записи и черновики. Успех одной записи не снимает сбой другой. */
type Op = { state: 'saving' | 'failed'; group: string };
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
    // Успех снимает только прежние сбои той же записи, а не чужие.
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
  let failed = drafts.size > 0;
  for (const op of ops.values()) {
    if (op.state === 'saving') saving = true;
    else failed = true;
  }
  if (saving) return 'saving';
  if (failed) return 'failed';
  return 'saved';
}

export function unsavedNotes(): string[] {
  return [...new Set(drafts.values())];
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

export function resetUnsavedForTests() {
  ops.clear();
  drafts.clear();
  emit();
}
