import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, newCase, initialsFromName, workingWeight, saveWithAudit, type CaseRec, type Stage } from '../db/db';
import { SPECIES_RU, parseNum, fmt } from '../core/logic';
import { HeaderScreen } from './HeaderScreen';
import { SettingsScreen } from './SettingsScreen';
import { PremedScreen } from './PremedScreen';
import { MaintenanceScreen } from './MaintenanceScreen';
import { InductionScreen } from './InductionScreen';
import { RecoveryScreen } from './RecoveryScreen';
import { PrintView } from './PrintView';
import { computeTimeline, timelineSummary, timelineCompact } from '../core/timeline';
import { useSyncLoop } from './useSync';
import { useSyncWarning, SyncWarning } from './SyncWarning';
import { flushOpenCase } from './useCase';
import { TimerBar } from './TimerBar';
import { installReminderAudioUnlock } from './reminderAudio';
import { requestTimerStart } from './timerStart';
import { DictationSheet } from './DictationSheet';
import { listenUnsavedStorage, scanJournal, scanStoredDrafts, useQuotaMessage, useUnsavedMarks, useUnsavedNotes, useUnsavedState, failedGroups, unsavedMarks, waitForWrites } from './unsaved';
import { canRetryMark, discardUnsavedMark, retryUnsavedMark } from './unsavedRetry';
import { ServerConflictChoice } from './ServerConflictChoice';
import { Header } from './Header';
import { PatientStrip } from './PatientStrip';
import { AsaReminder } from './AsaGuide';
import { IcuImportScreen, IcuInbox, IcuLinkBadge } from './IcuLinkUi';
import { ANESTHESIA_CHART_URL, ICU_CHART_URL, isGithubPagesHost } from '../core/icuLink';
import { MissingCaseCard } from './MissingCase';

export const STAGES: { key: Stage; ru: string }[] = [
  { key: 'header', ru: 'Шапка' }, { key: 'premed', ru: 'Премедикация' }, { key: 'induction', ru: 'Индукция' },
  { key: 'maintenance', ru: 'Поддержание' }, { key: 'recovery', ru: 'Пробуждение' }];
const SEX_RU: Record<string, string> = { female: 'самка', male: 'самец', femaleSpayed: 'самка стер.', maleNeutered: 'самец кастр.' };
export type SaveState = 'saving' | 'saved' | 'failed';
type Route = { v: 'list' } | { v: 'icu' } | { v: 'settings' } | { v: 'case'; id: string; stage: Stage } | { v: 'print'; id: string };

function parseHash(): Route {
  const [a, b, c] = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  if (a === 'settings') return { v: 'settings' };
  if (a === 'icu') return { v: 'icu' };
  if (a === 'case' && b && c === 'print') return { v: 'print', id: b };
  if (a === 'case' && b) return { v: 'case', id: b, stage: (c as Stage) || 'header' };
  return { v: 'list' };
}
export const go = (h: string) => { location.hash = h; };
/** Уйти к списку карт, предварительно сохранив черновик открытой карты. */
export async function goToCaseList(): Promise<void> {
  await flushOpenCase();
  go('/');
}


function useClock() { const [t, setT] = useState(new Date()); useEffect(() => { const i = setInterval(() => setT(new Date()), 10_000); return () => clearInterval(i); }, []); return t; }
function useOnline() { const [o, setO] = useState(navigator.onLine); useEffect(() => { const f = () => setO(navigator.onLine); addEventListener('online', f); addEventListener('offline', f); return () => { removeEventListener('online', f); removeEventListener('offline', f); }; }, []); return o; }
const hhmm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function subtitle(c: CaseRec) {
  const weight = workingWeight(c);
  const w = parseNum(weight);
  return [weight === null ? 'Сначала выберите вес' : Number.isFinite(w) ? `${fmt(w)} кг` : null, c.ageText || null, SEX_RU[c.sex] ?? null, c.asaClass ? `ASA ${c.asaClass}${c.asaEmergency ? 'E' : ''}` : null].filter(Boolean).join(' · ') || 'Новая карта';
}

