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
import { useSyncWarning, SyncWarning, WeightConflictSyncError, isWeightConflict } from './SyncWarning';
import { flushOpenCase } from './useCase';
import { TimerBar } from './TimerBar';
import { installReminderAudioUnlock } from './reminderAudio';
import { requestTimerStart } from './timerStart';
import { DictationSheet } from './DictationSheet';
import { listenUnsavedStorage, scanJournal, scanStoredDrafts, useQuotaMessage, useUnsavedMarks, useUnsavedNotes, useUnsavedState, failedGroups, unsavedMarks, waitForWrites } from './unsaved';
import { canRetryMark, discardUnsavedMark, retryUnsavedMark } from './unsavedRetry';
import { ServerConflictChoice } from './ServerConflictChoice';
import { Header } from './Header';
import { hasVolumeDrafts, recoverVolumeDrafts } from './volumeRecovery';
import { useVolumeConflicts } from './VolumeConflict';
import { PatientStrip, stripWeight } from './PatientStrip';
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
const phoneNow = () => typeof window.matchMedia === 'function' ? window.matchMedia('(max-width:600px)').matches : window.innerWidth <= 600;
function usePhone() {
  const [phone, setPhone] = useState(phoneNow);
  useEffect(() => {
    const f = () => setPhone(phoneNow());
    const m = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width:600px)') : null;
    window.addEventListener('resize', f);
    m?.addEventListener?.('change', f);
    f();
    return () => { window.removeEventListener('resize', f); m?.removeEventListener?.('change', f); };
  }, []);
  return phone;
}
const phoneIcon = (d: string) => <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
const hhmm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function subtitle(c: CaseRec) {
  const weight = workingWeight(c);
  const w = parseNum(weight);
  return [weight === null ? 'Сначала выберите вес' : Number.isFinite(w) ? `${fmt(w)} кг` : null, c.ageText || null, SEX_RU[c.sex] ?? null, c.asaClass ? `ASA ${c.asaClass}${c.asaEmergency ? 'E' : ''}` : null].filter(Boolean).join(' · ') || 'Новая карта';
}

