/** Логика синхронизации без сети и без базы: какие таблицы, как сравнивать версии (последняя запись побеждает). */
export const SYNC_TABLES = ['cases', 'drugs', 'thresholds', 'weightRules', 'drugAdmins', 'vitals', 'infusions', 'events', 'alarms', 'breeds', 'examLabLimits', 'clinicSettings', 'devices', 'regionalBlocks', 'caseTimers'] as const;
export type SyncTable = typeof SYNC_TABLES[number];
export type RemoteTable = 'cases' | 'records';
export const remoteTableOf = (t: SyncTable): RemoteTable => (t === 'cases' ? 'cases' : 'records');

export interface LocalRow { id: string; updatedAt: string; version: number; deviceId: string; deletedAt?: string | null; syncState?: string; [k: string]: unknown }
export interface RemoteRow {
  tbl: SyncTable; id: string; case_id: string | null; data: Record<string, unknown>;
  updated_at: string; version: number; device_id: string; deleted_at: string | null; server_updated_at?: string;
}

/** Ключ сравнения: время правки, затем номер версии, затем id устройства — детерминированно на всех устройствах. */
export function newer(a: { updatedAt: string; version: number; deviceId: string }, b: { updatedAt: string; version: number; deviceId: string }): number {
  const ta = Date.parse(a.updatedAt), tb = Date.parse(b.updatedAt);
  if (ta !== tb) return ta > tb ? 1 : -1;
  if (a.version !== b.version) return a.version > b.version ? 1 : -1;
  return a.deviceId === b.deviceId ? 0 : a.deviceId > b.deviceId ? 1 : -1;
}

export type MergeDecision = 'insert' | 'apply' | 'applyConflict' | 'keepLocal' | 'same';
/** Что делать с пришедшей с сервера строкой. applyConflict — локальная неотправленная правка старее серверной: берём серверную, локальную кладём в историю. */
export function decideMerge(local: LocalRow | undefined, remote: { updatedAt: string; version: number; deviceId: string }): MergeDecision {
  if (!local) return 'insert';
  const cmp = newer(remote, local);
  if (cmp === 0) return 'same';
  if (cmp < 0) return 'keepLocal';
  return local.syncState === 'pending' ? 'applyConflict' : 'apply';
}

/** Копия, которую можно отправить JSON-ом: Date → ISO, bigint → строка, без функций. Циклическая ссылка бросает ошибку — запись попадёт в «проблемные», остальные уйдут. */
export function jsonSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, val) => {
    if (typeof val === 'bigint') return String(val);
    if (typeof val === 'undefined' || typeof val === 'function' || typeof val === 'symbol') return undefined;
    return val;
  }));
}
const LOCAL_ONLY = new Set(['syncState']);
/** Поля, которые не уходят на сервер никогда (152-ФЗ: данные владельца животного). Остаются только на устройстве, где введены. */
export const NEVER_SENT: Partial<Record<SyncTable, readonly string[]>> = { cases: ['ownerName'] };
export function toRemote(tbl: SyncTable, rec: LocalRow): RemoteRow {
  const data: Record<string, unknown> = {};
  const never = NEVER_SENT[tbl] ?? [];
  for (const [k, v] of Object.entries(rec)) if (!LOCAL_ONLY.has(k) && !never.includes(k)) data[k] = v;
  // Снимки фото не отправляем — тяжело и не нужно на других устройствах.
  if (tbl === 'vitals') { delete data.thumbnailMonitor; delete data.thumbnailMachine; }
  return {
    tbl, id: rec.id, case_id: tbl === 'cases' ? rec.id : typeof rec.caseId === 'string' ? rec.caseId : null, data: jsonSafe(data),
    updated_at: rec.updatedAt, version: rec.version ?? 1, device_id: rec.deviceId ?? '', deleted_at: rec.deletedAt ?? null,
  };
}
export function fromRemote(r: RemoteRow): LocalRow {
  // Данных владельца на сервере нет: у карты с другого устройства поле пустое (своё значение engine сохраняет при обновлении).
  const blank: Record<string, unknown> = {};
  for (const f of NEVER_SENT[r.tbl] ?? []) blank[f] = '';
  return { ...blank, ...(r.data as LocalRow), id: r.id, updatedAt: r.updated_at, version: r.version, deviceId: r.device_id, deletedAt: r.deleted_at, syncState: 'synced' };
}

