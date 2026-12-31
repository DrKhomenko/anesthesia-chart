import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { DrugAdmin } from '../db/db';
import { baseOf, isVolumeConflict, parseVolumeDraft, rawVolumeDraft, VolumeConflictError } from '../db/volumeBase';
import { parseNum } from '../core/logic';
import { useUnsavedMarks, useUnsavedNotes, useUnsavedState } from './unsaved';
import { volumeConflicts, resolveVolumeConflict, VOLUME_DRAFT_PREFIX } from './volumeRecovery';

export const RESOLVE_FIRST = 'Сначала решите расхождение';

export function useVolumeConflicts(): string[] {
  useUnsavedMarks();
  useUnsavedNotes();
  useUnsavedState();
  let snapshot = '';
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(VOLUME_DRAFT_PREFIX)) snapshot += JSON.stringify([k, localStorage.getItem(k)]);
    }
  } catch { /* хранилище недоступно */ }
  const rows = useLiveQuery(async () => snapshot ? (await volumeConflicts()).map(x => x.a.caseId + '|' + x.a.id) : [], [snapshot]);
  return snapshot ? rows ?? [] : [];
}

const show = (v: string | number | null | undefined) => {
  if (v == null || v === '') return '—';
  const n = parseNum(v);
  return Number.isFinite(n) ? String(n).replace('.', ',') : String(v);
};
const time = (v: string | number) => {
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return 'время неизвестно';
  const today = d.toDateString() === new Date().toDateString();
  return <><span className={today ? 'volume-conflict-today' : undefined}>{d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}, </span>{d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</>;
};

export function VolumeConflict({ a }: { a: DrugAdmin }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const raw = rawVolumeDraft(a.id);
  const d = parseVolumeDraft(raw);
  if (raw === null || !d || !isVolumeConflict(a, d)) return null;
  const local = show(!d.fields?.volDirty && d.fields?.reasonDirty ? a.volumeMl : d.fields?.volume);
  const stored = show(a.volumeMl);
  const dbTime = Date.parse(a.updatedAt);
  const localNewer = d.t > dbTime;
  const dbNewer = dbTime >= d.t || !Number.isFinite(d.t);
  const choose = async (choice: 'local' | 'db') => {
    if (busy) return;
    setBusy(true); setError('');
    try { await resolveVolumeConflict(a.id, choice, baseOf(a), raw); }
    catch (e) {
      setError(e instanceof VolumeConflictError ? 'Значения изменились. Проверьте их и выберите ещё раз.'
        : 'Выбор не сохранён. Черновик остаётся на устройстве. Попробуйте ещё раз.');
    } finally { setBusy(false); }
  };
  return <div className="volume-conflict" role="group" aria-label={'Расхождение объёма: ' + a.drugNameSnapshot}>
    <div className="volume-conflict-value">На устройстве: {local} мл <span className="muted">· {time(d.t)}</span>{localNewer && <span aria-label=" новее"> ↑</span>}</div>
    <div className="volume-conflict-value">В базе (новее): {stored} мл <span className="muted">· {time(a.updatedAt)}</span>{dbNewer && <span aria-label=" новее"> ↑</span>}</div>
    {d.fields?.reasonDirty && <div className="muted small">Причина на устройстве: {d.fields.reason || '—'} · в базе: {a.overrideReason || '—'}</div>}
    <div className="volume-conflict-actions">
      <button type="button" className="btn sec" disabled={busy} onClick={() => void choose('local')}>Оставить {local}</button>
      <button type="button" className="btn sec" disabled={busy} onClick={() => void choose('db')}>Взять {stored}</button>
    </div>
    {error && <div role="alert" className="muted small">{error}</div>}
  </div>;
}
