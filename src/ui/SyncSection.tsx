import { BrandLoginLogo } from './brand';
import { recoverVolumeDrafts } from './volumeRecovery';
import { isVolumeConflict, parseVolumeDraft, rawVolumeDraft } from '../db/volumeBase';
import { RESOLVE_FIRST, useVolumeConflicts } from './VolumeConflict';
import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { adminForOutput, db, doseDeviation, getLocalSettings, persistenceStatus, workingWeight, type CaseRec, type DrugAdmin, type LocalSettings } from '../db/db';
import { unsavedMarks } from './unsaved';
import { countPending } from '../sync/engine';
import { isSyncRunning, migrateSyncSettings, onSyncChange, runSync, syncSignIn, syncSignOut } from '../sync/run';
import { describeSyncError, storedSyncError, hostOf, SERVER_LABEL, ruRecords } from '../sync/core';
import { transport } from '../sync/transport';
import { takeCaseReturn } from './MissingCase';
import { go } from './App';

export async function downloadAllCases(): Promise<void> {
  await recoverVolumeDrafts();
  const names = ['cases', 'drugAdmins', 'vitals', 'infusions', 'events', 'alarms', 'regionalBlocks', 'caseTimers'] as const;
  const tables = await db.transaction('r', names.map(t => db.table(t)), async () => {
    const out: Record<string, unknown[]> = {};
    for (const t of names) out[t] = await db.table(t).toArray();
    return out;
  });
  tables.cases = (tables.cases as CaseRec[]).map(c => {
    if (workingWeight(c) !== null) return c;
    const m = unsavedMarks().find(m => m.serverConflict && m.entityType === 'Case' && m.caseId === c.id && (m.path || m.field) === 'weightKg')!;
    return { ...c, weightKg: null, weightConflict: { status: 'вес не выбран', local: m.value, server: m.serverValue ?? null } };
  });
  if ((tables.drugAdmins as DrugAdmin[]).some(a => isVolumeConflict(a, parseVolumeDraft(rawVolumeDraft(a.id))))) throw new Error(RESOLVE_FIRST);
  tables.drugAdmins = (tables.drugAdmins as DrugAdmin[]).map(a => {
    const d = doseDeviation(a);
    const confirmationReasons: string[] = [];
    if (d?.needsConfirmation && !d.confirmed) confirmationReasons.push('dose_deviation');
    if (a.pendingWeight || unsavedMarks().some(m => m.serverConflict && m.entityType === 'Case' && m.caseId === a.caseId && (m.path || m.field) === 'weightKg')) confirmationReasons.push('no_weight');
    if (a.volumeBasis === 'unconfirmed') confirmationReasons.push('volume_unconfirmed');
    if (rawVolumeDraft(a.id) !== null) confirmationReasons.push('unsaved_draft');
    return { ...adminForOutput(a), confirmationRequired: confirmationReasons.length > 0, confirmationReasons };
  });
  // Локальные настройки входа не экспортируются.
  const json = JSON.stringify({ formatVersion: 1, exportedAt: new Date().toISOString(), tables }, (key, value) => {
    if (key === 'localSettings' || /token|password|passwd|secret|api[_-]?key|anon[_-]?key|authorization|credentials/i.test(key)) return undefined;
    if (/^sync/.test(key) && key !== 'syncState') return undefined;
    return typeof value === 'bigint' ? String(value) : value;
  }, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'anesthesia-charts-' + new Date().toISOString().slice(0, 10) + '.json';
  // Safari на iOS: ссылка должна быть в документе, а Blob URL нельзя освобождать сразу.
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 60_000);
}

const fmt = (d: string) => new Date(d).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

export type SyncLevel = 'off' | 'login' | 'running' | 'error' | 'ok' | 'wait';
export type SyncTone = 'mut' | 'amber' | 'blue' | 'red' | 'green';

