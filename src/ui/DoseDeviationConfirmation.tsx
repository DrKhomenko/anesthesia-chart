import { useState, type ReactNode } from 'react';
import { clinicalConfirmationText, confirmDoseDeviation, doseDeviation, type DrugAdmin } from '../db/db';
import { fmtTime } from '../core/logic';

export function ConfirmationForm({ children, button, doctorLabel, reasonLabel, reasonTitle, onConfirm }: {
  children: ReactNode; button: string; doctorLabel: string; reasonLabel: string; reasonTitle: string;
  onConfirm: (by: string, reason: string) => void | Promise<void>;
}) {
  const [by, setBy] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = clinicalConfirmationText(by) && clinicalConfirmationText(reason);
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true); setError('');
    try { await onConfirm(by, reason); }
    catch (e) { setError(e instanceof Error ? e.message : 'Не удалось сохранить подтверждение.'); }
    finally { setBusy(false); }
  };
  return <>
    {children}
    <div className="g g2" style={{ marginTop: 8 }}>
      <label className="field"><span className="fl">Врач</span>
        <input aria-label={doctorLabel} value={by} onChange={e => setBy(e.target.value)} /></label>
      <label className="field"><span className="fl">{reasonTitle}</span>
        <input aria-label={reasonLabel} value={reason} onChange={e => setReason(e.target.value)} /></label>
    </div>
    <button type="button" className="btn sec" style={{ marginTop: 8 }} disabled={!valid || busy} onClick={() => void submit()}>{button}</button>
    {error && <div role="status" style={{ color: 'var(--amber)', marginTop: 4 }}>{error}</div>}
  </>;
}

export function confirmationText(c: { by: string; at: string; reason: string }): string {
  return 'Подтвердил врач: ' + c.by + ', ' + fmtTime(new Date(c.at)) + '. Причина: ' + c.reason;
}

export function DoseDeviationConfirmation({ a }: { a: DrugAdmin }) {
  const d = doseDeviation(a);
  if (!d) return null;
  return <div className="warn" style={{ color: 'var(--amber)', marginBottom: 8 }}>
    <div style={{ fontWeight: 600 }}>{d.text}</div>
    {d.needsConfirmation && (d.confirmed
      ? <div>{confirmationText(a.doseDeviationConfirmation!)}</div>
      : <ConfirmationForm button="Подтвердить расхождение" doctorLabel="Врач, подтвердивший расхождение"
          reasonLabel="Причина расхождения доз" reasonTitle="Причина расхождения"
          onConfirm={(by, reason) => confirmDoseDeviation(a, by, reason)}>
          <div style={{ marginTop: 4 }}>Расхождение больше чем в 2 раза. Нужно подтверждение врача.</div>
        </ConfirmationForm>)}
  </div>;
}
