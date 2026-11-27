import { getLocalSettings, updateLocalSettings, type LocalSettings } from '../db/db';
import type { Session } from './client';
import { transports } from './transport';
import { queueAllForSend, syncOnce, type SyncResult } from './engine';
import { DEFAULT_ICU_URL, SyncStepError, UserInputError, explainSyncError, needsRelogin, normalizeUrl, ruRecords, serverKeyOf, validServerUrl, type Provider } from './core';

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
  if (!s.syncUrl?.trim() || (s.syncProvider === 'supabase' && !s.syncAnonKey?.trim())) return 'не указан адрес сервера';
  if (!online) return 'нет сети';
  return null;
}

export interface ServerChoice { provider: Provider; url: string; anonKey: string }

/**
 * Настройки от версии до переезда (нет поля syncProvider): устройство могло быть подключено к Supabase.
 * Основным становится сервер клиники; прежний вход снимается, чтобы показать «Войдите на новый сервер клиники».
 * Данные на устройстве не трогаются; при входе на новый сервер все записи встанут в очередь на отправку.
 */
export async function migrateSyncSettings(): Promise<LocalSettings> {
  const s = await getLocalSettings();
  if (s.syncProvider) return s;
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
  const provider: Provider = choice?.provider ?? 'icu';
  const tr = transports[provider];
  const url = normalizeUrl(choice?.url?.trim() || tr.defaults.url);
  const anonKey = (choice?.anonKey ?? tr.defaults.anonKey).trim();
  if (!validServerUrl(url)) throw new UserInputError('Адрес сервера должен начинаться с https://');
  if (provider === 'supabase' && !anonKey) throw new UserInputError('Для Supabase нужен публичный ключ (anon)');
  const s = await tr.signIn(url, anonKey, email.trim(), password);
  session = s;
  const key = serverKeyOf(provider, url);
  const cur = await getLocalSettings();
  if (cur.syncServerKey !== key) {
    await queueAllForSend();
    await updateLocalSettings({ syncLastPulledAt: null, syncLastPushed: 0, syncLastReceived: 0, syncLastPulled: 0, syncLastConflicts: 0, syncLastFailedCount: 0, syncLastFailedDetail: null, syncLastOkAt: null });
  }
  await updateLocalSettings({ syncProvider: provider, syncUrl: url, syncAnonKey: anonKey, syncServerKey: key, syncEmail: email.trim(), syncRefreshToken: s.refreshToken, syncEnabled: true, syncNeedsLogin: false, syncMigratedFrom: null, syncLastError: null, syncLastErrorTech: null });
  emit();
}
/** Выход: убирает только вход. Данные на устройстве, адрес сервера и почта остаются. */
export async function syncSignOut(): Promise<void> {
  session = null;
  await updateLocalSettings({ syncRefreshToken: '', syncEnabled: false, syncNeedsLogin: false, syncLastError: null, syncLastErrorTech: null });
  emit();
}

export interface RunSyncOpts { manual?: boolean }

function partialNote(r: SyncResult): string | null {
  if (!r.failed.length) return null;
  const sample = r.failed.slice(0, 3).map(f => `${f.key}: ${f.error}`).join('; ');
  return `Не удалось обработать ${ruRecords(r.failed.length)} (${r.failed[0].step === 'apply' ? 'применение' : 'отправка'}). ${sample}`;
}

/** Один проход синхронизации, если она включена и есть вход. Ошибки не ломают работу карты — пишутся в статус с шагом и HTTP-кодом. */
export function runSync(opts: RunSyncOpts = {}): Promise<SyncResult | null> {
  if (running) return running;
  const manual = !!opts.manual;
  const p: Promise<SyncResult | null> = (async () => {
    const st = await migrateSyncSettings();
    const provider: Provider = st.syncProvider ?? 'icu';
    const tr = transports[provider];
    const skip = syncSkipReason(st, navigator.onLine);
    if (skip) {
      if (manual) await updateLocalSettings({ syncLastError: `Не выполнено: ${skip}`, syncLastErrorTech: null, syncLastAttemptAt: new Date().toISOString() });
      return null;
    }
    await updateLocalSettings({ syncLastAttemptAt: new Date().toISOString() });
    try {
      if (!session || session.expiresAt - Date.now() < 60_000) {
        try { session = await tr.refresh(st.syncUrl!, st.syncAnonKey ?? '', st.syncRefreshToken!); }
        catch (e) { throw e instanceof SyncStepError ? e : new SyncStepError('refresh', e); }
        await updateLocalSettings({ syncRefreshToken: session.refreshToken });
      }
      const r = await syncOnce(tr.client(st.syncUrl!, st.syncAnonKey ?? '', session.accessToken), st.syncLastPulledAt);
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
      const x = explainSyncError(e, { online: navigator.onLine, provider });
      await updateLocalSettings({ syncLastError: x.message, syncLastErrorTech: x.tech, ...(needsRelogin(e) ? { syncNeedsLogin: true } : {}) });
      return null;
    }
  })().finally(() => { running = null; emit(); });
  running = p;
  emit();
  return p;
}