/** Одна строка статуса. Янтарная полоса — данные целы на устройстве, но ещё не на сервере; красная — только сбой вне сети. */
export function syncStatus(s: LocalSettings, running: boolean, online: boolean, pending: number | null = null): { level: SyncLevel; text: string; tone: SyncTone; reason: string | null } {
  const n = pending ?? 0;
  const wait = n > 0 ? ` · ждёт отправки ${ruRecords(n)}` : '';
  const received = s.syncLastReceived ?? s.syncLastPulled;
  const got = received != null ? ` · получено с сервера: ${received}` : '';
  const failN = s.syncLastFailedCount ?? 0;
  const moved = s.syncMigratedFrom === 'supabase';
  const loginText = moved ? `Войдите на новый сервер клиники${wait}` : 'Нужно войти заново — данные не отправляются';
  const loginReason = moved ? 'Устройство было подключено к прежнему серверу. Войдите почтой и паролем клиники — все карты этого устройства уйдут на сервер клиники, данные на устройстве целы.' : null;
  if (!s.syncRefreshToken?.trim()) return { level: s.syncNeedsLogin ? 'login' : 'off', text: s.syncNeedsLogin ? loginText : 'Выключена — карты только на этом устройстве', tone: s.syncNeedsLogin ? 'amber' : 'mut', reason: s.syncNeedsLogin ? loginReason : null };
  if (s.syncNeedsLogin) return { level: 'login', text: loginText, tone: 'amber', reason: loginReason };
  if (running) return { level: 'running', text: 'Идёт синхронизация…', tone: 'blue', reason: null };
  if (!s.syncEnabled) return { level: 'off', text: 'Выключена — карты только на этом устройстве', tone: 'mut', reason: null };
  if (s.syncLastError) return { level: 'error', text: `Не синхронизировано${wait}`, tone: 'amber', reason: storedSyncError(s.syncLastError) };
  if (!online) return { level: 'wait', text: `Нет сети — отправим, когда появится${wait}`, tone: 'amber', reason: null };
  if (!s.syncLastOkAt) return { level: 'wait', text: `Включена, ещё не синхронизировалось${wait}`, tone: 'amber', reason: null };
  if (failN > 0) return { level: 'error', text: `Синхронизировано частично${got}${wait} · проблемных: ${failN}`, tone: 'amber', reason: storedSyncError(s.syncLastError ?? s.syncLastFailedDetail) };
  return { level: 'ok', text: `Синхронизировано${got}${wait}`, tone: n > 0 ? 'amber' : 'green', reason: null };
}

const COLORS: Record<SyncTone, string> = { mut: 'var(--mut)', amber: 'var(--orange)', blue: 'var(--brand)', red: 'var(--red)', green: 'var(--green)' };

