import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getLocalSettings, type LocalSettings } from '../db/db';
import { countPending } from '../sync/engine';
import { isSyncRunning, migrateSyncSettings, onSyncChange, runSync, syncSignIn, syncSignOut } from '../sync/run';
import { describeSyncError, hostOf, PROVIDER_LABEL, ruRecords, type Provider } from '../sync/core';
import { transports } from '../sync/transport';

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
  const loginReason = moved ? 'Устройство было подключено к Supabase. Войдите почтой и паролем клиники — все карты этого устройства уйдут на сервер клиники, данные на устройстве целы.' : null;
  if (!s.syncRefreshToken?.trim()) return { level: s.syncNeedsLogin ? 'login' : 'off', text: s.syncNeedsLogin ? loginText : 'Выключена — карты только на этом устройстве', tone: s.syncNeedsLogin ? 'amber' : 'mut', reason: s.syncNeedsLogin ? loginReason : null };
  if (s.syncNeedsLogin) return { level: 'login', text: loginText, tone: 'amber', reason: loginReason };
  if (running) return { level: 'running', text: 'Идёт синхронизация…', tone: 'blue', reason: null };
  if (!s.syncEnabled) return { level: 'off', text: 'Выключена — карты только на этом устройстве', tone: 'mut', reason: null };
  if (s.syncLastError) return { level: 'error', text: `Не синхронизировано${wait}`, tone: 'amber', reason: s.syncLastError };
  if (!online) return { level: 'wait', text: `Нет сети — отправим, когда появится${wait}`, tone: 'amber', reason: null };
  if (!s.syncLastOkAt) return { level: 'wait', text: `Включена, ещё не синхронизировалось${wait}`, tone: 'amber', reason: null };
  if (failN > 0) return { level: 'error', text: `Синхронизировано частично${got}${wait} · проблемных: ${failN}`, tone: 'amber', reason: s.syncLastError ?? s.syncLastFailedDetail ?? null };
  return { level: 'ok', text: `Синхронизировано${got}${wait}`, tone: n > 0 ? 'amber' : 'green', reason: null };
}

const COLORS: Record<SyncTone, string> = { mut: 'var(--mut)', amber: 'var(--orange)', blue: 'var(--blue)', red: 'var(--red)', green: 'var(--green)' };

