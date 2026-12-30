// Web Push для наркозной карты. Подписка уходит на сервер с пометкой app: 'anesthesia', id устройства, переключателями типов
// и интервалом напоминания, выставленным на этом устройстве. Старый сервер (1.3.0) принимает подписку, но не знает про наркозные карты —
// это определяется по ответу /push/key без поля apps; тогда показываем спокойное «сервер пока не поддерживает уведомления наркозной карты».
import { normalizeUrl } from '../sync/core';

export type PushType = 'gap' | 'bolus' | 'infusion';
export type PushPrefs = Record<PushType, boolean>;
export const PUSH_TYPES: { id: PushType; label: string }[] = [
  { id: 'gap', label: '⏱ Давно без записи показателей' },
  { id: 'bolus', label: 'Окончание болюса' },
  { id: 'infusion', label: 'Окончание инфузии' },
];
export const DEFAULT_PUSH_PREFS: PushPrefs = { gap: true, bolus: true, infusion: true };
const PREFS_KEY = 'anesth.pushPrefs';
const ON_KEY = 'anesth.pushOn';

export function readPushPrefs(store: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): PushPrefs {
  try {
    const v = JSON.parse(store?.getItem(PREFS_KEY) || '{}') as Record<string, unknown>;
    const out = { ...DEFAULT_PUSH_PREFS };
    for (const k of Object.keys(out) as PushType[]) if (typeof v[k] === 'boolean') out[k] = v[k] as boolean;
    return out;
  } catch { return { ...DEFAULT_PUSH_PREFS }; }
}
export function savePushPrefs(p: PushPrefs, store: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): void {
  try { store?.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* приватный режим */ }
}

export type PushSupport = { ok: true } | { ok: false; reason: 'unsupported' | 'ios-install' };
export interface SupportEnv { ua: string; iPadOs: boolean; standalone: boolean; hasPush: boolean }
export function supportEnv(): SupportEnv {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return { ua: '', iPadOs: false, standalone: false, hasPush: false };
  const ua = navigator.userAgent;
  return {
    ua,
    iPadOs: /Macintosh/.test(ua) && navigator.maxTouchPoints > 1,
    standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches,
    hasPush: 'PushManager' in window && 'Notification' in window && 'serviceWorker' in navigator,
  };
}
/** На iPhone/iPad push есть только у приложения, добавленного на экран «Домой» (iOS 16.4+). */
export function pushSupport(e: SupportEnv = supportEnv()): PushSupport {
  const iOS = /iPad|iPhone|iPod/.test(e.ua) || e.iPadOs;
  if (iOS && !e.standalone) return { ok: false, reason: 'ios-install' };
  if (!e.hasPush) return iOS ? { ok: false, reason: 'ios-install' } : { ok: false, reason: 'unsupported' };
  return { ok: true };
}

export function b64uToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type KeyResult = { kind: 'ok'; publicKey: string } | { kind: 'old-server' } | { kind: 'auth' } | { kind: 'error'; message: string };
/** Сервер поддерживает уведомления наркозной карты, только если в /push/key есть apps с 'anesthesia'. */
export async function fetchPushKey(url: string, token: string, f: typeof fetch = fetch): Promise<KeyResult> {
  let res: Response;
  try { res = await f(`${normalizeUrl(url)}/push/key`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }); }
  catch { return { kind: 'error', message: 'Нет связи с сервером' }; }
  if (res.status === 404 || res.status === 405 || res.status === 501) return { kind: 'old-server' };
  if (res.status === 401 || res.status === 403) return { kind: 'auth' };
  if (!res.ok) { console.error('Уведомления:', res.status); return { kind: 'error', message: 'Сервер не ответил на запрос уведомлений. Попробуйте ещё раз.' }; }
  try {
    const b = await res.json();
    if (typeof b?.publicKey !== 'string' || !b.publicKey) return { kind: 'old-server' };
    if (!Array.isArray(b.apps) || !b.apps.includes('anesthesia')) return { kind: 'old-server' };
    return { kind: 'ok', publicKey: b.publicKey };
  } catch { return { kind: 'old-server' }; }
}

export interface SubBody { subscription: unknown; deviceId: string; prefs: PushPrefs & { app: 'anesthesia'; intervalMin: number; reminderEnabled: boolean } }
export async function sendSubscription(url: string, token: string, body: SubBody, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${normalizeUrl(url)}/push/subscribe`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return res.ok;
  } catch { return false; }
}
export async function sendUnsubscribe(url: string, token: string, endpoint: string, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await f(`${normalizeUrl(url)}/push/unsubscribe`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }) });
    return res.ok || res.status === 404;
  } catch { return false; }
}
export const pushFlagOn = () => { try { return localStorage.getItem(ON_KEY) === '1'; } catch { return false; } };
export const setPushFlag = (on: boolean) => { try { if (on) localStorage.setItem(ON_KEY, '1'); else localStorage.removeItem(ON_KEY); } catch { /* нет хранилища */ } };

const STAGES = ['header', 'premed', 'induction', 'maintenance', 'recovery'];
/** Хеш карты пациента из уведомления. */
export function caseHash(caseId: string, stage?: string | null): string {
  const s = stage && STAGES.includes(stage) ? stage : 'maintenance';
  return `#/case/${encodeURIComponent(caseId)}/${s}`;
}