function AppContent() {
  const [route, setRoute] = useState<Route>(parseHash());
  const phone = usePhone();
  const [statusOpen, setStatusOpen] = useState(false);
  const [, setSave] = useState<SaveState>('saved');
  const save = useUnsavedState();
  const volumeConflictCount = useVolumeConflicts().length;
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
  const currentCaseId = cur?.id;
  useEffect(() => {
    if (!phone) return;
    const reveal = () => {
      const nav = document.querySelector<HTMLElement>('.top .steps');
      const active = nav?.querySelector<HTMLElement>('button.on');
      if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
      const n = nav.getBoundingClientRect(), a = active.getBoundingClientRect();
      if (a.left < n.left) nav.scrollLeft -= n.left - a.left;
      else if (a.right > n.right) nav.scrollLeft += a.right - n.right;
    };
    reveal();
    window.addEventListener('resize', reveal);
    return () => window.removeEventListener('resize', reveal);
  }, [route, currentCaseId, phone]);
  useEffect(() => {
    if (phone) { const app = document.querySelector<HTMLElement>('.app'); if (app) app.scrollTop = 0; }
  }, [route, phone]);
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

  const actions = <>
      {route.v !== 'list' && <button type="button" className="btn sm sec to-cards" onClick={() => void goToCaseList()}>Карты</button>}
      {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => requestTimerStart({ type: 'free' })} aria-label="Таймер">⏱ Таймер</button>}
      {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => setDictating(true)} aria-label="Надиктовать">🎙 Надиктовать</button>}
  </>;
  const phoneActions = <>
    {route.v !== 'list' && <button type="button" className="btn sm sec to-cards" onClick={() => void goToCaseList()} aria-label="Карты" title="Карты">{phoneIcon('M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01')}</button>}
    {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => requestTimerStart({ type: 'free' })} aria-label="Таймер" title="Таймер">{phoneIcon('M10 2h4M12 14l3-3M12 5a8 8 0 1 0 0 16 8 8 0 1 0 0-16M19 6l2-2')}</button>}
    {route.v === 'case' && cur && <button type="button" className="btn sm sec to-cards" onClick={() => setDictating(true)} aria-label="Надиктовать" title="Надиктовать">{phoneIcon('M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8')}</button>}
  </>;
  const legacyNotices = <>{legacy.map(m => <div key={m.key} className="note unsaved-marks" role="status">
        Была несохранённая правка в карте «{m.patientName || caseNames.find(c => c.id === m.caseId)?.patientName || 'без клички'}».
        <button type="button" className="btn sm sec" onClick={() => void discardUnsavedMark(m)}>Отбросить</button>
      </div>)}</>;
  const markNotices = <>{marks.length > 0 && save !== 'saving' && <div className="note unsaved-marks">{marks.map(m => <div key={m.key} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{m.text}</span>
        {canRetryMark(m)
          ? <button type="button" className="btn sm sec" onClick={() => void retryUnsavedMark(m)}>Повторить</button>
          : <span className="muted">введите заново</span>}
        <button type="button" className="btn sm sec" onClick={() => void discardUnsavedMark(m)}>Отбросить</button>
      </div>)}</div>}</>;
  const noteNotices = <>{unsavedNote && marks.length === 0 && legacy.length === 0 && save !== 'saving' && (route.v !== 'case' || marks.length === 0) && <div className={"note unsaved-note" + (volumeConflictCount > 0 ? " volume-conflict-note" : "")} role="status" style={{ whiteSpace: 'pre-line' }}>{unsavedNote}</div>}</>;
  const addressNotice = <>{typeof location !== 'undefined' && isGithubPagesHost(location.hostname) && <div className="work-addr">Рабочий адрес: <a href={ANESTHESIA_CHART_URL + location.hash}>icu.152-234-212-35.sslip.io</a></div>}</>;
  const unsentCount = syncWarning?.count ?? 0;
  const saveLabel = volumeConflictCount > 0 ? 'Есть расхождение ' + volumeConflictCount : save === 'saving' ? 'Сохраняю…' : save === 'failed' ? 'Не сохранено' : 'Сохранено на планшете';
  const weightConflict = allMarks.some(isWeightConflict);
  const chipLabel = volumeConflictCount > 0 ? 'Есть расхождение ' + volumeConflictCount
    : save !== 'saved' ? 'Не сохранено'
    : unsentCount > 0 ? 'Не отправлено ' + unsentCount
    : weightConflict ? 'Конфликт веса'
    : syncWarning?.off ? 'Синхр. выключена'
    : !online ? 'Нет сети' : 'Сохранено';
  const unsentAge = syncWarning && unsentCount > 0 && syncWarning.oldest !== null ? Math.max(syncWarning.now, Date.now()) - syncWarning.oldest : 0;
  const dotColor = volumeConflictCount > 0 || save !== 'saved' ? ' aging' : unsentAge > 300_000 ? ' late' : unsentAge > 60_000 ? ' aging' : '';
  const chipDescription = [weightConflict ? 'Карта не отправлена: конфликт веса. Выберите вес во вкладке «Шапка».' : '', saveLabel, unsavedNote, ...allMarks.map(m => m.text),
    syncWarning ? (syncWarning.off ? 'Синхронизация выключена · не отправлено: ' + unsentCount : 'Не отправлено карт: ' + unsentCount) : '',
    !online ? 'Нет сети' : ''].filter(Boolean).join('. ');
  const pw = cur ? stripWeight({ weight_kg: patientWeight !== null && Number.isFinite(parseNum(patientWeight)) ? parseNum(patientWeight) : null, weighed_at: null,
    weight_status: patientWeight === null ? 'Сначала выберите вес' : null }) : null;
  const phoneDuration = tl?.anesthesia ?? tl?.surgery;
  const phoneDurationText = phoneDuration ? Math.floor(phoneDuration.minutes / 60) + ':' + String(phoneDuration.minutes % 60).padStart(2, '0') : '';

  return <div className="app">
    <Header
      doctor={{ name: doctor || 'Врач не указан', initials: doctorInitials }}
      sync={!online ? 'offline' : sync === 'синхр. ошибка' || sync === 'войдите на сервер' ? 'error' : 'online'}
      available={['/inpatient']}
      compact={phone}
      actions={phone ? phoneActions : undefined}
      extra={phone ? <div className="phone-status">
        <button type="button" className="phone-status-chip" aria-expanded={statusOpen} aria-controls="phone-status-details"
          aria-label={'Статус: ' + chipDescription} title={chipDescription} onClick={() => setStatusOpen(o => !o)}>
          <i className={'phone-status-dot' + dotColor} aria-hidden="true" /><span>{chipLabel}</span>
        </button>
        <div className="clock"><b>{hhmm(now)}</b></div>
      </div> : undefined}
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
      {!phone && actions}


      {phone && route.v === 'case' && cur && pw ? <div className="pt"><div className="pstrip phone-patient" title={[cur.patientName || 'Без клички', SPECIES_RU[cur.species].toLowerCase() + ' ' + pw.text, cur.asaClass ? 'ASA ' + cur.asaClass + (cur.asaEmergency ? 'E' : '') : '', tlText].filter(Boolean).join(' · ')}>
        <b className="pstrip-name">{cur.patientName || 'Без клички'}</b>{' · '}<span>{SPECIES_RU[cur.species].toLowerCase()} </span><span className={'pstrip-weight' + (pw.warn ? ' warn' : '')} data-testid="strip-weight">{pw.text}</span>
        {cur.asaClass && <>{' · '}<span className="pstrip-asa">ASA {cur.asaClass}{cur.asaEmergency ? 'E' : ''}</span></>}
        {cur.icuLink && <>{' · '}<IcuLinkBadge c={cur} part="line" /></>}
        {phoneDurationText && <>{' · '}<span className="phone-duration">{phoneDurationText}</span></>}
      </div></div> : null}
      {!(phone && route.v === 'case' && cur) && <div className="pt">{route.v === 'case' && cur ? <>
        <PatientStrip name={cur.patientName || 'Без клички'} species={SPECIES_RU[cur.species].toLowerCase()}
          weight={{ weight_kg: patientWeight !== null && Number.isFinite(parseNum(patientWeight)) ? parseNum(patientWeight) : null, weighed_at: null,
            weight_status: patientWeight === null ? 'Сначала выберите вес' : null }}
          asa={cur.asaClass ? cur.asaClass + (cur.asaEmergency ? 'E' : '') : null} />
        <div className="pt-extra">{[cur.ageText || null, SEX_RU[cur.sex] ?? null].filter(Boolean).join(' · ')}<IcuLinkBadge c={cur} /></div>
      </> : <><b>{title}</b><span>{sub}</span></>}</div>}
      {route.v === 'case' ? <nav className="steps">{STAGES.map((s, i) =>
        <button key={s.key} className={s.key === route.stage ? 'on' : i < stageIdx ? 'done' : ''} onClick={() => void (async () => { await flushOpenCase(); go(`/case/${route.id}/${s.key}`); })()}>{s.ru}</button>)}</nav>
        : <div style={{ marginLeft: 'auto' }} />}
      {!phone && !(route.v === 'case' && !cur) && <div title={unsavedNote || undefined} className={`pill ${save === 'saved' && !volumeConflictCount ? 'ok' : 'wait'}${volumeConflictCount ? ' volume-conflict-pill' : ''}`}><i /><span className="pill-full">{volumeConflictCount > 0 ? 'Есть расхождение ' + volumeConflictCount : save === 'saving' ? 'Сохраняю…' : save === 'failed' ? 'Не сохранено' : 'Сохранено на планшете'}</span><span className="pill-short">{volumeConflictCount > 0 ? 'Есть расхождение ' + volumeConflictCount : save === 'saving' ? 'Сохраняю…' : save === 'failed' ? 'Не сохранено' : 'Сохранено'}</span></div>}
      {!phone && sync && <div className="net">{sync}</div>}
      {!phone && tlText && <div className="dur" title="Общая шкала времени">{timelineCompact(tl!).map(x => <span key={x}>{x}</span>)}</div>}
      {!phone && <div className="clock"><span>Сейчас</span><b>{hhmm(now)}</b></div>}
      {!phone && <SyncWarning data={syncWarning} />}
    </div>
      {phone && statusOpen && <div id="phone-status-details" className="phone-status-details" role="region" aria-label="Подробности статуса">
        <div>{saveLabel}</div>
        {unsavedNote && <div className="note unsaved-note" role="status" style={{ whiteSpace: 'pre-line' }}>{unsavedNote}</div>}
        {legacyNotices}
        {markNotices}
        {allMarks.filter(m => !legacy.includes(m) && !(marks.some(x => x.key === m.key) && save !== 'saving')).map(m => <div key={m.key} className="note">
          {!m.caseId || m.caseId === caseId ? m.text : <a href={'#/case/' + m.caseId + '/header'}>{caseNames.find(c => c.id === m.caseId)?.patientName || m.patientName || 'Другая карта'}: {m.text}</a>}
        </div>)}
        <SyncWarning data={syncWarning} />
        <div>{!online ? 'Нет сети' : sync === 'синхр. ошибка' ? 'Ошибка синхронизации' : sync === 'войдите на сервер' ? 'Войдите на сервер' : 'В сети'}</div>
        {route.v === 'case' && cur && <IcuLinkBadge c={cur} part="manual" />}
        {tlText && <div>{tlText}</div>}
        {route.v === 'case' && cur && [cur.ageText || null, SEX_RU[cur.sex] ?? null].filter(Boolean).length > 0 && <div>{[cur.ageText || null, SEX_RU[cur.sex] ?? null].filter(Boolean).join(' · ')}</div>}
        {addressNotice}
      </div>}
      {phone && unsavedNote.includes('не записался') && !statusOpen && <div className="note" role="alert">{unsavedNote.split('\n').filter(x => x.includes('не записался')).join('\n')}</div>}
      {leaveFailed && (marks.length === 0 || save === 'saving') && <div className="note unsaved-marks" role="alert">Не сохранено. Оставайтесь на этой странице и повторите сохранение перед переходом в ОРИТ.</div>}
      {quota && <div className="note unsaved-quota" role="alert">{quota}</div>}
      {!phone && legacyNotices}



      {!phone && noteNotices}
      <WeightConflictSyncError />
      {route.v === 'case' && <ServerConflictChoice caseId={route.id} />}
      {!phone && markNotices}







      {!phone && addressNotice}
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

export function App() {
  const [ready, setReady] = useState(() => !hasVolumeDrafts());
  useEffect(() => {
    if (ready) return;
    let active = true;
    const done = () => { if (active) setReady(true); };
    void recoverVolumeDrafts().then(done, done);
    return () => { active = false; };
  }, [ready]);
  return ready ? <AppContent /> : <div className="main muted" role="status">Сохраняю объём препарата…</div>;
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
  <div className="bar bar-list"><span className="muted">{cases ? `Карт: ${cases.length}` : ''}</span><div style={{ flex: 1 }} />
    <button className="btn sec" onClick={() => go('/settings')}>Настройки</button>
    <button className="btn pri" onClick={create}>+ Новая карта</button></div></>;
}

