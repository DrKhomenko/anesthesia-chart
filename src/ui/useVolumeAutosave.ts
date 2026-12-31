import { VOLUME_RESOLVED } from './volumeRecovery';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { DrugAdmin } from '../db/db';
import { advanceBase, baseOf, isVolumeConflict, parseVolumeDraft, rawVolumeDraft, VolumeConflictError, type VolumeBase } from '../db/volumeBase';
import { parseNum } from '../core/logic';
import { DRAFT_PREFIX, removeDraft, writeDraft } from './domDraft';
import { beginWrite, endWrite, setDraftUnsaved } from './unsaved';
import { registerCaseFlusher } from './useCase';

export type AdminPatch = (p: Partial<DrugAdmin>, reason?: string | null, base?: VolumeBase) => unknown;

type Edit = { id: string; volume: string; reason: string; volDirty: boolean; reasonDirty: boolean; originalReason: string | null; save: AdminPatch; op: string | null; base?: VolumeBase; legacyTime?: number; cancelled?: boolean; timer?: ReturnType<typeof setTimeout>; failed?: boolean };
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
      const writing = Promise.resolve(e.save(patch, 'ручная правка объёма', e.base));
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
        } catch (err) {
          if (err instanceof VolumeConflictError) {
            // UI-колбэк скрывает ошибку; состояние определяется сохранённым черновиком.
            setDraftUnsaved(DRAFT_PREFIX + k, true, err.message);
            if (e.op) { endWrite(e.op, true); e.op = null; }
            setError('');
            return;
          }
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
    const existing = parseVolumeDraft(rawVolumeDraft(a.id));
    if (existing && isVolumeConflict(a, existing)) return;
    if (prev) clearTimeout(prev.timer);
    let base: VolumeBase | undefined;
    if (existing) base = existing.base;
    else if (prev?.base) base = advanceBase(a.id, prev.base);
    else base = advanceBase(a.id, baseOf(a));
    const e: Edit = {
      id: a.id,
      volume: restored ? restored.volume ?? value : field === 'volume' ? value : prev?.volDirty ? prev.volume : volume,
      reason: restored ? restored.reason ?? '' : field === 'reason' ? value : prev?.reasonDirty ? prev.reason : reason,
      volDirty: restored ? !!restored.volDirty : field === 'volume' || !!prev?.volDirty,
      reasonDirty: restored ? !!restored.reasonDirty : field === 'reason' || !!prev?.reasonDirty,
      originalReason: a.overrideReason ?? null,
      save: onPatch,
      op: null,
      base,
      ...(existing && !existing.base ? { legacyTime: existing.t } : {}),
    };
    if (prev?.op) { e.op = prev.op; prev.op = null; } else e.op = beginWrite('Volume:' + a.id);
    writeDraft(keyOf(a.id), { t: e.legacyTime ?? Date.now(), fields: { volume: e.volume, reason: e.reason, volDirty: e.volDirty ? '1' : '', reasonDirty: e.reasonDirty ? '1' : '' }, checks: {}, chips: [], ...(e.base ? { base: e.base } : {}) });
    pending.current.set(a.id, e);
    last.current.set(a.id, e);
    setVol(e.volume); setReason(e.reason);
    setError(e.volDirty && !valid(e.volume) && !focused.current ? INVALID : '');
    e.timer = setTimeout(() => { void flushRef.current(); }, 400);
  };
  const changeRef = useRef(change);
  changeRef.current = change;

  useEffect(() => {
    const stored = parseVolumeDraft(rawVolumeDraft(a.id));
    const d = stored?.fields;
    if (d && a.manualOverride && a.volumeBasis !== 'unconfirmed' && !last.current.has(a.id) && !isVolumeConflict(a, stored)) changeRef.current('volume', d.volume ?? '', d);
    // Только при открытии введения.
  }, [a.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentA = useRef(a);
  currentA.current = a;
  useEffect(() => {
    const resolved = (event: Event) => {
      const { id, row } = (event as CustomEvent<{ id: string; row: DrugAdmin }>).detail;
      if (id !== currentA.current.id) return;
      const e = pending.current.get(id) ?? last.current.get(id);
      clearTimeout(e?.timer);
      const op = last.current.get(id)?.op;
      if (op) endWrite(op, true);
      pending.current.delete(id);
      last.current.delete(id);
      setVol(row.volumeMl != null ? String(row.volumeMl).replace('.', ',') : '');
      setReason(row.overrideReason ?? '');
      setError('');
    };
    window.addEventListener(VOLUME_RESOLVED, resolved);
    return () => window.removeEventListener(VOLUME_RESOLVED, resolved);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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

  const conflict = isVolumeConflict(a, parseVolumeDraft(rawVolumeDraft(a.id)));
  const busy = () => !conflict && (focused.current || pending.current.has(a.id) || last.current.has(a.id));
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
  return { change, flush, busy, focused, blur, error, conflict };
}
