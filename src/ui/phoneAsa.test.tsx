// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db } from '../db/db';
import { App } from './App';
import { resetUnsavedForTests } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals();
  location.hash = '';
});

it('новая карта на телефоне показывает одно напоминание ASA при переходах между этапами', async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  const errors: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args.map(String).join(' ')); });
  await db.delete(); await db.open();
  location.hash = '#/';
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(StrictMode, null, createElement(App))));
  const banners = () => [...el.querySelectorAll('button')].filter(b => b.textContent === 'ASA не указан — выбрать');
  const create = () => [...el.querySelectorAll('button')].find(b => b.textContent?.includes('Новая карта'));
  for (let i = 0; i < 60 && !create(); i++) await tick();
  await act(async () => { create()!.click(); });
  for (let i = 0; i < 60 && !banners().length; i++) await tick();
  await tick();
  const c = (await db.cases.toArray())[0];
  expect(c).toBeTruthy();
  expect(banners()).toHaveLength(1);

  for (const stage of ['premed', 'header', 'induction', 'maintenance', 'recovery', 'header']) {
    await act(async () => { location.hash = '#/case/' + c.id + '/' + stage; dispatchEvent(new HashChangeEvent('hashchange')); });
    await tick(); await tick();
    expect(banners(), stage).toHaveLength(1);
  }
  expect(errors.filter(e => e.includes('same key'))).toEqual([]);
  const slot = el.querySelector<HTMLElement>('.asa-reminder-slot')!;
  expect(['sticky', 'fixed', 'absolute']).not.toContain(getComputedStyle(slot).position);
});