/** Настройки → «Синхронизация»: вход почтой и паролем клиники, выбор сервера, «Синхронизировать сейчас», статус с причиной ошибки. */
export function SyncSection() {
  const s = useLiveQuery(() => getLocalSettings(), []) ?? null;
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [provider, setProvider] = useState<Provider>('icu');
  const [url, setUrl] = useState(transports.icu.defaults.url); const [key, setKey] = useState('');
  const [serverOpen, setServerOpen] = useState(false);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [running, setRunning] = useState(isSyncRunning());
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => { void migrateSyncSettings(); }, []);
  useEffect(() => { if (s && !filled && s.syncProvider) { setEmail(s.syncEmail ?? ''); setProvider(s.syncProvider); if (s.syncUrl) setUrl(s.syncUrl); setKey(s.syncAnonKey ?? ''); setFilled(true); } }, [s, filled]);
  const pickProvider = (p: Provider) => { setProvider(p); setUrl(transports[p].defaults.url); setKey(transports[p].defaults.anonKey); };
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
  const activeProvider: Provider = s.syncProvider ?? 'icu';
  const signedIn = !!s.syncRefreshToken?.trim();

  const doSignIn = async () => {
    setBusy(true); setMsg(null);
    try {
      await syncSignIn(email, password, { provider, url, anonKey: key }); setPassword('');
      const r = await runSync({ manual: true });
      const cur = await getLocalSettings();
      setMsg(r ? `Вход выполнен. Отправлено ${r.pushed}, получено с сервера: ${r.received}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}.` : (cur.syncLastError ?? 'Вход выполнен, но синхронизация не выполнена'));
    } catch (e) { setMsg(`Не удалось войти: ${describeSyncError(e, { provider })}`); }
    finally { setBusy(false); }
  };
  const doNow = async () => {
    setBusy(true); setMsg(null);
    const r = await runSync({ manual: true });
    const cur = await getLocalSettings();
    setMsg(r
      ? `Отправлено ${r.pushed}, получено с сервера: ${r.received} (новых на устройстве: ${r.pulled})${r.conflicts ? `, конфликтов ${r.conflicts} (старые версии в истории правок)` : ''}${r.failed.length ? `, проблемных: ${r.failed.length}` : ''}`
      : (cur.syncLastError ?? 'Синхронизация не выполнена'));
    setBusy(false);
  };

  return <section className="card" style={{ marginTop: 16 }} aria-label="Синхронизация">
    <div className="h">Синхронизация</div>
    <div className="muted small" style={{ marginBottom: 10 }}>Карты всегда сохраняются на этом устройстве. Синхронизация — по желанию: копия на сервере клиники, чтобы открыть те же карты на iPad, iPhone и компьютере. Имя владельца животного на сервер не отправляется — оно остаётся только на том устройстве, где введено.</div>
    <div className="note" role="status" style={{ borderLeft: `4px solid ${COLORS[st.tone]}`, color: '#fff' }}><b>{st.text}</b></div>
    {st.reason && <div className="note sync-reason" style={{ marginTop: 6, borderLeft: `4px solid ${COLORS[st.tone]}` }}>
      <div style={{ color: '#fff' }}>{st.reason}</div>
      {s.syncLastErrorTech && <div className="small sync-tech" style={{ marginTop: 4, wordBreak: 'break-word' }}>{s.syncLastErrorTech}</div>}
    </div>}
    <div className="muted small" style={{ margin: '6px 0 10px' }}>
      {s.syncLastOkAt ? `Последняя успешная: ${fmt(s.syncLastOkAt)}${s.syncLastPushed != null ? ` (отправлено ${s.syncLastPushed})` : ''}` : 'Успешной синхронизации ещё не было'}
      {s.syncLastAttemptAt && s.syncLastAttemptAt !== s.syncLastOkAt ? ` · последняя попытка: ${fmt(s.syncLastAttemptAt)}` : ''}
    </div>
    {!signedIn ? <div className="g">
      <div className="muted small">Войдите почтой и паролем клиники (те же, что в модуле ОРИТ). Пароль вводится только здесь и не сохраняется.</div>
      <div className="g g2">
        <label className="field"><span className="fl">Почта клиники</span><input value={email} inputMode="email" autoCapitalize="off" autoComplete="username" onChange={e => setEmail(e.target.value)} /></label>
        <label className="field"><span className="fl">Пароль</span><input type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></label>
      </div>
      <details open={serverOpen} onToggle={e => setServerOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="muted small" style={{ minHeight: 36, display: 'flex', alignItems: 'center' }}>Сервер синхронизации: {PROVIDER_LABEL[provider]} · {hostOf(url)}</summary>
        <div className="g" style={{ marginTop: 8 }}>
          <div className="seg">
            <button type="button" className={provider === 'icu' ? 'on' : ''} onClick={() => pickProvider('icu')}>Сервер клиники</button>
            <button type="button" className={provider === 'supabase' ? 'on' : ''} onClick={() => pickProvider('supabase')}>Supabase (запасной)</button>
          </div>
          <label className="field"><span className="fl">Адрес сервера</span><input value={url} autoComplete="off" autoCapitalize="off" onChange={e => setUrl(e.target.value)} /></label>
          {provider === 'supabase' && <label className="field"><span className="fl">Публичный ключ (anon)</span><input value={key} autoComplete="off" autoCapitalize="off" onChange={e => setKey(e.target.value)} /></label>}
          <div className="muted small">Если сервер другой, чем раньше, все карты этого устройства снова уйдут на него, а получение начнётся с начала. Ничего не удаляется.</div>
        </div>
      </details>
      <button className="btn pri" disabled={busy || !email.includes('@') || !password} onClick={() => void doSignIn()}>{busy ? 'Вхожу…' : 'Войти и включить'}</button>
    </div> : <div className="g">
      <div className="row" style={{ flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <button className="btn pri" disabled={busy || running} onClick={() => void doNow()}>{busy || running ? 'Синхронизирую…' : 'Синхронизировать сейчас'}</button>
      </div>
      <div className="muted small sync-account">вход: {s.syncEmail} · {PROVIDER_LABEL[activeProvider]}: {hostOf(s.syncUrl ?? '')}{' · '}
        <button type="button" className="link" disabled={busy} onClick={() => void syncSignOut().then(() => setMsg('Вы вышли. Карты на устройстве остались, отправка остановлена.'))}>Выйти</button>{' · '}
        <button type="button" className="link" disabled={busy} onClick={() => void syncSignOut().then(() => { setServerOpen(true); setMsg('Выберите сервер и войдите заново. Карты на устройстве остались.'); })}>Сменить сервер</button></div>
    </div>}
    {msg && <div className="note" style={{ marginTop: 8, color: '#fff' }}>{msg}</div>}
    <div className="muted small" style={{ marginTop: 8 }}>Записи сливаются по времени правки: побеждает более поздняя, проигравшая версия остаётся в истории правок. Ничего не удаляется. Фото-снимки показателей не синхронизируются.</div>
  </section>;
}
