import type { GasChoice } from '../core/gas';
import type { DrugPhase } from '../db/db';
import type { FieldTouch } from '../core/quickEntry';
import type { DrugDraft } from './DictationReview';

const PREFIX = 'anes.draft.';
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;

export interface QeDraftData {
  draftId?: string;
  dictDraftId?: string;
  gas?: GasChoice | null;
  at?: string;
  idx?: number;
  draft: Record<string, string>;
  touch?: Record<string, FieldTouch>;
  mapManual?: boolean;
  voiceText?: string;
  dictPhase?: DrugPhase;
  dictPhaseTouched?: boolean;
  dictRemoved?: number[];
  dictDrafts?: Record<number, DrugDraft>;
  dictAccepted?: number[];
}

export function readQeDraft(key: string): { t: number; data: QeDraftData } | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const d = JSON.parse(raw) as { t: number; data: QeDraftData };
    if (!d || typeof d.t !== 'number' || !d.data || Date.now() - d.t > MAX_AGE_MS) { localStorage.removeItem(PREFIX + key); return null; }
    return d;
  } catch { return null; }
}
export function writeQeDraft(key: string, data: QeDraftData): void {
  try { localStorage.setItem(PREFIX + key, JSON.stringify({ t: Date.now(), data })); } catch { /* ignore */ }
}
export function clearQeDraft(key: string): void {
  try { localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
}
export function isQeDraftEmpty(d: QeDraftData): boolean {
  const touched = Object.values(d.touch ?? {}).some(t => t === 'edited' || t === 'cleared');
  return !touched && !(d.voiceText ?? '').trim() && !Object.values(d.draft ?? {}).some(v => (v ?? '').trim() !== '');
}

/** Черновик «Новой записи» этой карты, если он есть (для строки на экране карты). */
export function caseQeDraft(caseId: string): { t: number } | null {
  const d = readQeDraft(`qe|${caseId}`);
  return d && !isQeDraftEmpty(d.data) ? { t: d.t } : null;
}
