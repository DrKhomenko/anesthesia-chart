import { getLocalSettings, updateLocalSettings, type LocalSettings } from '../db/db';
import type { Session } from './client';
import { transport } from './transport';
import { queueAllForSend, syncOnce, UNSAVED_VOLUME_SYNC, type SyncResult } from './engine';
import { fetchIcuPlans, flushIcuLinks, pendingIcu, realOps } from './icuBridge';
import type { IcuPlan } from '../core/icuLink';
import { DEFAULT_ICU_URL, SyncStepError, UserInputError, explainSyncError, needsRelogin, normalizeUrl, ruRecords, serverKeyOf, validServerUrl } from './core';

let session: Session | null = null;
let running: Promise<SyncResult | null> | null = null;
const listeners = new Set<() => void>();
export const onSyncChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const emit = () => listeners.forEach(f => f());
export const isSyncRunning = () => running !== null;

export function syncConfigured(s: LocalSettings): boolean {
  return syncSkipReason(s, true) === null;
}

/** Почему ручная синхронизация не пойдёт. online=false — «нет сети». Пароль не используем и не храним. */
export function syncSkipReason(s: LocalSettings, online: boolean): string | null {
  if (!s.syncEnabled) return 'синхронизация выключена';
  if (!s.syncRefreshToken?.trim()) return s.syncNeedsLogin ? 'нужно войти на новый сервер клиники' : 'нет входа — войдите почтой и паролем';
  if (!s.syncUrl?.trim()) return 'не указан адрес сервера';
  if (!online) return 'нет сети';
  return null;
}

export interface ServerChoice { url: string }

/**
 * Настройки со старого сервера (нет поля syncProvider или выбран запасной вариант): переводим на сервер клиники.
 * Прежний вход снимается, чтобы показать «Войдите на новый сервер клиники».
 * Локальные записи и очередь отправки не трогаются; при входе на сервер клиники все записи уйдут заново.
 */
export async function migrateSyncSettings(): Promise<LocalSettings> {
  const s = await getLocalSettings();
  if (s.syncProvider === 'icu') return s;
  const hadLogin = !!s.syncRefreshToken?.trim();
  const next = await updateLocalSettings(hadLogin
    ? { syncProvider: 'icu', syncUrl: DEFAULT_ICU_URL, syncAnonKey: '', syncRefreshToken: '', syncEnabled: true, syncNeedsLogin: true, syncMigratedFrom: 'supabase', syncLastPulledAt: null, syncServerKey: '', syncLastError: null, syncLastErrorTech: null }
    : { syncProvider: 'icu', syncUrl: DEFAULT_ICU_URL, syncAnonKey: '', syncServerKey: '' });
  emit();
  return next;
}

/** Вход пользователем клиники. Пароль не хранится: сохраняется только токен обновления. Остальные настройки не затираются.
 *  Если сервер другой, чем в прошлый раз (в том числе первый вход): курсор забора сбрасывается, ВСЕ локальные записи встают в очередь отправки. */
export async function syncSignIn(email: string, password: string, choice?: Partial<ServerChoice>): Promise<void> {
  const url = normalizeUrl(choice?.url?.trim() || transport.defaults.url);
  if (!validServerUrl(url)) throw new UserInputError('Адрес сервера должен начинаться с https://');
  const s = await transport.signIn(url, email.trim(), password);
  session = s;
  const key = serverKeyOf('icu', url);
  const cur = await getLocalSettings();
  if (cur.syncServerKey !== key) {
    await queueAllForSend();
    await updateLocalSettings({ syncLastPulledAt: null, syncLastPushed: 0, syncLastReceived: 0, syncLastPulled: 0, syncLastConflicts: 0, syncLastFailedCount: 0, syncLastFailedDetail: null, syncLastOkAt: null });
  }
  await updateLocalSettings({ syncProvider: 'icu', syncUrl: url, syncAnonKey: '', syncServerKey: key, syncEmail: email.trim(), syncRefreshToken: s.refreshToken, syncEnabled: true, syncNeedsLogin: false, syncMigratedFrom: null, syncLastError: null, syncLastErrorTech: null });
  emit();
}
/** Выход: убирает только вход. Данные на устройстве, адрес сервера и почта остаются. */
export async function syncSignOut(): Promise<void> {
  session = null;
  await updateLocalSettings({ syncRefreshToken: '', syncEnabled: false, syncNeedsLogin: false, syncLastError: null, syncLastErrorTech: null });
  emit();
}

export async function ensureSession(st: LocalSettings): Promise<void> {
  if (!session || session.expiresAt - Date.now() < 60_000) {
    try { session = await transport.refresh(st.syncUrl!, st.syncRefreshToken!); }
    catch (e) { throw e instanceof SyncStepError ? e : new SyncStepError('refresh', e); }
    await updateLocalSettings({ syncRefreshToken: session.refreshToken });
  }
}

