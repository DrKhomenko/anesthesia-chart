import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DrugAdmin } from '../db/db';
import { parseNum } from '../core/logic';
import { DRAFT_PREFIX, readDraft, removeDraft, writeDraft } from './domDraft';
import { beginWrite, endWrite, setDraftUnsaved } from './unsaved';
import { registerCaseFlusher } from './useCase';

export type AdminPatch = (p: Partial<DrugAdmin>, reason?: string | null) => unknown;
type Edit = { id: string; volume: string; reason: string; volDirty: boolean; reasonDirty: boolean; originalReason: string | null; save: AdminPatch; op: string | null; timer?: ReturnType<typeof setTimeout>; failed?: boolean };
const keyOf = (id: string) => 'manual-volume:' + id;
const valid = (s: string) => { const n = parseNum(s); return Number.isFinite(n) && n >= 0; };
const INVALID = 'Объём не сохранён: введите число 0 или больше.';

/** Объём и причина: черновик сразу, запись в карту с паузой и при уходе со страницы. */
export function useVolumeAutosave(a: DrugAdmin, onPatch: AdminPatch, volume: string, reason: string,
  setVol: Dispatch<SetStateAction<string>>, setReason: Dispatch<SetStateAction<string>>) {
  const pending = useRef(new Map<string, Edit>());
  const last = useRef(new Map<string, Edit>());
  const chain = useRef<Promise<void>>(Promise.resolve());
  const focused = useRef(false);
  const [error, setError] = useState('');

  const flush = (): Promise<void> => {
    for (const [id, e] of pending.current) {
      clearTimeout(e.timer);
      pending.current.delete(id);
      const k = keyOf(id);
      const invalid = e.volDirty && !valid(e.volume);
      const patch: Partial<DrugAdmin> = { manualOverride: true };
      if (e.volDirty && !invalid) {
        patch.volumeMl = parseNum(e.volume);
        patch.overrideReason = e.reasonDirty ? e.reason : e.reason || e.originalReason;
      }
      if (e.reasonDirty) patch.overrideReason = e.reason;
      if (invalid) {
        setDraftUnsaved(DRAFT_PREFIX + k, true, INVALID);
        if (e.op) { endWrite(e.op, true); e.op = null; }
        if (!e.reasonDirty) continue;
      }
      const writing = Promise.resolve(e.save(patch, 'ручная правка объёма'));
      const job = (async () => {
        try {
          const saved = await writing;
          if (saved === undefined) throw new Error('write failed');
          if (last.current.get(id) === e && !invalid) {
            removeDraft(k);
            last.current.delete(id);
            setError('');
          }
          if (e.op) endWrite(e.op, true);
        } catch {
          e.failed = true;
          setDraftUnsaved(DRAFT_PREFIX + k, true, 'Объём препарата не сохранён.');
          if (e.op) endWrite(e.op, false);
          setError('Объём не сохранён. Введите его ещё раз.');
        }
      })();
      chain.current = Promise.all([chain.current, job]).then(() => undefined);
    }
    return chain.current;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const change = (field: 'volume' | 'reason', value: string, restored?: Record<string, string>) => {
    const prev = last.current.get(a.id);
    if (prev) clearTimeout(prev.timer);
    const e: Edit = {
      id: a.id,
      volume: restored ? restored.volume ?? value : field === 'volume' ? value : prev?.volDirty ? prev.volume : volume,
      reason: restored ? restored.reason ?? '' : field === 'reason' ? value : prev?.reasonDirty ? prev.reason : reason,
      volDirty: restored ? !!restored.volDirty : field === 'volume' || !!prev?.volDirty,
      reasonDirty: restored ? !!restored.reasonDirty : field === 'reason' || !!prev?.reasonDirty,
      originalReason: a.overrideReason ?? null,
      save: onPatch,
      op: null,
    };
    if (prev?.op) { e.op = prev.op; prev.op = null; } else e.op = beginWrite('Volume:' + a.id);
    writeDraft(keyOf(a.id), { t: Date.now(), fields: { volume: e.volume, reason: e.reason, volDirty: e.volDirty ? '1' : '', reasonDirty: e.reasonDirty ? '1' : '' }, checks: {}, chips: [] });
    pending.current.set(a.id, e);
    last.current.set(a.id, e);
    setVol(e.volume); setReason(e.reason);
    setError(e.volDirty && !valid(e.volume) && !focused.current ? INVALID : '');
    e.timer = setTimeout(() => { void flushRef.current(); }, 400);
  };
  const changeRef = useRef(change);
  changeRef.current = change;

  useEffect(() => {
    const d = readDraft(keyOf(a.id))?.fields;
    if (d && a.manualOverride && a.volumeBasis !== 'unconfirmed' && !last.current.has(a.id)) changeRef.current('volume', d.volume ?? '', d);
    // Только при открытии введения.
  }, [a.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const hide = () => { void flushRef.current(); };
    const vis = () => { if (document.visibilityState === 'hidden') hide(); };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', vis);
    const unregister = registerCaseFlusher(() => flushRef.current());
    return () => {
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', vis);
      unregister();
      hide();
    };
  }, []);

  const busy = () => focused.current || pending.current.has(a.id) || last.current.has(a.id);
  const blur = () => {
    focused.current = false;
    const e = last.current.get(a.id);
    if (e?.volDirty && !valid(e.volume)) setError(INVALID);
    else if (e?.failed) {
      e.failed = false;
      e.op ??= beginWrite('Volume:' + a.id);
      pending.current.set(a.id, e);
    }
    void flushRef.current();
  };
  return { change, flush, busy, focused, blur, error };
}
