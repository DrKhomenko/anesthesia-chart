import { workingWeight } from '../db/db';
import { useUnsavedMarks } from './unsaved';
import { discardUnsavedMark, retryUnsavedMark } from './unsavedRetry';

const show = (v: unknown) => v == null || v === '' ? 'пусто' : String(v);

/** У поля: несохранённая правка этого iPad и другое значение, пришедшее с сервера. Выбор врача — обычная запись. */
export function ServerConflictChoice({ caseId, paths }: { caseId: string; paths?: string[] }) {
  const marks = useUnsavedMarks().filter(m => m.serverConflict && m.entityType === 'Case' && m.caseId === caseId
    && (!paths || paths.includes(m.path || m.field || '')));
  if (!marks.length) return null;
  return <>{marks.map(m => <div key={m.key} id={paths?.includes('weightKg') ? 'weight-choice-' + caseId : undefined} tabIndex={paths?.includes('weightKg') ? -1 : undefined} className="note server-conflict" role="alert" style={{ marginTop: 6 }}>
    {paths ? null : <span>{m.text} </span>}
    <span>на этом iPad: {show(m.value)} · с сервера: {show(m.serverValue)}</span>
    <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
      <button type="button" className="btn sm sec" onClick={() => void retryUnsavedMark(m)}>Оставить на этом iPad</button>
      <button type="button" className="btn sm sec" onClick={() => void discardUnsavedMark(m)}>Взять с сервера</button>
    </div>
  </div>)}</>;
}

/** Вместо расчёта от неподтверждённого веса — ссылка на выбор у поля веса. */
export function ChooseWeight({ caseId }: { caseId: string }) {
  useUnsavedMarks();
  if (workingWeight({ id: caseId, weightKg: '' }) !== null) return null;
  return <a href={'#/case/' + caseId + '/header'} style={{ color: 'var(--brand)', textDecoration: 'underline' }} onClick={e => {
    e.stopPropagation();
    let tries = 0;
    const focus = () => {
      const target = document.getElementById('weight-choice-' + caseId);
      if (target) { target.scrollIntoView?.({ block: 'center' }); target.focus({ preventScroll: true }); }
      else if (++tries < 20) setTimeout(focus, 50);
    };
    setTimeout(focus, 50);
  }}>Сначала выберите вес</a>;
}
