import { useEffect, useState } from 'react';
import { getLocalSettings } from '../db/db';
import { migrateSyncSettings, onSyncChange, runSync, syncConfigured } from '../sync/run';

/** Фоновая синхронизация: раз в минуту, при появлении сети и при возвращении на экран. Возвращает короткий статус для шапки ('' если выключена). */
export function useSyncLoop(online: boolean): string {
  const [status, setStatus] = useState('');
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const s = await getLocalSettings();
      if (!alive) return;
      setStatus(s.syncNeedsLogin && !s.syncRefreshToken?.trim() ? 'войдите на сервер' : !syncConfigured(s) ? '' : s.syncLastError ? 'синхр. ошибка' : s.syncLastOkAt ? 'синхр. ✓' : 'синхр. …');
    };
    const off = onSyncChange(() => void refresh());
    void migrateSyncSettings().then(() => refresh());
    const tick = () => { void runSync(); };
    const vis = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', vis);
    if (online) tick();
    const i = setInterval(tick, 60_000);
    return () => { alive = false; off(); clearInterval(i); document.removeEventListener('visibilitychange', vis); };
  }, [online]);
  return status;
}
