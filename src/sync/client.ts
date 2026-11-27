import { normalizeUrl, SyncHttpError, SyncStepError, type RemoteRow, type RemoteTable, type SyncStep } from './core';

export interface Session { accessToken: string; refreshToken: string; expiresAt: number }
export interface SyncClient {
  /** Возвращает «tbl:id» строк, которые сервер отклонил, потому что у него версия позже. */
  push(rows: RemoteRow[]): Promise<string[]>;
  pull(table: RemoteTable, since: string | null, limit: number): Promise<RemoteRow[]>;
}

const clip = (s: string, n = 400) => s.replace(/\s+/g, ' ').slice(0, n);

async function j(res: Response, step: SyncStep) {
  const text = await res.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!res.ok) {
    const m = body?.error_description || body?.msg || body?.message || body?.error || `HTTP ${res.status}`;
    throw new SyncHttpError(res.status, String(m), String(body?.error_code ?? body?.code ?? ''), clip(text), step);
  }
  return body;
}
/** fetch с привязкой к шагу: сетевой сбой получает шаг, HTTP-ошибка — шаг, код и тело ответа. */
async function send(url: string, init: RequestInit, step: SyncStep): Promise<any> {
  // Зависший запрос не должен блокировать синхронизацию навсегда: через 45 с обрываем (это сетевой сбой, данные в очереди целы).
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 45_000) : null;
  try {
    let res: Response;
    try { res = await fetch(url, ctl ? { ...init, signal: ctl.signal } : init); } catch (e) { throw new SyncStepError(step, e); }
    return await j(res, step);
  } finally { if (timer) clearTimeout(timer); }
}
const toSession = (b: any): Session => ({ accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + (Number(b.expires_in) || 3600) * 1000 });
const unexpected = (step: SyncStep, v: unknown) => new SyncHttpError(200, 'Сервер вернул неожиданный ответ', '', clip(JSON.stringify(v) ?? ''), step);

// ---------- Supabase (запасной) ----------
/** Вход общей учётной записью клиники (Supabase Auth, email + пароль). Пароль не сохраняется. */
export async function signIn(url: string, anonKey: string, email: string, password: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }, 'signin'));
}
export async function refreshSession(url: string, anonKey: string, refreshToken: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: anonKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) }, 'refresh'));
}
export function httpClient(url: string, anonKey: string, accessToken: string): SyncClient {
  const base = normalizeUrl(url);
  const h = { apikey: anonKey, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' };
  return {
    async push(rows) {
      if (!rows.length) return [];
      const res = await send(`${base}/rest/v1/rpc/sync_push`, { method: 'POST', headers: h, body: JSON.stringify({ p_rows: rows }) }, 'push');
      return Array.isArray(res) ? res.map(String) : [];
    },
    async pull(table, since, limit) {
      const q = new URLSearchParams({ select: '*', order: 'server_updated_at.asc', limit: String(limit) });
      if (since) q.set('server_updated_at', `gt.${since}`);
      const rows = await send(`${base}/rest/v1/${table}?${q}`, { headers: h }, 'pull');
      if (!Array.isArray(rows)) throw unexpected('pull', rows);
      return (rows as any[]).map(r => ({ ...r, tbl: table === 'cases' ? 'cases' : r.tbl }));
    },
  };
}

// ---------- Сервер клиники (свой VPS): тот же вход, что у модуля ОРИТ, своё пространство /anesthesia/sync ----------
export async function icuSignIn(url: string, email: string, password: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }, 'signin'));
}
export async function icuRefresh(url: string, refreshToken: string): Promise<Session> {
  return toSession(await send(`${normalizeUrl(url)}/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) }, 'refresh'));
}
export function icuClient(url: string, accessToken: string): SyncClient {
  const base = normalizeUrl(url);
  const h = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  return {
    async push(rows) {
      if (!rows.length) return [];
      const res = await send(`${base}/anesthesia/sync/push`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) }, 'push');
      return Array.isArray(res?.rejected) ? res.rejected.map(String) : [];
    },
    async pull(table, since, limit) {
      const q = new URLSearchParams({ kind: table, limit: String(limit) });
      if (since) q.set('since', since);
      const res = await send(`${base}/anesthesia/sync/pull?${q}`, { headers: h }, 'pull');
      if (!Array.isArray(res?.rows)) throw unexpected('pull', res);
      return res.rows as RemoteRow[];
    },
  };
}