/** Курсор забора: отдельно для cases и records. */
export interface Cursor { cases: string | null; records: string | null }
export function parseCursor(s: string | null | undefined): Cursor {
  try { const c = JSON.parse(s ?? ''); return { cases: c?.cases ?? null, records: c?.records ?? null }; } catch { return { cases: null, records: null }; }
}

export function normalizeUrl(u: string): string { return u.trim().replace(/\/+$/, ''); }
/** Только https; http допустим лишь для localhost (проверка на своём компьютере). */
export function validServerUrl(u: string): boolean { return /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i.test(normalizeUrl(u)); }
export const validSupabaseUrl = validServerUrl;

// ---------- Серверы ----------
/** Сервер клиники (VPS) — основной. Адрес меняется в Настройках → Синхронизация → «Сервер синхронизации». */
export const DEFAULT_ICU_URL = 'https://icu.152-234-212-35.sslip.io';
export const DEFAULT_SUPABASE_URL = 'https://zaunkcdfafctqmyqmnhv.supabase.co';
/** Публичный (anon) ключ проекта — не секрет; доступ к данным даёт только вход пользователя клиники и RLS. */
export const DEFAULT_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InphdW5rY2RmYWZjdHFteXFtbmh2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU2ODI1MDIsImV4cCI6MjExMTI1ODUwMn0.3QMDxaDqKvyzXlLJRX1CyCoJTLo175IzZim1-0et6iA';
export type Provider = 'icu' | 'supabase';
export const PROVIDER_LABEL: Record<Provider, string> = { icu: 'Сервер клиники', supabase: 'Supabase (запасной)' };
/** Ключ сервера: при его смене курсор забора сбрасывается, а все локальные записи снова встают в очередь на отправку. */
export const serverKeyOf = (provider: Provider, url: string): string => `${provider}|${normalizeUrl(url).toLowerCase()}`;
export const hostOf = (url: string): string => normalizeUrl(url).replace(/^https?:\/\//i, '');

// ---------- Справочники, заводимые на каждом устройстве при первом запуске: одно и то же по смыслу, но с разными id ----------
/** Естественный ключ справочной записи. У одинаковых по смыслу записей с разных устройств он совпадает — тогда это одна запись. */
export function naturalKey(tbl: string, rec: object): string | null {
  const r = rec as Record<string, unknown>;
  const sp = String(r.species ?? '');
  switch (tbl) {
    case 'weightRules': return sp ? `w|${sp}` : null;
    case 'thresholds': case 'examLabLimits': return sp && r.parameter ? `${tbl}|${sp}|${String(r.parameter)}` : null;
    case 'breeds': return sp && r.name ? `b|${sp}|${String(r.name).trim().toLowerCase()}` : null;
    default: return null;
  }
}

// ---------- Ошибки: шаг, HTTP-код, понятный текст ----------
export type SyncStep = 'signin' | 'refresh' | 'push' | 'pull' | 'apply' | 'unknown';
export const STEP_RU: Record<SyncStep, string> = { signin: 'вход', refresh: 'обновление входа', push: 'отправка', pull: 'получение', apply: 'применение', unknown: 'синхронизация' };

export class SyncHttpError extends Error {
  constructor(public status: number, msg: string, public code = '', public body = '', public step: SyncStep = 'unknown') { super(msg); this.name = 'SyncHttpError'; }
}
/** Ошибка ввода пользователя (неверный адрес и т. п.): показывается как есть, без технической строки. */
export class UserInputError extends Error { constructor(msg: string) { super(msg); this.name = 'UserInputError'; } }
export class SyncStepError extends Error {
  constructor(public step: SyncStep, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = cause instanceof Error ? cause.name : 'SyncStepError';
    this.cause = cause;
  }
}
export function stepOf(e: unknown): SyncStep { return e instanceof SyncHttpError || e instanceof SyncStepError ? e.step : 'unknown'; }

const NET_RE = /failed to fetch|networkerror|load failed|network request failed|the internet connection appears to be offline|networkerror when attempting to fetch/i;
/** Настоящий сетевой сбой: отказ fetch / NetworkError / нет сети. Обычный TypeError сюда не входит. */
export function isNetworkError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e);
  const name = (e as Error)?.name ?? '';
  return name === 'NetworkError' || name === 'AbortError' || NET_RE.test(msg);
}