/** Настройки → «Синхронизация»: вход почтой и паролем клиники, выбор сервера, «Синхронизировать сейчас», статус с причиной ошибки. */
export function SyncSection() {
  const s = useLiveQuery(() => getLocalSettings(), []) ?? null;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [url, setUrl] = useState(transport.defaults.url);
  const [serverOpen, setServerOpen] = useState(false);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(isSyncRunning());
  const [online, setOnline] = useState(navigator.onLine);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const section = useRef<HTMLElement>(null);
  const volumeConflictCount = useVolumeConflicts().length;
  const loaded = !!s;
  useEffect(() => {
    let alive = true;
    void persistenceStatus().then(v => { if (alive) setPersisted(v); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!loaded) return;
    const scroll = () => {
      if (location.hash.replace(/^#\/?/, '').split('?')[0] === 'settings/sync') section.current?.scrollIntoView?.({ block: 'start' });
    };
    scroll();
    addEventListener('hashchange', scroll);
    return () => removeEventListener('hashchange', scroll);
  }, [loaded]);

  useEffect(() => { void migrateSyncSettings(); }, []);
  useEffect(() => { if (s && !filled && s.syncProvider === 'icu') { setEmail(s.syncEmail ?? ''); if (s.syncUrl) setUrl(s.syncUrl); setFilled(true); } }, [s, filled]);
  useEffect(() => {
    let alive = true;
    const refresh = () => { void countPending().then(n => { if (alive) setPending(n); }); };
    refresh();
    const iv = setInterval(refresh, 3000);
    const off = onSyncChange(() => { setRunning(isSyncRunning()); refresh(); });
    const on = () => setOnline(true), offl = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', offl);
    return () => { alive = false; clearInterval(iv); off(); window.removeEventListener('online', on); window.removeEventListener('offline', offl); };
  }, []);
  if (!s) return null;

  const st = syncStatus(s, running, online, pending);
  const signedIn = !!s.syncRefreshToken?.trim();

  const doSignIn = async () => {
    setBusy(true); setMsg(null);
    try {
      await syncSignIn(email, password, { url }); setPassword('');
      const back = takeCaseReturn(); if (back) go(back);
      const r = await runSync({ manual: true });
      const cur = await getLocalSettings();
      setMsg(r ? `Вход выполнен. Отправлено ${r.pushed}, получено с сервера: ${r.received}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}.` : (storedSyncError(cur.syncLastError) ?? 'Вход выполнен, но синхронизация не выполнена'));
    } catch (e) { setMsg(`Не удалось войти: ${describeSyncError(e, { provider: 'icu' })}`); }
    finally { setBusy(false); }
  };
  const doNow = async () => {
    setBusy(true); setMsg(null);
    const r = await runSync({ manual: true });
    const cur = await getLocalSettings();
    setMsg(r
      ? `Отправлено ${r.pushed}, получено с сервера: ${r.received} (новых на устройстве: ${r.pulled})${r.conflicts ? `, конфликтов ${r.conflicts} (старые версии в истории правок)` : ''}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}`
      : (storedSyncError(cur.syncLastError) ?? 'Синхронизация не выполнена'));
    setBusy(false);
  };

  return <section ref={section} id="sync-settings" className="card" style={{ marginTop: 16 }} aria-label="Синхронизация">
    <div className="h">Синхронизация</div>
    <div className="muted small" style={{ marginBottom: 10 }}>Карты всегда сохраняются на этом устройстве. Синхронизация — по желанию: копия на сервере клиники, чтобы открыть те же карты на iPad, iPhone и компьютере. Имя владельца животного на сервер не отправляется — оно остаётся только на том устройстве, где введено.</div>
    <div className="note" role="status" style={{ borderLeft: `4px solid ${COLORS[st.tone]}`, color: 'var(--txt)' }}><b>{st.text}</b></div>
    {st.reason && <div className="note sync-reason" style={{ marginTop: 6, borderLeft: `4px solid ${COLORS[st.tone]}` }}>
      <div style={{ color: 'var(--txt)' }}>{st.reason}</div>
    </div>}
    <div className="muted small" style={{ margin: '6px 0 10px' }}>
      {s.syncLastOkAt ? `Последняя успешная: ${fmt(s.syncLastOkAt)}${s.syncLastPushed != null ? ` (отправлено ${s.syncLastPushed})` : ''}` : 'Успешной синхронизации ещё не было'}
      {s.syncLastAttemptAt && s.syncLastAttemptAt !== s.syncLastOkAt ? ` · последняя попытка: ${fmt(s.syncLastAttemptAt)}` : ''}
    </div>
    {!signedIn ? <div className="g brand-login">
      <BrandLoginLogo />
      <div className="muted small">Войдите почтой и паролем клиники (те же, что в модуле ОРИТ). Пароль вводится только здесь и не сохраняется.</div>
      <div className="g g2">
        <label className="field"><span className="fl">Почта клиники</span><input value={email} inputMode="email" autoCapitalize="off" autoComplete="username" onChange={e => setEmail(e.target.value)} /></label>
        <label className="field"><span className="fl">Пароль</span><input type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></label>
      </div>
      <details open={serverOpen} onToggle={e => setServerOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="muted small" style={{ minHeight: 36, display: 'flex', alignItems: 'center' }}>Сервер синхронизации: {SERVER_LABEL} · {hostOf(url)}</summary>
        <div className="g" style={{ marginTop: 8 }}>
          <label className="field"><span className="fl">Адрес сервера</span><input value={url} autoComplete="off" autoCapitalize="off" onChange={e => setUrl(e.target.value)} /></label>
          <div className="muted small">Если адрес другой, чем раньше, все карты этого устройства снова уйдут на него, а получение начнётся с начала. Ничего не удаляется.</div>
        </div>
      </details>
      <button className="btn pri" disabled={busy || !email.includes('@') || !password} onClick={() => void doSignIn()}>{busy ? 'Вхожу…' : 'Войти и включить'}</button>
    </div> : <div className="g">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <button className="btn pri" disabled={busy || running} onClick={() => void doNow()}>{busy || running ? 'Синхронизирую…' : 'Синхронизировать сейчас'}</button>
      </div>
      <div className="muted small sync-account">вход: {s.syncEmail} · {SERVER_LABEL}: {hostOf(s.syncUrl ?? '')}{' · '}
        <button type="button" className="link" disabled={busy} onClick={() => void syncSignOut().then(() => setMsg('Вы вышли. Карты на устройстве остались, отправка остановлена.'))}>Выйти</button>{' · '}
        <button type="button" className="link" disabled={busy} onClick={() => void syncSignOut().then(() => { setServerOpen(true); setMsg('Выберите сервер и войдите заново. Карты на устройстве остались.'); })}>Сменить сервер</button></div>
    </div>}
    {msg && <div className="note" style={{ marginTop: 8, color: 'var(--txt)' }}>{msg}</div>}
    {persisted !== null && <div style={{ marginTop: 12 }}>Хранилище защищено от автоочистки: {persisted ? 'да' : 'нет'}</div>}
    <div style={{ marginTop: 10 }}>
      <button type="button" className="btn sm sec" disabled={volumeConflictCount > 0} onClick={() => void downloadAllCases().catch((e: unknown) => setMsg(e instanceof Error && e.message === RESOLVE_FIRST ? RESOLVE_FIRST : 'Не удалось сохранить карты в файл. Карты на устройстве остались без изменений.'))}>Сохранить все карты в файл</button>{volumeConflictCount > 0 && <span className="muted small" style={{ marginLeft: 8 }}>{RESOLVE_FIRST}</span>}
    </div>
    <div className="muted small" style={{ marginTop: 8 }}>Записи сливаются по времени правки: побеждает более поздняя, проигравшая версия остаётся в истории правок. Ничего не удаляется. Фото-снимки показателей не синхронизируются.</div>
  </section>;
}
