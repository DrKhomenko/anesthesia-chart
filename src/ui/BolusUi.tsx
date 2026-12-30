import { workingWeight } from '../db/db';
import { ChooseWeight } from './ServerConflictChoice';
import { useUnsavedMarks } from './unsaved';
import { useState } from 'react';
import { meta, uuid, type CaseRec, type Infusion } from '../db/db';
import { fmt, fmtTime, parseNum } from '../core/logic';
import {
  HYPOTENSION_HINT, anesthesiaRateHint, bolusEnd, bolusGivenMl, bolusLabel, bolusMlPerHour, bolusMlPerKg,
  bolusPlannedEnd, bolusStart, isBolusInfusion, liveBoluses, bolusBandPct, bolusShortLabel,
} from '../core/fluids';
import { TimePicker, Field } from './pickers';
import { Overlay } from './overlay';

const tm = (iso: string) => fmtTime(new Date(iso));

function rateText(inf: Infusion, weightKg: string): string {
  const mlh = bolusMlPerHour(inf);
  const perKg = bolusMlPerKg(bolusGivenMl(inf), weightKg);
  const parts: string[] = [];
  if (mlh != null) parts.push(`${fmt(mlh, 1)} мл/ч`);
  if (perKg != null) parts.push(`${fmt(perKg, 1)} мл/кг`);
  if (inf.bolus?.by?.trim()) parts.push(`ввёл: ${inf.bolus.by.trim()}`);
  return parts.join(' · ');
}

export function BolusRow({ inf, c, onEdit, onStopEarly, onDelete }: {
  inf: Infusion; c: CaseRec; onEdit: () => void; onStopEarly: () => void; onDelete: () => void;
}) {
  useUnsavedMarks();
  const end = bolusEnd(inf);
  const running = !inf.bolus?.interrupted && !!end && new Date(end).getTime() > Date.now();
  return <div className={`inf-row bolus-row ${running ? 'on' : ''}`}>
    <div className="inf-main"><b>{bolusLabel(inf)}</b></div>
    <div className="muted small">{rateText(inf, workingWeight(c) ?? '')}{workingWeight(c) === null && <> <ChooseWeight caseId={c.id} /></>}{running ? ' · идёт' : ''}</div>
    {inf.bolus?.interrupted && <div className="muted small">план: {fmt(parseNum(inf.segments.find(s => s.isBolus)?.bolusVolumeMl ?? ''), 1)} мл</div>}
    <div className="row inf-actions">
      <button type="button" className="btn sm sec" onClick={onEdit}>Изменить</button>
      {!inf.bolus?.interrupted && <button type="button" className="btn sm sec" onClick={onStopEarly}>Остановить раньше</button>}
      <button type="button" className="x" aria-label="Удалить" onClick={onDelete}>✕</button>
    </div>
  </div>;
}

export function BolusHints({ c, review }: { c: CaseRec; review: string | null }) {
  return <div className="fluid-hints muted small">
    <div>{HYPOTENSION_HINT}</div>
    <div>{anesthesiaRateHint(c.species)}</div>
    {review && <div>{review}</div>}
    <ChooseWeight caseId={c.id} />
  </div>;
}