function techLine(e: unknown, step: SyncStep): string {
  const parts = [`шаг: ${STEP_RU[step]}`];
  if (e instanceof SyncHttpError) {
    parts.push(`HTTP ${e.status}`);
    if (e.code) parts.push(`код ${e.code}`);
    const body = (e.body || e.message).replace(/\s+/g, ' ').slice(0, 280);
    if (body) parts.push(body);
  } else {
    parts.push(`${e instanceof Error ? e.name : typeof e}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 280));
  }
  return parts.join(' · ');
}

export interface ExplainedError { message: string; tech: string; network: boolean; step: SyncStep }
/** Человеческое объяснение + техническая строка (имя, текст, HTTP, шаг). «Нет связи» — только у сетевых сбоев. */
export function explainSyncError(e: unknown, opts?: { online?: boolean; step?: SyncStep; provider?: Provider }): ExplainedError {
  const step = opts?.step ?? stepOf(e);
  const online = opts?.online ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
  if (e instanceof UserInputError) return { message: e.message, tech: '', network: false, step };
  const tech = techLine(e, step);
  const at = `на шаге «${STEP_RU[step]}»`;
  const intact = 'Данные сохранены на устройстве и уйдут при следующей синхронизации.';
  if (e instanceof SyncHttpError) {
    const raw = `${e.message}${e.status ? ` (HTTP ${e.status})` : ''}`;
    let message: string;
    if (/invalid login|invalid_credentials/i.test(e.message) || e.code === 'invalid_credentials') message = `Неверная почта или пароль ${at}. ${raw}`;
    else if (needsRelogin(e)) message = `Вход устарел — войдите заново. ${raw}`;
    else if (/invalid api key/i.test(e.message)) message = `Неверный публичный ключ проекта. ${raw}`;
    else if (e.status === 401 || e.status === 403) message = `Нет доступа ${at} (вход не принят сервером или запрещено правилами доступа). ${raw}`;
    else if (e.status === 429) message = `${e.message} (HTTP 429)`;
    else if (opts?.provider !== 'supabase' && (e.status === 404 || e.status === 405)) message = `Сервер клиники не нашёл нужный адрес ${at} — проверьте адрес сервера в Настройках или обновление сервиса. ${raw}`;
    else if (e.status === 404 || e.status === 405 || /PGRST20[25]|42P01|42883|could not find the (table|function)/i.test(e.message)) message = `В Supabase не найдены таблицы наркозной карты — не применена схема. ${raw}`;
    else if (e.status >= 500) message = `Сервер временно не отвечает ${at}. ${raw}`;
    else message = `Ошибка сервера ${at}. ${raw}`;
    return { message, tech, network: false, step };
  }
  if (isNetworkError(e)) {
    if (!online) return { message: `Нет связи с сервером ${at} — проверьте интернет. ${intact}`, tech, network: true, step };
    return { message: `Не удалось обратиться к серверу ${at}. Интернет на устройстве есть — возможна блокировка запроса сетью или браузером. ${intact}`, tech, network: true, step };
  }
  const msg = e instanceof Error ? e.message : String(e);
  return { message: `Сбой в программе ${at}: ${e instanceof Error ? e.name : 'Error'}: ${msg}. Данные на устройстве целы.`, tech, network: false, step };
}
export function describeSyncError(e: unknown, opts?: { online?: boolean; step?: SyncStep; provider?: Provider }): string {
  const x = explainSyncError(e, opts);
  return `${x.message} ${x.tech}`.trim();
}
/** Ошибка, после которой нужен новый вход (токен недействителен). */
export function needsRelogin(e: unknown): boolean {
  return e instanceof SyncHttpError && (/refresh_token|invalid refresh|session.*(expired|not found)/i.test(e.message) || e.code === 'refresh_token_not_found' || e.code === 'invalid_token' || (e.status === 400 && /refresh/i.test(e.message)));
}
export function ruRecords(n: number): string {
  const a = Math.abs(n) % 100, b = a % 10;
  return `${n} ${a > 10 && a < 20 ? 'записей' : b === 1 ? 'запись' : b >= 2 && b <= 4 ? 'записи' : 'записей'}`;
}
/** Короткий текст ошибки для списка проблемных записей. */
export function errorBrief(e: unknown): string {
  const s = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return s.replace(/\s+/g, ' ').slice(0, 200);
}
