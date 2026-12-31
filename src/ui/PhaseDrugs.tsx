import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, patchDrugAdmin, saveWithAudit, softDelete, newDrugAdmin, newNamedDrugAdmin, recalcAdmin, workingWeight, type CaseRec, type Drug, type DrugAdmin, type DrugPhase } from '../db/db';
import { fmt, parseNum } from '../core/logic';
import { TimePicker, Field } from './pickers';
import { AdminRow, CalcCard, CONC, DoseBlock, ROUTES, ROUTE_CHIP } from './PremedScreen';
import type { SaveState } from './App';
import { requestTimerStart } from './timerStart';
import { formatInterval, parseIntervalMin } from '../core/timers';
import { Overlay } from './overlay';
import { VolumeConflictError } from '../db/volumeBase';
import { useDrugChoices } from './icuDrugChoices';
import { icuConcLabel, isIcuDrug } from '../core/icuDrugs';
import { normalizeDrugName } from '../core/formulary';

/** Препараты одного этапа (индукция, пробуждение…) — те же строки, расчёт мг/мл и список доз, что в премедикации. */
export function PhaseDrugs({ c, phase, title, onSaved, emptyText }: { c: CaseRec; phase: DrugPhase; title: string; onSaved: (s: SaveState) => void; emptyText?: string }) {
  const drugs = useLiveQuery(() => db.drugs.filter(d => !d.deletedAt && d.isActive).sortBy('name'), []) ?? [];
  const admins = useLiveQuery(async () => {
    const rows = await db.drugAdmins.where('caseId').equals(c.id).filter(a => !a.deletedAt && a.phase === phase).toArray();
    return rows.sort((a, b) => a.givenAt.localeCompare(b.givenAt) || a.createdAt.localeCompare(b.createdAt));
  }, [c.id, phase]) ?? [];
  const [selId, setSelId] = useState<string | null>(null);
  const [pick, setPick] = useState(false);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ admin: DrugAdmin; intervalMin: number } | null>(null);
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const a of admins) seen.current.add(a.id);
    if (selId && seen.current.has(selId) && !admins.some(a => a.id === selId)) setSelId(null);
  }, [admins, selId]);
  const selected = admins.find(a => a.id === selId) ?? null;
  const formulary = selected ? drugs.find(d => d.id === selected.drugId) : undefined;
  const persist = async (row: DrugAdmin, reason?: string | null) => {
    onSaved('saving');
    const saved = await saveWithAudit(db.drugAdmins, 'DrugAdmin', row, { caseId: c.id, reason: reason ?? null });
    onSaved('saved');
    return saved;
  };
  const patch = async (row: DrugAdmin, p: Partial<DrugAdmin>, reason?: string | null, base?: import('../db/volumeBase').VolumeBase) => {
    onSaved('saving');
    try {
      const saved = await patchDrugAdmin(row, p, workingWeight(c) ?? '', c.id, reason, base ? { base } : undefined);
      onSaved('saved');
      return saved;
    } catch (e) { onSaved('failed'); if (e instanceof VolumeConflictError) throw e; /* Ошибка показана через реестр несохранённых изменений. */ }
  };
  const addDrug = async (d: Drug) => {
    const row = newDrugAdmin(c, d, { phase });
    await persist(row);
    setSelId(row.id); setPick(false); setQ(''); setAdding(null);
    const iv = parseIntervalMin(d.repeatIntervalMin);
    setOffer(iv ? { admin: row, intervalMin: iv } : null);
  };
  const addNamed = async (name: string) => {
    const row = newNamedDrugAdmin(c, name, { phase });
    await persist(row);
    setSelId(row.id); setPick(false); setQ(''); setAdding(null);
    setOffer(null);
  };
  const nq = q.trim().toLowerCase();
  const filtered = useDrugChoices(drugs, q);
  const canAddName = !!q.trim() && !filtered.some(d => normalizeDrugName(d.name) === normalizeDrugName(q));
  const recentFor = (drugId: string) => [...new Set(admins.filter(a => a.drugId === drugId && parseNum(a.doseValue) > 0).map(a => parseNum(a.doseValue)))];

  return <>
    <section className="card" style={{ paddingBottom: 12 }}>
      <div className="h">{title}
        <button className="link" onClick={() => { setPick(true); setAdding(null); }}>+ Препарат</button></div>
      {admins.length > 0 && <div className="phead">
        <span>Препарат</span><span>мг/кг</span><span>мл</span><span>Всего, мг</span><span>мг/мл</span>
        <span>Путь</span><span>Время</span><span className="hid">Кто</span></div>}
      <div className="g" style={{ gap: 8 }}>
        {admins.map(a => <AdminRow key={a.id} a={a} on={a.id === selected?.id} onSelect={() => setSelId(a.id === selId ? null : a.id)} onTimer={() => requestTimerStart({ type: 'repeat', admin: a, intervalMin: drugs.find(d => d.id === a.drugId)?.repeatIntervalMin })} />)}
        {admins.length === 0 && <div className="muted small">{emptyText ?? 'Пока нет препаратов.'}</div>}
        {offer && <div className="tmr-offer">Напомнить каждые {formatInterval(offer.intervalMin)}?
          <button type="button" className="btn sm pri" onClick={() => { requestTimerStart({ type: 'repeat', admin: offer.admin, intervalMin: offer.intervalMin }); setOffer(null); }}>Запустить</button>
          <button type="button" className="btn sm sec" onClick={() => setOffer(null)}>Нет</button></div>}
        <div className="chipbar">
          {drugs.map(d => <button key={d.id} className="chip" onClick={() => void addDrug(d)}>{d.name}</button>)}
          <button className="chip add" onClick={() => { setPick(true); setAdding(null); }}>+ Другой препарат</button>
        </div>
      </div>
    </section>
    {selected && <section className="card">
      <div className="h">{selected.drugNameSnapshot}
        <button type="button" className="link" onClick={() => requestTimerStart({ type: 'repeat', admin: selected, intervalMin: formulary?.repeatIntervalMin })}>⏱ Таймер</button>
        <button className="link" onClick={() => { if (confirm(`Убрать «${selected.drugNameSnapshot}» из карты?`)) void (async () => { onSaved('saving'); await softDelete(db.drugAdmins, 'DrugAdmin', selected.id); onSaved('saved'); })(); }}>Удалить</button></div>
      <div className="seg">{ROUTES.map(r => <button key={r} className={selected.route === r ? 'on' : ''} onClick={() => void patch(selected, { route: r })}>{ROUTE_CHIP[r]} · {r}</button>)}</div>
      <div className="g g2" style={{ marginTop: 14 }}>
        <TimePicker label="Время введения" value={selected.givenAt} onChange={iso => void patch(selected, { givenAt: iso })} />
        <Field label="Ввёл" value={selected.givenBy} onChange={v => void patch(selected, { givenBy: v })} placeholder="фамилия" />
      </div>
      <DoseBlock a={selected} weightKg={workingWeight(c)} onPatch={p => void patch(selected, p)}
        min={formulary?.minDose} max={formulary?.maxDose} recent={recentFor(selected.drugId)} />
    </section>}
    {selected && <CalcCard key={selected.id} a={selected} weightKg={workingWeight(c)} onPatch={(p, reason, base) => patch(selected, p, reason, base)} />}
    {pick && <Overlay className="ov" onClick={() => { setPick(false); setAdding(null); }}>
      <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Препарат">
        <div className="grab" /><div className="sh">Выбрать препарат</div>
        <label className="field" style={{ marginBottom: 10 }}><span className="fl">Поиск или новое название</span>
          <input autoFocus value={q} placeholder="название" onChange={e => setQ(e.target.value)} /></label>
        <div className="timelist" style={{ maxHeight: '36vh' }}>
          {filtered.map(d => <button key={d.id} onClick={() => void addDrug(d)}>{d.name} <span className="muted small">{d.genericName}{d.defaultConcentration != null ? ` · ${fmt(d.defaultConcentration, 3)} ${CONC[d.concentrationUnit]}` : ''} </span>{isIcuDrug(d) && <span className="icu-tag">ОРИТ</span>}{isIcuDrug(d) && d.icuConcUnsupported ? <span className="muted small"> · {icuConcLabel(d)}</span> : null}</button>)}
          {filtered.length === 0 && !canAddName && <div className="muted" style={{ padding: 16, textAlign: 'center' }}>Справочник пуст или ничего не найдено.</div>}
        </div>
        {canAddName && <button className="btn pri" style={{ width: '100%', marginTop: 12 }} onClick={() => void addNamed(q.trim())}>+ Записать «{q.trim()}» в этот наркоз</button>}
      </div>
    </Overlay>}
  </>;
}
