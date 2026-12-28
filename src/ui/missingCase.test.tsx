// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, updateLocalSettings } from '../db/db';
import { transport } from '../sync/transport';
import type { RemoteRow } from '../sync/core';
import { PrintView } from './PrintView';
import { App } from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null; let el: HTMLDivElement;
const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function until(pred: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await tick();
}
async function mount(node: React.ReactElement) {
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(node); });
}
const text = () => el.textContent ?? '';

/** Сервер клиники в памяти: отдаёт одну карту cases. */
function fakeClinic(rows: RemoteRow[]) {
  const pulls = vi.fn();
  transport.refresh = async () => ({ accessToken: 'a', refreshToken: 'r2', expiresAt: Date.now() + 3_600_000 });
  transport.client = () => ({
    push: async () => [],
    pull: async (table) => { pulls(table); return table === 'cases' ? rows : []; },
  });
  return pulls;
}
const signIn = () => updateLocalSettings({ syncProvider: 'icu', syncEnabled: true, syncUrl: 'https://icu.example', syncRefreshToken: 'refresh', syncNeedsLogin: false, syncLastPulledAt: null });

beforeEach(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  await db.delete(); await db.open();
  sessionStorage.clear();
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null; el?.remove();
});

describe('карта открыта по ссылке, но её нет в этом окне', () => {
  it('PDF: при входе сразу тянет карту с сервера, показывает загрузку и затем сам PDF', async () => {
    const c = { ...newCase(), id: 'case-from-ipad', patientName: 'Тест' };
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const pulls = fakeClinic([]);
    transport.client = () => ({ push: async () => [], pull: async (table) => { pulls(table); await gate; return table === 'cases' ? [{ tbl: 'cases', id: c.id, case_id: c.id, data: c as unknown as Record<string, unknown>, updated_at: c.updatedAt, version: c.version, device_id: c.deviceId, deleted_at: null, server_updated_at: '2026-12-28T10:00:00.000Z' }] : []; } });
    await signIn();
    await mount(createElement(PrintView, { id: c.id }));
    await until(() => text().includes('Загружаю карту с сервера'));
    expect(text()).toContain('Загружаю карту с сервера…');
    expect(text()).not.toContain('Карта не найдена');
    await until(() => pulls.mock.calls.length > 0);
    expect(pulls).toHaveBeenCalled();
    release();
    await until(() => !!el.querySelector('.pdoc-bar'));
    expect(el.querySelector('.pdoc-bar')).not.toBeNull();
    expect(text()).toContain('Тест');
    expect(await db.cases.get(c.id)).toBeTruthy();
  });

  it('PDF: без входа в этом окне предлагает «Войти в синхронизацию» и запоминает возврат к PDF', async () => {
    const pulls = fakeClinic([]);
    await mount(createElement(PrintView, { id: 'case-x' }));
    await until(() => text().includes('Войти в синхронизацию'));
    expect(text()).toContain('Войти в синхронизацию');
    expect(text()).toContain('К списку карт');
    expect(pulls).not.toHaveBeenCalled();
    const btn = [...el.querySelectorAll('button')].find(b => b.textContent === 'Войти в синхронизацию')!;
    await act(async () => { btn.click(); });
    expect(location.hash).toBe('#/settings');
    expect(sessionStorage.getItem('anesth.returnAfterSync')).toBe('/case/case-x/print');
  });

  it('PDF: после синхронизации карты всё ещё нет — понятное сообщение и «Повторить синхронизацию»', async () => {
    fakeClinic([]);
    await signIn();
    await mount(createElement(PrintView, { id: 'nowhere' }));
    await until(() => text().includes('Повторить синхронизацию'));
    expect(text()).toContain('Карта не найдена');
    expect(text()).toContain('Повторить синхронизацию');
  });

  it('экран карты: зелёное «Сохранено» скрыто, пока карты нет, и сразу идёт запрос к серверу', async () => {
    location.hash = '#/case/missing-1/header';
    await mount(createElement(App));
    await until(() => text().includes('Войти в синхронизацию'));
    expect(text()).toContain('Карты нет в этом окне');
    expect(el.querySelector('.pill')).toBeNull();
    expect(text()).not.toContain('Сохранено');
  });

  it('экран карты: когда карта есть, «Сохранено» на месте', async () => {
    const c = { ...newCase(), id: 'here-1' };
    await db.cases.put(c);
    location.hash = '#/case/here-1/header';
    await mount(createElement(App));
    await until(() => !!el.querySelector('.pill'));
    expect(el.querySelector('.pill')).not.toBeNull();
  });
});
