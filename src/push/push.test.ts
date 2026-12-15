import { describe, expect, it } from 'vitest';
import { caseHash, fetchPushKey, pushSupport, readPushPrefs, savePushPrefs, sendUnsubscribe } from './push';

const resp = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

describe('уведомления наркозной карты: клиент', () => {
  it('сервер без push (404) — не поддерживает', async () => {
    expect(await fetchPushKey('https://s.example', 't', resp(404))).toEqual({ kind: 'old-server' });
  });
  it('сервер 1.3.0 (ключ без apps) — уведомления наркозной карты не поддерживает', async () => {
    expect(await fetchPushKey('https://s.example', 't', resp(200, { publicKey: 'BP4z', types: ['orders'] }))).toEqual({ kind: 'old-server' });
  });
  it('сервер 1.4.0 отдаёт ключ', async () => {
    expect(await fetchPushKey('https://s.example', 't', resp(200, { publicKey: 'BP4z', apps: ['icu', 'anesthesia'] }))).toEqual({ kind: 'ok', publicKey: 'BP4z' });
  });
  it('401 — нужен вход; нет сети — спокойная ошибка', async () => {
    expect((await fetchPushKey('https://s.example', 't', resp(401))).kind).toBe('auth');
    const f = (async () => { throw new TypeError('fail'); }) as unknown as typeof fetch;
    expect((await fetchPushKey('https://s.example', 't', f)).kind).toBe('error');
  });
  it('отписка на старом сервере не ошибка', async () => {
    expect(await sendUnsubscribe('https://s.example', 't', 'https://p/x', resp(404))).toBe(true);
  });
  it('iPad без «Домой» — нужна установка', () => {
    expect(pushSupport({ ua: 'Mozilla/5.0 (iPad; CPU OS 17_0)', iPadOs: false, standalone: false, hasPush: false })).toEqual({ ok: false, reason: 'ios-install' });
    expect(pushSupport({ ua: 'Mozilla/5.0 (Macintosh)', iPadOs: true, standalone: true, hasPush: true })).toEqual({ ok: true });
  });
  it('переключатели по умолчанию включены и хранятся на устройстве', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(readPushPrefs(store)).toEqual({ gap: true, bolus: true, infusion: true });
    savePushPrefs({ gap: false, bolus: true, infusion: true }, store);
    expect(readPushPrefs(store).gap).toBe(false);
  });
  it('ссылка на карту пациента', () => {
    expect(caseHash('c1', 'recovery')).toBe('#/case/c1/recovery');
    expect(caseHash('c1', 'closed')).toBe('#/case/c1/maintenance');
  });
});
