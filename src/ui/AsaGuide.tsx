import { useState } from 'react';
import { db, saveWithAudit, type CaseRec } from '../db/db';
import { ASA_GUIDE, ASA_E_TEXT, asaReminderDue } from '../core/asaGuide';
import { patchOpenCase } from './useCase';
import { Overlay } from './overlay';

/** Правка через черновик открытой карты, чтобы экран её не затёр. */
async function patchCase(id: string, patch: Partial<CaseRec>) {
  if (patchOpenCase(() => patch)) return;
  const cur = await db.cases.get(id);
  if (cur) await saveWithAudit(db.cases, 'Case', { ...cur, ...patch }, { caseId: id });
}

/** Памятка ASA I–V + E; нажатие на класс сразу выбирает его и закрывает лист. */
export function AsaGuideSheet({ c, onClose }: { c: CaseRec; onClose: () => void }) {
  const pick = (n: number) => { void patchCase(c.id, { asaClass: n }); onClose(); };
  return <Overlay className="ov" onClick={onClose}>
    <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Памятка ASA">
      <div className="grab" />
      <div className="sh">Статус ASA <span className="muted small" style={{ fontWeight: 400 }}>· нажмите класс, чтобы выбрать</span></div>
      <div className="sheet-body" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {ASA_GUIDE.map(r => <button key={r.cls} type="button" className="btn sec" aria-pressed={c.asaClass === r.cls}
          style={{ minHeight: 48, justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal', padding: '8px 12px', gap: 12, ...(c.asaClass === r.cls ? { borderColor: 'var(--brand)', color: 'var(--txt)' } : {}) }}
          onClick={() => pick(r.cls)}>
          <b style={{ fontSize: 20, minWidth: 28 }}>{r.roman}</b>
          <span style={{ fontWeight: 400, lineHeight: 1.3 }}><b>{r.text}.</b> <span className="muted">{r.examples}</span></span>
        </button>)}
        <button type="button" className="btn sec" aria-pressed={c.asaEmergency}
          style={{ minHeight: 48, justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal', padding: '8px 12px', gap: 12, ...(c.asaEmergency ? { borderColor: 'var(--orange)', color: 'var(--txt)' } : {}) }}
          onClick={() => void patchCase(c.id, { asaEmergency: !c.asaEmergency })}>
          <b style={{ fontSize: 20, minWidth: 28 }}>E</b>
          <span style={{ fontWeight: 400, lineHeight: 1.3 }}>{ASA_E_TEXT}{c.asaEmergency ? ' · включено' : ''}</span>
        </button>
      </div>
      <button type="button" className="btn sec" style={{ marginTop: 12 }} onClick={onClose}>Закрыть</button>
    </div>
  </Overlay>;
}

/** Кнопка «?» рядом с выбором ASA. */
export function AsaHelpButton({ c }: { c: CaseRec }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn sec" aria-label="Памятка ASA" style={{ minWidth: 44, minHeight: 44, padding: 0, fontSize: 20, fontWeight: 700 }} onClick={() => setOpen(true)}>?</button>
    {open && <AsaGuideSheet c={c} onClose={() => setOpen(false)} />}
  </>;
}

/** Янтарное напоминание «ASA не указан» — не блокирует начало и ведение наркоза.
 *  Корень — один стабильный <div> (не Fragment рядом с порталом листа), поэтому плашка одна и исчезает при выбранном ASA. */
export function AsaReminder({ c }: { c: CaseRec }) {
  const [open, setOpen] = useState(false);
  const due = asaReminderDue(c);
  if (!due && !open) return null;
  return <div className="asa-reminder-slot" style={{ flexShrink: 0 }}>
    {due && <button type="button" className="warn" style={{ display: 'block', width: 'calc(100% - 32px)', margin: '8px 16px 0', textAlign: 'left', minHeight: 44, cursor: 'pointer', flexShrink: 0 }}
      onClick={() => setOpen(true)}>ASA не указан — выбрать</button>}
    {open && due && <AsaGuideSheet c={c} onClose={() => setOpen(false)} />}
  </div>;
}
