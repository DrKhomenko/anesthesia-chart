// Диагноз и анализы из связанного листа ОРИТ — только чтение, с пометкой «из ОРИТ».
import type { CaseRec } from '../db/db';
import { diagnosisView, hasIcuLabs, icuLabWhen, type IcuClinical } from '../core/icuClinical';
import { Field } from './pickers';

const Tag = () => <span className="icu-tag">из ОРИТ</span>;

/** Блок «Диагноз и операция»: при связи и диагнозе в ОРИТ диагноз показывается из ОРИТ, ручной ввод не дублируется.
 *  Если в карте раньше был введён свой диагноз и он отличается — он остаётся виден строкой ниже (ничего не стирается). */
export function DiagnosisBlock({ c, icu, onDiagnosis, onOperation }: { c: CaseRec; icu: IcuClinical | null; onDiagnosis: (v: string) => void; onOperation: (v: string) => void }) {
  const dv = diagnosisView(c.diagnosis, icu, !!c.icuLink);
  return <section className="card"><div className="h">Диагноз и операция</div><div className="g">
    {dv.fromIcu
      ? <div className="field icu-ro"><span className="fl">Диагноз <Tag /></span><b className="icu-ro-v">{dv.text}</b>
        {icu?.chronic && <span className="muted small">хронические: {icu.chronic}</span>}
        {dv.manualKept && <span className="muted small">в карте было записано: {dv.manualKept}</span>}</div>
      : <Field label="Диагноз" value={c.diagnosis} onChange={onDiagnosis} />}
    <Field label="Операция" value={c.operation} onChange={onOperation} /></div>
    {c.icuLink && !dv.fromIcu && icu?.chronic && <div className="muted small" style={{ marginTop: 8 }}>Хронические проблемы <Tag /> {icu.chronic}</div>}
  </section>;
}

/** Анализы из листа ОРИТ, только чтение. Значения, единицы, референс и метки — как записаны в ОРИТ (с бланка анализатора). */
export function IcuLabsBlock({ icu }: { icu: IcuClinical | null }) {
  if (!hasIcuLabs(icu)) return null;
  return <section className="card icu-labs"><div className="h">Анализы <Tag /></div>
    {icu!.labs.map((l, i) => <div key={i} className="icu-lab">
      <div className="muted small">{icuLabWhen(l)}{l.panels.length ? ' · ' + [...new Set(l.panels.map(p => p.analyzerLabel))].join(', ') : ''}</div>
      {l.panels.length === 0 && <div className="icu-lab-text">{l.text}</div>}
      {l.panels.map((p, j) => <div key={j} className="icu-lab-grid">
        {p.items.map((it, k) => <div key={k} className="icu-lab-item">
          <span className="fl">{it.code}</span>
          <b>{it.error ? 'ошибка прибора' : it.value || '—'}{!it.error && it.unit ? <small> {it.unit}</small> : null}{it.flag ? <small className="icu-flag"> {it.flag}</small> : null}</b>
          {it.ref && <span className="muted small">реф. {it.ref}</span>}
        </div>)}
      </div>)}
    </div>)}
  </section>;
}

/** Все ли поля «Анализы перед операцией» в карте пустые. */
export function preopLabsEmpty(c: CaseRec): boolean {
  return Object.values(c.preopLabs ?? {}).every(v => v == null || String(v).trim() === '');
}