export function BolusSheet({ c, draft, defaultLine, onCancel, onSave }: {
  c: CaseRec; draft: Infusion | null; defaultLine: number;
  onCancel: () => void; onSave: (row: Infusion) => void;
}) {
  const seg0 = draft?.segments.find(s => s.isBolus);
  const [name, setName] = useState(draft?.solutionName ?? '');
  const [ml, setMl] = useState(seg0?.bolusVolumeMl ?? '');
  const [mins, setMins] = useState(draft?.bolus?.minutes ?? '');
  const [from, setFrom] = useState(seg0?.from ?? new Date().toISOString());
  const [by, setBy] = useState(draft?.bolus?.by ?? c.anesthesiologist ?? '');
  const mlN = parseNum(ml), minN = parseNum(mins);
  const ok = !!name.trim() && mlN > 0 && minN > 0;
  useUnsavedMarks();
  const w = parseNum(workingWeight(c));
  const preview = ok ? [
    `${fmt(mlN / minN * 60, 1)} мл/ч`,
    w > 0 ? `${fmt(mlN / w, 1)} мл/кг` : null,
    `${tm(from)}–${tm(new Date(new Date(from).getTime() + minN * 60_000).toISOString())}`,
  ].filter(Boolean).join(' · ') : '';
  const commit = () => {
    if (!ok) return;
    const seg = seg0 ? { ...seg0, from, isBolus: true, bolusVolumeMl: ml.trim(), rate: '', rateUnit: 'мл/ч' }
      : { id: uuid(), from, rate: '', rateUnit: 'мл/ч', isBolus: true, bolusVolumeMl: ml.trim() };
    const bolus = { ...(draft?.bolus ?? {}), minutes: mins.trim(), by: by.trim() };
    const plannedEnd = new Date(new Date(from).getTime() + minN * 60_000).toISOString();
    const endedAt = bolus.interrupted ? draft?.endedAt ?? null : plannedEnd;
    const rec: Infusion = draft
      ? { ...draft, solutionName: name.trim(), segments: [seg, ...draft.segments.filter(s => s.id !== seg0?.id)], bolus, endedAt }
      : { ...meta(), caseId: c.id, line: defaultLine, solutionName: name.trim(), drugId: null, segments: [seg], bolus, endedAt };
    onSave(rec);
  };
  return <Overlay className="ov center" onClick={onCancel}>
    <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label={draft ? 'Болюс' : 'Новый болюс'}>
      <div className="grab" /><div className="sh">{draft ? 'Болюс' : 'Новый болюс'}</div>
      <div className="g" style={{ gap: 10 }}>
        <Field label="Раствор" value={name} name="bolus-solution" onChange={setName} placeholder="например, Рингер" />
        <div className="g g2">
          <Field label="Объём, мл" value={ml} onChange={setMl} num />
          <Field label="За сколько минут" value={mins} onChange={setMins} num />
        </div>
        <div className="g g2">
          <TimePicker label="Начало" value={from} onChange={setFrom} />
          <Field label="Кто" value={by} onChange={setBy} placeholder="инициалы" />
        </div>
        {preview && <div className="muted small">{preview}</div>}
        <ChooseWeight caseId={c.id} />
        <div className="fluid-hints muted small">
          <div>{HYPOTENSION_HINT}</div>
          <div>{anesthesiaRateHint(c.species)}</div>
        </div>
      </div>
      <div className="row sheet-actions">
        <button type="button" className="btn sec" onClick={onCancel}>Отмена</button>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn pri" disabled={!ok} onClick={commit}>Сохранить</button>
      </div>
    </div>
  </Overlay>;
}

export function BolusStopSheet({ inf, onCancel, onSave }: {
  inf: Infusion; onCancel: () => void; onSave: (row: Infusion) => void;
}) {
  const planned = inf.segments.find(s => s.isBolus)?.bolusVolumeMl ?? '';
  const [actual, setActual] = useState('');
  const [at, setAt] = useState(new Date().toISOString());
  const a = parseNum(actual);
  const st = bolusStart(inf);
  const ok = a >= 0 && actual.trim() !== '' && !!st && new Date(at).getTime() >= new Date(st).getTime();
  return <Overlay className="ov center" onClick={onCancel}>
    <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Остановить болюс раньше">
      <div className="grab" /><div className="sh">Остановить раньше · {inf.solutionName}</div>
      <div className="muted small" style={{ marginBottom: 10 }}>{bolusLabel(inf)} · план {planned} мл</div>
      <div className="g g2">
        <Field label="Фактически введено, мл" value={actual} onChange={setActual} num />
        <TimePicker label="Остановлен" value={at} onChange={setAt} />
      </div>
      <div className="row sheet-actions">
        <button type="button" className="btn sec" onClick={onCancel}>Отмена</button>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn pri" disabled={!ok} onClick={() => onSave({
          ...inf, endedAt: at, bolus: { ...(inf.bolus ?? { minutes: '' }), interrupted: true, actualMl: actual.trim(), stoppedAt: at },
        })}>Сохранить</button>
      </div>
    </div>
  </Overlay>;
}

/** Полоса болюсов под графиком показателей, на той же оси времени. */
export function BolusBands({ boluses, t0, t1, light }: { boluses: Infusion[]; t0: number; t1: number; light?: boolean }) {
  const list = liveBoluses(boluses);
  if (!list.length) return null;
  return <div className={`bolus-bands ${light ? 'light' : ''}`} aria-label="Болюсы">
    {list.map(b => {
      const p = bolusBandPct(b, t0, t1);
      if (!p) return null;
      return <div key={b.id} className="bolus-band-row">
        <div className="bolus-band-track">
          <div className="bolus-band" style={{ left: p.left + '%', width: Math.max(p.width, 1.2) + '%' }} />
        </div>
        <div className="bolus-band-lbl muted small">{bolusLabel(b)}</div>
      </div>;
    })}
  </div>;
}