/** Действующий токен для чтения данных ОРИТ (диагноз и анализы связанного листа). null — войти не удалось. */
export async function ensureSessionForRead(st: LocalSettings): Promise<string | null> {
  try { await ensureSession(st); return session?.accessToken ?? null; } catch { return null; }
}

/** Связь с листом ОРИТ: отправить в ОРИТ отмеченное время анестезии. Сбой не ломает синхронизацию карты — причина видна на экране карты, данные ждут. */
let icuErr: string | null = null;
export const icuBridgeError = () => icuErr;
async function flushToIcu(url: string): Promise<void> {
  try {
    if ((await pendingIcu()).length === 0) { icuErr = null; return; }
    await flushIcuLinks(realOps(url, session!.accessToken));
    icuErr = null;
  } catch (e) { console.error('Синхронизация:', e); icuErr = explainSyncError(e, { online: navigator.onLine, provider: 'icu' }).message; }
  emit();
}
/** Запросы «Анестезия» из ОРИТ (последние 36 ч). null — синхронизация не настроена или нет сети. */
export async function loadIcuPlans(): Promise<IcuPlan[] | null> {
  const st = await migrateSyncSettings();
  if (syncSkipReason(st, navigator.onLine)) return null;
  await ensureSession(st);
  return fetchIcuPlans(realOps(st.syncUrl!, session!.accessToken));
}

export interface RunSyncOpts { manual?: boolean }

function partialNote(r: SyncResult): string | null {
  if (!r.failed.length) return null;
  const volume = r.failed.find(f => f.error === UNSAVED_VOLUME_SYNC);
  if (volume) return volume.error;
  console.error('Синхронизация:', r.failed);
  return `Не удалось обработать ${ruRecords(r.failed.length)} (${r.failed[0].step === 'apply' ? 'применение' : 'отправка'}). Попробуйте синхронизировать ещё раз.`;
}

/** Один проход синхронизации, если она включена и есть вход. Ошибки не ломают работу карты — пишутся в статус с шагом и HTTP-кодом. */
export function runSync(opts: RunSyncOpts = {}): Promise<SyncResult | null> {
  if (running) return running;
  const manual = !!opts.manual;
  const p: Promise<SyncResult | null> = (async () => {
    const st = await migrateSyncSettings();
    const skip = syncSkipReason(st, navigator.onLine);
    if (skip) {
      if (manual) await updateLocalSettings({ syncLastError: `Не выполнено: ${skip}`, syncLastErrorTech: null, syncLastAttemptAt: new Date().toISOString() });
      return null;
    }
    await updateLocalSettings({ syncLastAttemptAt: new Date().toISOString() });
    try {
      await ensureSession(st);
      const r = await syncOnce(transport.client(st.syncUrl!, session!.accessToken), st.syncLastPulledAt);
      await flushToIcu(st.syncUrl!);
      const part = partialNote(r);
      await updateLocalSettings({
        syncLastPulledAt: JSON.stringify(r.cursor), syncLastOkAt: new Date().toISOString(),
        syncLastError: part, syncLastErrorTech: part ? r.failed.map(f => `${f.step} ${f.key}: ${f.error}`).join(' · ').slice(0, 400) : null,
        syncNeedsLogin: false,
        syncLastPushed: r.pushed, syncLastPulled: r.pulled, syncLastReceived: r.received, syncLastConflicts: r.conflicts,
        syncLastFailedCount: r.failed.length, syncLastFailedDetail: r.failed[0] ? `${r.failed[0].key}: ${r.failed[0].error}` : null,
      });
      return r;
    } catch (e) {
      session = null;
      console.error('Синхронизация:', e);
      const x = explainSyncError(e, { online: navigator.onLine, provider: 'icu' });
      await updateLocalSettings({ syncLastError: x.message, syncLastErrorTech: x.tech, ...(needsRelogin(e) ? { syncNeedsLogin: true } : {}) });
      return null;
    }
  })().finally(() => { running = null; emit(); });
  running = p;
  emit();
  return p;
}

/** Для уведомлений: адрес сервера и свежий токен входа. token = null — синхронизация не настроена или вход не удался. */
export async function syncAuthForPush(): Promise<{ url: string; token: string | null; reason: string }> {
  const st = await migrateSyncSettings();
  const url = st.syncUrl?.trim() || DEFAULT_ICU_URL;
  if (!st.syncEnabled || !st.syncRefreshToken?.trim()) return { url, token: null, reason: 'Сначала войдите на сервер клиники: Настройки → Синхронизация' };
  try {
    await ensureSession(st);
    return session?.accessToken ? { url, token: session.accessToken, reason: '' } : { url, token: null, reason: 'Не удалось войти на сервер клиники' };
  } catch { return { url, token: null, reason: 'Не удалось войти на сервер клиники — проверьте сеть и вход в синхронизации' }; }
}
