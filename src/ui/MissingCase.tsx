import { useEffect, useRef, useState } from 'react';
import { db, getLocalSettings } from '../db/db';
import { migrateSyncSettings, runSync } from '../sync/run';
import { go } from './App';
import { storedSyncError } from '../sync/core';

const RETURN_KEY = 'anesth.returnAfterSync';
/** Запомнить, куда вернуться после входа в синхронизацию (только маршруты карты). */
export function rememberCaseReturn(path: string): void {
  try { if (/^\/case\/[\w-]+(\/[\w-]+)?$/.test(path)) sessionStorage.setItem(RETURN_KEY, path); } catch { /* хранилище недоступно — вернёмся в список */ }
}
export function takeCaseReturn(): string | null {
  try {
    const v = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    return v && /^\/case\/[\w-]+(\/[\w-]+)?$/.test(v) ? v : null;
  } catch { return null; }
}

type Phase = 'checking' | 'pulling' | 'login' | 'absent';
const signedIn = (s: { syncEnabled?: boolean; syncRefreshToken?: string; syncNeedsLogin?: boolean }) =>
  !!s.syncEnabled && !!s.syncRefreshToken?.trim() && !s.syncNeedsLogin;

/** Карты нет в локальной базе этого окна: сразу тянем с сервера, если здесь есть вход; иначе предлагаем войти. Общий для экрана карты и PDF. */
export function MissingCaseCard({ id, returnTo }: { id: string; returnTo: string }) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const pull = async () => {
    setPhase('pulling'); setNote(null);
    const r = await runSync({ manual: true });
    if (!alive.current || (await db.cases.get(id))) return; // карта пришла — useLiveQuery сам покажет её
    const s = await getLocalSettings();
    if (!signedIn(s)) { setPhase('login'); return; }
    setNote(!r ? (storedSyncError(s.syncLastError) ?? 'Синхронизация не выполнена') : s.syncLastError ? storedSyncError(s.syncLastError)
      : 'После синхронизации карты здесь всё ещё нет. Возможно, другое устройство ещё не отправило её на сервер.');
    setPhase('absent');
  };

  useEffect(() => {
    let on = true;
    setPhase('checking'); setNote(null);
    void migrateSyncSettings().then(s => {
      if (!on) return;
      if (signedIn(s)) void pull(); else setPhase('login');
    });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const toList = <button className="btn sec" onClick={() => go('/')}>К списку карт</button>;
  return <section className="card missing-case" style={{ maxWidth: 640, margin: '0 auto', textAlign: 'left' }} role="status">
    {phase === 'checking' || phase === 'pulling'
      ? <><div className="h">Загружаю карту с сервера…</div><p className="muted">Карты нет в этом окне — проверяю сервер клиники.</p></>
      : phase === 'login'
        ? <><div className="h">Карты нет в этом окне</div>
          <p className="muted">Это окно Safari хранит данные отдельно от иконки на экране «Домой», и вход в синхронизацию здесь ещё не выполнен. Войдите — и вернётесь к этой карте.</p>
          <div className="bar" style={{ position: 'static', padding: 0, gap: 10 }}>
            <button className="btn pri" onClick={() => { rememberCaseReturn(returnTo); go('/settings'); }}>Войти в синхронизацию</button>{toList}</div></>
        : <><div className="h">Карта не найдена</div><p className="muted">{note}</p>
          <div className="bar" style={{ position: 'static', padding: 0, gap: 10 }}>
            <button className="btn pri" onClick={() => void pull()}>Повторить синхронизацию</button>{toList}</div></>}
  </section>;
}
