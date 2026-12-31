/** Логика синхронизации без сети и без базы: какие таблицы, как сравнивать версии (последняя запись побеждает). */
export const SYNC_TABLES = ['cases', 'drugs', 'thresholds', 'weightRules', 'drugAdmins', 'vitals', 'infusions', 'events', 'alarms', 'breeds', 'examLabLimits', 'clinicSettings', 'devices', 'regionalBlocks', 'caseTimers'] as const;
export type SyncTable = typeof SYNC_TABLES[number];
export type RemoteTable = 'cases' | 'records';
export const remoteTableOf = (t: SyncTable): RemoteTable => (t === 'cases' ? 'cases' : 'records');

export interface LocalRow {
  id: string; updatedAt: string; version: number; deviceId: string; deletedAt?: string | null; syncState?: string; [k: string]: unknown;
  /** icu-sync 1.5.2: время этой правки на сервере (effective_updated_at), если часы устройства были впереди. Исходный updatedAt не меняется. */
  serverUpdatedAt?: string;
  /** updatedAt|version локальной записи, к которой относятся serverUpdatedAt и serverWins: правка после этого делает их недействительными. */
  serverSeenAt?: string;
  /** Сервер сообщил, что его текущая запись другая (повтор с другим stored или rejected): при pull взять серверную, если локальную не правили. */
  serverWins?: boolean;
}
export interface PushResult { tbl: string; id: string; status: 'stored' | 'duplicate' | 'rejected'; client_updated_at?: string; effective_updated_at?: string; stored?: RemoteRow }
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

const seenKey = (l: LocalRow) => l.updatedAt + '|' + l.version;
/** Локальную запись не правили с тех пор, как сервер сообщил своё время или свою версию. */
export const serverSeenUnchanged = (l: LocalRow) => l.serverSeenAt === seenKey(l);
export const seenKeyOf = seenKey;
export type MergeDecision = 'insert' | 'apply' | 'applyConflict' | 'keepLocal' | 'same';
/** Что делать с пришедшей с сервера строкой. applyConflict — локальная неотправленная правка старее серверной: берём серверную, локальную кладём в историю. */
export function decideMerge(local: LocalRow | undefined, remote: { updatedAt: string; version: number; deviceId: string }): MergeDecision {
  if (!local) return 'insert';
  if (local.serverWins && serverSeenUnchanged(local)) return local.syncState === 'pending' ? 'applyConflict' : 'apply';
  // Часы устройства были впереди: сравниваем серверное время нашей правки, а не её исходное время из будущего.
  const mine = local.serverUpdatedAt && serverSeenUnchanged(local) ? { ...local, updatedAt: local.serverUpdatedAt } : local;
  const cmp = newer(remote, mine);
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
const LOCAL_ONLY = new Set(['syncState', 'serverUpdatedAt', 'serverSeenAt', 'serverWins']);
/** Поля, которые не уходят на сервер никогда. С 10.12.2026 (решение Александра) пусто: ownerName карт синхронизируется
 *  (сервер icu-sync 1.2.0 хранит его; сервер 1.1.0 его отбрасывает — тогда клиент не даёт затереть своего владельца, см. engine). */
export const NEVER_SENT: Partial<Record<SyncTable, readonly string[]>> = {};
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
  // Старые записи без поля владельца: подставляем пустую строку, чтобы поле всегда было строкой.
  const blank: Record<string, unknown> = r.tbl === 'cases' ? { ownerName: '' } : {};
  for (const f of NEVER_SENT[r.tbl] ?? []) blank[f] = '';
  const data = { ...(r.data as LocalRow) };
  for (const k of LOCAL_ONLY) delete data[k];
  return { ...blank, ...data, id: r.id, updatedAt: r.updated_at, version: r.version, deviceId: r.device_id, deletedAt: r.deleted_at, syncState: 'synced' };
}

/** Курсор забора: отдельно для cases и records. */
export interface Cursor { cases: string | null; records: string | null }
export function parseCursor(s: string | null | undefined): Cursor {
  try { const c = JSON.parse(s ?? ''); return { cases: c?.cases ?? null, records: c?.records ?? null }; } catch { return { cases: null, records: null }; }
}