export function App() {
  const [route, setRoute] = useState<Route>(parseHash());
  const [, setSave] = useState<SaveState>('saved');
  const save = useUnsavedState();
  const unsavedNote = useUnsavedNotes();
  const allMarks = useUnsavedMarks();
  const quota = useQuotaMessage();
  const caseId = route.v === 'case' ? route.id : '';
  const marks = allMarks.filter(m => !m.legacy && ((route.v === 'case' && m.caseId === caseId) || (route.v === 'settings' && !m.caseId)));
  const legacy = allMarks.filter(m => m.legacy && (route.v !== 'case' || !m.caseId || m.caseId === caseId)).filter((m, i, arr) => arr.findIndex(x => (x.caseId || x.key) === (m.caseId || m.key)) === i);
  useEffect(() => { scanStoredDrafts(); scanJournal(); return listenUnsavedStorage(); }, []);
  const [dictating, setDictating] = useState(false);
  const [leaveFailed, setLeaveFailed] = useState(false);
  const online = useOnline(); const now = useClock();
  const sync = useSyncLoop(online);
  const syncWarning = useSyncWarning();
  useEffect(() => { const f = () => setRoute(parseHash()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => installReminderAudioUnlock(), []);
  const cur = useLiveQuery(async () => (route.v === 'case' ? ((await db.cases.get(route.id)) ?? null) : undefined), [route.v === 'case' ? route.id : '']);
  const caseNames = useLiveQuery(() => db.cases.toArray(), []) ?? [];
  const missing = route.v === 'case' && cur === null;
  const stageIdx = cur ? STAGES.findIndex(s => s.key === cur.stage) : -1;

  const title = route.v === 'case' ? (cur ? `${cur.patientName || 'Без клички'} · ${SPECIES_RU[cur.species].toLowerCase()}` : '…') : route.v === 'settings' ? 'Настройки клиники' : route.v === 'icu' ? 'Новая карта из листа ОРИТ' : 'Анестезиологические карты';
  const tl = route.v === 'case' && cur ? computeTimeline(cur, now) : null;
  const tlText = tl ? timelineSummary(tl) : '';
  const sub = route.v === 'case' && cur ? subtitle(cur) : 'Крымский ветеринарный госпиталь';
  if (route.v === 'print') return <><SyncWarning data={syncWarning} place="noprint" /><PrintView id={route.id} /></>;

  const latest = [...caseNames].filter(c => !c.deletedAt && (c.anesthesiologist?.trim() || c.anesthetist?.trim()))
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0];
  const doctor = cur?.anesthesiologist?.trim() || cur?.anesthetist?.trim() || latest?.anesthesiologist?.trim() || latest?.anesthetist?.trim() || '';
  const doctorInitials = initialsFromName(doctor);
  const patientWeight = cur ? workingWeight(cur) : null;
  return <div className="app">
    <Header
      doctor={{ name: doctor || 'Врач не указан', initials: doctorInitials }}
      sync={!online ? 'offline' : sync === 'синхр. ошибка' || sync === 'войдите на сервер' ? 'error' : 'online'}
      available={['/inpatient']}
      onNavigate={to => { if (to === '/inpatient') void (async () => {
        const active = document.activeElement;
        if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) active.blur();
        let failed = false;
        try {
          await flushOpenCase();
          await waitForWrites();
        } catch { failed = true; }
        const pending = unsavedMarks().some(m => !m.legacy && !m.serverConflict && (!m.caseId || m.caseId === caseId));
        if (failed || pending || failedGroups().length > 0) { setLeaveFailed(true); return; }
        setLeaveFailed(false);
        window.location.assign(ICU_CHART_URL);
      })(); }}
    />
    <div className={`top ${route.v === 'list' ? 'top-plain' : ''} ${tlText ? 'has-dur' : ''} ${syncWarning ? 'has-sync-warning' : ''}`}>
      {route.v !== 'list' && <button type="button" className="btn sm sec to-cards" onClick={() => void goToCaseList()}>Карты</button>}
      {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => requestTimerStart({ type: 'free' })} aria-label="Таймер">⏱ Таймер</button>}
      {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => setDictating(true)} aria-label="Надиктовать">🎙 Надиктовать</button>}
      <div className="pt">{route.v === 'case' && cur ? <>
        <PatientStrip name={cur.patientName || 'Без клички'} species={SPECIES_RU[cur.species].toLowerCase()}
          weight={{ weight_kg: patientWeight !== null && Number.isFinite(parseNum(patientWeight)) ? parseNum(patientWeight) : null, weighed_at: null,
            weight_status: patientWeight === null ? 'Сначала выберите вес' : null }}
          asa={cur.asaClass ? cur.asaClass + (cur.asaEmergency ? 'E' : '') : null} />
        <div className="pt-extra">{[cur.ageText || null, SEX_RU[cur.sex] ?? null].filter(Boolean).join(' · ')}<IcuLinkBadge c={cur} /></div>
      </> : <><b>{title}</b><span>{sub}</span></>}</div>
      {route.v === 'case' ? <nav className="steps">{STAGES.map((s, i) =>
        <button key={s.key} className={s.key === route.stage ? 'on' : i < stageIdx ? 'done' : ''} onClick={() => void (async () => { await flushOpenCase(); go(`/case/${route.id}/${s.key}`); })()}>{s.ru}</button>)}</nav>
        : <div style={{ marginLeft: 'auto' }} />}
      {!(route.v === 'case' && !cur) && <div title={unsavedNote || undefined} className={`pill ${save === 'saved' ? 'ok' : 'wait'}`}><i /><span className="pill-full">{save === 'saving' ? 'Сохраняю…' : save === 'failed' ? 'Не сохранено' : 'Сохранено на планшете'}</span><span className="pill-short">{save === 'saving' ? 'Сохраняю…' : save === 'failed' ? 'Не сохранено' : 'Сохранено'}</span></div>}
      {sync && <div className="net">{sync}</div>}
      {tlText && <div className="dur" title="Общая шкала времени">{timelineCompact(tl!).map(x => <span key={x}>{x}</span>)}</div>}
      <div className="clock"><span>Сейчас</span><b>{hhmm(now)}</b></div>
      <SyncWarning data={syncWarning} />
    </div>
      {leaveFailed && (marks.length === 0 || save === 'saving') && <div className="note unsaved-marks" role="alert">Не сохранено. Оставайтесь на этой странице и повторите сохранение перед переходом в ОРИТ.</div>}
      {quota && <div className="note unsaved-quota" role="alert">{quota}</div>}
      {legacy.map(m => <div key={m.key} className="note unsaved-marks" role="status">
        Была несохранённая правка в карте «{m.patientName || caseNames.find(c => c.id === m.caseId)?.patientName || 'без клички'}».
        <button type="button" className="btn sm sec" onClick={() => void discardUnsavedMark(m)}>Отбросить</button>
      </div>)}
      {unsavedNote && marks.length === 0 && legacy.length === 0 && save !== 'saving' && (route.v !== 'case' || marks.length === 0) && <div className="note unsaved-note" role="status" style={{ whiteSpace: 'pre-line' }}>{unsavedNote}</div>}
      {route.v === 'case' && <ServerConflictChoice caseId={route.id} />}
      {marks.length > 0 && save !== 'saving' && <div className="note unsaved-marks">{marks.map(m => <div key={m.key} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{m.text}</span>
        {canRetryMark(m)
          ? <button type="button" className="btn sm sec" onClick={() => void retryUnsavedMark(m)}>Повторить</button>
          : <span className="muted">введите заново</span>}
        <button type="button" className="btn sm sec" onClick={() => void discardUnsavedMark(m)}>Отбросить</button>
      </div>)}</div>}

    {typeof location !== 'undefined' && isGithubPagesHost(location.hostname) && <div className="work-addr">Рабочий адрес: <a href={ANESTHESIA_CHART_URL + location.hash}>icu.152-234-212-35.sslip.io</a></div>}
    {route.v === 'case' && cur && <TimerBar c={cur} onSaved={setSave} />}
    {route.v === 'case' && cur && <AsaReminder key={'asa:' + cur.id} c={cur} />}
    {route.v === 'case' && cur && dictating && <DictationSheet c={cur} onClose={() => setDictating(false)} onSaved={setSave} />}
    {route.v === 'list' && <CaseList />}
    {route.v === 'icu' && <IcuImportScreen />}
    {route.v === 'settings' && <SettingsScreen onSaved={setSave} />}
    {route.v === 'case' && missing && <div className="main"><MissingCaseCard id={route.id} returnTo={`/case/${route.id}/${route.stage}`} /></div>}
    {route.v === 'case' && !missing && (route.stage === 'header'
      ? <HeaderScreen key={route.id} id={route.id} onSaved={setSave} />
      : route.stage === 'premed'
        ? <PremedScreen key={route.id} id={route.id} onSaved={setSave} />
        : route.stage === 'maintenance'
          ? <MaintenanceScreen key={route.id} id={route.id} onSaved={setSave} />
          : route.stage === 'induction'
            ? <InductionScreen key={route.id} id={route.id} onSaved={setSave} />
            : <RecoveryScreen key={route.id} id={route.id} onSaved={setSave} />)}
  </div>;
}

