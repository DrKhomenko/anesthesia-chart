// Единая карта пациента: выбор пациента «Из ОРИТ» в шапке карты и блок «Анализы из ОРИТ».
import { useEffect, useMemo, useState } from 'react';
import type { CaseRec } from '../db/db';
import {
  applyIcuPatient, caseFrozen, filterIcuPatients, icuLabsChanged, icuLabsFromRows, icuPatientsFromRows, keyPreopMetrics, labWhen,
  labsForCase, linkedIcuPatientId, matchIcuPatient, snapshotPatch, stale24h, type IcuLabRecord, type IcuPatientCard,
  examForCase, examSnapshotPatch, examStale24h, examWhen, icuExamFromRows,
} from '../core/icuReader';
import { loadIcuRows, useIcuRows } from '../sync/icuRowsLoad';
import { Overlay } from './overlay';

const Tag = () => <span className="icu-tag">из ОРИТ</span>;
const dm = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.slice(8) + '.' + d.slice(5, 7) : '');

function Picker({ list, onPick, onClose }: { list: IcuPatientCard[]; onPick: (p: IcuPatientCard) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const found = filterIcuPatients(list, q).slice(0, 60);
  return <Overlay className="ov" onClick={onClose}>
    <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Пациент из ОРИТ">
      <div className="grab" />
      <div className="sh">Пациент из ОРИТ</div>
      <div className="field"><input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Кличка, код или владелец" style={{ fontSize: 16 }} /></div>
      <div className="list" style={{ marginTop: 10 }}>
        {found.map(p => <button key={p.patientId} className="card casecard" onClick={() => { onPick(p); onClose(); }}>
          <b>{p.name || 'Без клички'}{p.code ? <span className="muted" style={{ fontWeight: 400 }}> · {p.code}</span> : null}</b>
          <span className="muted">{[p.species, p.weightKg && `${p.weightKg.replace('.', ',')} кг`, p.age, p.ownerName].filter(Boolean).join(' · ')}</span>
          <span className="muted small">{p.dayDate ? `лист ${dm(p.dayDate)}` : 'листов нет'}{p.closed ? ' · выписан' : ''}</span>
        </button>)}
        {found.length === 0 && <div className="muted">{list.length ? 'Никого не найдено' : 'Список пациентов ОРИТ ещё не загружен'}</div>}
      </div>
    </div>
  </Overlay>;
}

/** Строка «Из ОРИТ» в шапке пациента: выбор пациента ОРИТ и «Обновить из ОРИТ». На завершённой карте только подпись связи. */
export function IcuPatientPicker({ c, update }: { c: CaseRec; update: (p: Partial<CaseRec>) => void }) {
  const frozen = caseFrozen(c);
  const linkedId = linkedIcuPatientId(c);
  const st = useIcuRows(!frozen || !!linkedId);
  const [open, setOpen] = useState(false);
  const list = st.rows ? icuPatientsFromRows(st.rows) : [];
  const linked = linkedId ? list.find(p => p.patientId === linkedId) ?? matchIcuPatient(list, { code: c.icuLink?.code }) : null;

  // Карта, начатая по ссылке из ОРИТ: привязать пациента по id/коду (поля уже заполнены из ссылки, пустые дозаполняются).
  useEffect(() => {
    if (frozen || !st.rows) return;
    // Уже привязанная карта: дозаполнить только пустой «Диагноз» (ручной текст не трогаем).
    if (linkedId) {
      if (c.diagnosis.trim()) return;
      const p = matchIcuPatient(icuPatientsFromRows(st.rows), { patientId: linkedId, code: c.icuLink?.code });
      if (p?.problems) update({ diagnosis: p.problems });
      return;
    }
    if (!c.icuLink) return;
    const p = matchIcuPatient(icuPatientsFromRows(st.rows), { patientId: c.icuLink.patientId, code: c.icuLink.code });
    if (p) update(applyIcuPatient(c, p, 'fill'));
  }, [st.rows, c.id, frozen, linkedId, c.diagnosis]);

  if (frozen) return linkedId ? <div className="muted small" style={{ marginBottom: 10 }}>Пациент ОРИТ{linked?.code || c.icuLink?.code ? ` · код ${linked?.code || c.icuLink?.code}` : ''} · карта завершена, данные зафиксированы</div> : null;
  return <div className="row" style={{ marginBottom: 10, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
    {linkedId
      ? <span className="muted small">Пациент ОРИТ{linked ? `: ${linked.name}${linked.code ? ' · ' + linked.code : ''}` : ''} <Tag /></span>
      : <button className="btn sm sec" onClick={() => { setOpen(true); void loadIcuRows(); }}>Из ОРИТ</button>}
    {linkedId && <button className="btn sm sec" disabled={!linked} onClick={() => linked && update(applyIcuPatient(c, linked, 'refresh'))}>Обновить из ОРИТ</button>}
    {linkedId && !c.icuLink && <button className="link small" onClick={() => setOpen(true)}>другой пациент</button>}
    {!st.rows && st.problem && <span className="muted small">ОРИТ недоступен: {st.problem}</span>}
    {open && <Picker list={list} onClose={() => setOpen(false)} onPick={p => update(applyIcuPatient(c, p, 'fill'))} />}
  </div>;
}

function Panels({ labs }: { labs: IcuLabRecord[] }) {
  return <>{labs.map((l, i) => <div key={i} className="icu-lab">
    <div className="muted small">{labWhen(l)}</div>
    {l.panels.length === 0 && <div className="icu-lab-text">{l.text}</div>}
    {l.panels.map((p, j) => <div key={j}>
      <div className="muted small" style={{ marginTop: 6 }}>{p.label}{p.title ? ` · ${p.title}` : ''}{p.text ? ` · ${p.text}` : ''}</div>
      <div className="icu-lab-grid">{p.items.map((it, k) => <div key={k} className="icu-lab-item">
        <span className="fl">{it.code}</span>
        <b>{it.error ? 'ошибка прибора' : it.value || '—'}{!it.error && it.unit ? <small> {it.unit}</small> : null}{it.flag ? <small className="icu-flag"> {it.flag}</small> : null}</b>
        {it.ref && <span className="muted small">реф. {it.ref}</span>}
      </div>)}</div>
    </div>)}
  </div>)}</>;
}

/** «Анализы из ОРИТ»: снимок в карте (в завершённой — только он), ключевые показатели, все панели по раскрытию. */
export function IcuLabsSnapshotBlock({ c, update }: { c: CaseRec; update: (p: Partial<CaseRec>) => void }) {
  const frozen = caseFrozen(c);
  const pid = linkedIcuPatientId(c);
  const st = useIcuRows(!!pid && !frozen);
  const live = useMemo(() => (pid && st.rows && !frozen ? icuLabsFromRows(st.rows, pid) : null), [pid, st.rows, frozen]);

  // Активная карта без снимка: сохранить первый снимок. Дальше — только по «Обновить из ОРИТ».
  useEffect(() => {
    if (frozen || !pid || !live || c.icuLabsSnapshot?.patientId === pid) return;
    const p = snapshotPatch(c, pid, live);
    if (p) update(p);
  }, [live, pid, frozen, c.icuLabsSnapshot, c.id]);

  if (!pid && !c.icuLabsSnapshot) return null;
  const labs = labsForCase(c, live);
  const changed = !frozen && icuLabsChanged(c, live);
  const refresh = () => { if (frozen || !live || !pid) return; const p = snapshotPatch(c, pid, live); if (p) update(p); };
  const keys = keyPreopMetrics(labs);
  const newest = labs[0];
  return <section className="card icu-labs"><div className="h">Анализы из ОРИТ
    <span className="r">{!frozen && pid && <button className="btn sm sec" disabled={!live} onClick={refresh}>Обновить из ОРИТ</button>}</span></div>
    {labs.length === 0 && <div className="muted small">{frozen ? 'Снимок анализов из ОРИТ не сохранён.' : !st.rows ? (st.problem ? `ОРИТ недоступен: ${st.problem}` : 'Загружаю…') : 'В ОРИТ анализов этого пациента нет.'}</div>}
    {newest && <div className="muted small">последний забор {labWhen(newest)}{stale24h(newest) ? <span className="icu-stale"> &gt;24 ч</span> : null}
      {frozen && c.icuLabsSnapshot ? ' · снимок на момент наркоза' : ''}{changed ? ' · в ОРИТ есть новые данные' : ''}</div>}
    {keys.length > 0 && <div className="icu-lab-grid">{keys.map(k => <div key={k.key} className="icu-lab-item">
      <span className="fl">{k.label}</span>
      <b className={k.arrow ? 'icu-out' : ''}>{k.value}{k.arrow ? ` ${k.arrow}` : ''}{k.unit ? <small> {k.unit}</small> : null}</b>
    </div>)}</div>}
    {labs.length > 0 && <details style={{ marginTop: 8 }}><summary className="link small">Все панели ({labs.length})</summary><Panels labs={labs} /></details>}
  </section>;
}

/** «Последние физикальные из ОРИТ»: снимок в карте, у каждого показателя — время замера. «Исходные показатели» карты не меняются. */
export function IcuExamBlock({ c, update }: { c: CaseRec; update: (p: Partial<CaseRec>) => void }) {
  const frozen = caseFrozen(c);
  const pid = linkedIcuPatientId(c);
  const st = useIcuRows(!!pid && !frozen);
  const live = useMemo(() => (pid && st.rows && !frozen ? icuExamFromRows(st.rows, pid) : null), [pid, st.rows, frozen]);

  // Активная карта без снимка: сохранить первый снимок. Дальше — только по «Обновить из ОРИТ».
  useEffect(() => {
    if (frozen || !pid || !live || c.icuExamSnapshot?.patientId === pid) return;
    const p = examSnapshotPatch(c, pid, live);
    if (p) update(p);
  }, [live, pid, frozen, c.icuExamSnapshot, c.id]);

  if (!pid && !c.icuExamSnapshot) return null;
  const items = examForCase(c, live);
  const changed = !frozen && !!live && !!c.icuExamSnapshot && JSON.stringify(live) !== JSON.stringify(c.icuExamSnapshot.items);
  const refresh = () => { if (frozen || !live || !pid) return; const p = examSnapshotPatch(c, pid, live); if (p) update(p); };
  return <section className="card icu-labs"><div className="h">Последние физикальные из ОРИТ
    <span className="r">{!frozen && pid && <button className="btn sm sec" disabled={!live} onClick={refresh}>Обновить из ОРИТ</button>}</span></div>
    {items.length === 0 && <div className="muted small">{frozen ? 'Снимок физикальных из ОРИТ не сохранён.' : !st.rows ? (st.problem ? `ОРИТ недоступен: ${st.problem}` : 'Загружаю…') : 'В мониторинге ОРИТ записей этого пациента нет.'}</div>}
    {items.length > 0 && <div className="icu-lab-grid">{items.map(it => <div key={it.key} className="icu-lab-item">
      <span className="fl">{it.label}</span>
      <b>{it.value}{it.unit ? <small> {it.unit}</small> : null}</b>
      <span className="muted small">{examWhen(it.at)}{examStale24h(it.at) ? <span className="icu-stale"> &gt;24 ч</span> : null}</span>
    </div>)}</div>}
    <div className="muted small" style={{ marginTop: 8 }}>Время — час клетки листа ОРИТ.{frozen && c.icuExamSnapshot ? ' Снимок на момент наркоза.' : ''}{changed ? ' В ОРИТ есть новые данные.' : ''} «Исходные показатели» заполняются вручную.</div>
  </section>;
}