export function normalizeUrl(u: string): string { return u.trim().replace(/\/+$/, ''); }
/** Только https; http допустим лишь для localhost (проверка на своём компьютере). */
export function validServerUrl(u: string): boolean { return /^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i.test(normalizeUrl(u)); }
// ---------- Серверы ----------
/** Сервер клиники (VPS). Адрес можно поменять в Настройках → Синхронизация → «Сервер синхронизации». */
export const DEFAULT_ICU_URL = 'https://icu.152-234-212-35.sslip.io';
/** 'supabase' встречается только в уже сохранённых настройках старых версий — переезд переводит их на 'icu'. */
export type Provider = 'icu';
export type LegacyProvider = 'icu' | 'supabase';
export const SERVER_LABEL = 'Сервер клиники';
/** Ключ сервера: при его смене курсор забора сбрасывается, а все локальные записи снова встают в очередь на отправку. */
export const serverKeyOf = (provider: string, url: string): string => `${provider}|${normalizeUrl(url).toLowerCase()}`;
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
    let message: string;
    if (/invalid login|invalid_credentials/i.test(e.message) || e.code === 'invalid_credentials') message = `Неверная почта или пароль ${at}.`;
    else if (needsRelogin(e)) message = `Вход устарел — войдите заново.`;
    else if (e.status === 401 || e.status === 403) message = `Нет доступа ${at} (вход не принят сервером или запрещено правилами доступа).`;
    else if (e.status === 429) message = 'Слишком много запросов к серверу — попробуйте позже.';
    else if (e.status === 404 || e.status === 405) message = `Сервер клиники не нашёл нужный адрес ${at} — проверьте адрес сервера в Настройках или обновление сервиса.`;
    else if (e.status >= 500) message = `Сервер временно не отвечает ${at}.`;
    else message = `Ошибка сервера ${at}.`;
    return { message, tech, network: false, step };
  }
  if (isNetworkError(e)) {
    if (!online) return { message: `Нет связи с сервером ${at} — проверьте интернет. ${intact}`, tech, network: true, step };
    return { message: `Не удалось обратиться к серверу ${at}. Интернет на устройстве есть — возможна блокировка запроса сетью или браузером. ${intact}`, tech, network: true, step };
  }
  const msg = e instanceof Error ? e.name + ': ' + e.message : String(e);
  const reason = /quota/i.test(msg) ? ' На устройстве недостаточно места для хранения данных.' : ' Попробуйте ещё раз.';
  return { message: 'Сбой в программе ' + at + '.' + reason + ' Данные на устройстве целы.', tech, network: false, step };
}
export function describeSyncError(e: unknown, opts?: { online?: boolean; step?: SyncStep; provider?: Provider }): string {
  const x = explainSyncError(e, opts);
  console.error('Синхронизация:', e);
  return x.message;
}

/** Сообщения, сохранённые предыдущими версиями приложения, тоже показываем без технических подробностей. */
export function storedSyncError(text: string | null | undefined): string | null {
  if (!text) return null;
  if (text.startsWith('Объём препарата не отправлен:')) return text;
  if (text === 'Адрес сервера должен начинаться с https://' || !/[A-Za-z]/.test(text)) return text;
  if (/^(Неверная почта|Вход устарел|Нет доступа|Сервер клиники не нашёл|Сервер временно|Ошибка сервера)/.test(text)) {
    const end = text.indexOf('.');
    if (end >= 0) return text.slice(0, end + 1);
  }
  if (text.startsWith('Сбой в программе')) return 'Сбой синхронизации. Попробуйте ещё раз. Данные на устройстве целы.';
  if (text.startsWith('Не удалось обработать')) {
    const part = text.match(/^Не удалось обработать.*?\)\./);
    if (part) return part[0] + ' Попробуйте синхронизировать ещё раз.';
  }
  return 'Не удалось выполнить синхронизацию. Попробуйте ещё раз.';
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