function CaseList() {
  const allMarks = useUnsavedMarks();
  const cases = useLiveQuery(() => db.cases.orderBy('updatedAt').reverse().filter(c => !c.deletedAt).toArray(), []);
  const create = async () => { const c = newCase(); await saveWithAudit(db.cases, 'Case', c, { caseId: c.id }); go(`/case/${c.id}/header`); };
  return <><div className="main">
    <IcuInbox />
    {cases && cases.length === 0 && <div className="ph"><b>Карт пока нет</b><span className="muted">Нажмите «Новая карта», чтобы начать наркоз. Всё хранится на этом iPad.</span></div>}
    <div className="list">{cases?.map(c => <button key={c.id} className="card casecard" onClick={() => go(`/case/${c.id}/${c.stage === 'closed' ? 'recovery' : c.stage}`)}>
      <span className="muted small">№ {c.number} · {new Date(c.date).toLocaleDateString('ru-RU')}{c.icuLink ? ' · из ОРИТ' : ''}</span>
      <b>{c.patientName || 'Без клички'} · {SPECIES_RU[c.species].toLowerCase()}</b>{allMarks.some(m => m.caseId === c.id) && <span className="tag unsaved-badge">Не сохранено</span>}
      <span className="muted">{subtitle(c)}</span>
      <span className="small" style={{ color: 'var(--sub)' }}>{c.operation || 'Операция не указана'} · этап: {STAGES.find(s => s.key === c.stage)?.ru ?? 'закрыта'}</span>
    </button>)}</div>
  </div>
  <div className="bar"><span className="muted">{cases ? `Карт: ${cases.length}` : ''}</span><div style={{ flex: 1 }} />
    <button className="btn sec" onClick={() => go('/settings')}>Настройки</button>
    <button className="btn pri" onClick={create}>+ Новая карта</button></div></>;
}

