// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { App } from './App';
import { applySharedTheme } from './theme';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = '';
  localStorage.removeItem('icu.theme'); document.documentElement.classList.remove('dark');
  location.hash = '';
});

it('светлая тема по умолчанию, тёмная только по общей настройке ОРИТ', () => {
  localStorage.removeItem('icu.theme');
  applySharedTheme();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
  localStorage.setItem('icu.theme', 'dark');
  applySharedTheme();
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  localStorage.removeItem('icu.theme');
  applySharedTheme();
  expect(document.documentElement.classList.contains('dark')).toBe(false);
});

it('общая шапка без вкладки «Наркоз» и полоса пациента', async () => {
  const c = { ...newCase(), id: 'unified-design', patientName: 'Тестовый пациент', species: 'dog' as const, weightKg: '12,5', asaClass: 2 as const };
  await db.cases.put(c);
  location.hash = '#/case/unified-design/induction';
  const el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 100 && !el.querySelector('.pstrip'); i++) await tick();
  const header = el.querySelector('.hdr')!;
  expect(header).toBeTruthy();
  expect([...header.querySelectorAll('.mod')].map(b => b.textContent)).toEqual(['Приёмы', 'Стационар/ОРИТ', 'Склад']);
  expect((header.querySelectorAll('.mod')[0] as HTMLButtonElement).disabled).toBe(true);
  expect((header.querySelectorAll('.mod')[2] as HTMLButtonElement).disabled).toBe(true);
  expect(header.querySelector('img')!.getAttribute('src')).toBe(import.meta.env.BASE_URL + 'brand/mark-flat.svg');
  expect(el.querySelector('.pstrip')!.textContent).toContain('Тестовый пациент');
  expect(el.querySelector('.pstrip')!.textContent).toContain('12,5 кг');
  expect(el.querySelectorAll('.steps button')).toHaveLength(5);
  expect((await db.cases.get(c.id))?.weightKg).toBe('12,5');
});

it('список карт показывает инициалы врача последней карты, таймер подписан', async () => {
  const c = { ...newCase(), id: 'unified-design-2', patientName: 'Тестовый пациент', anesthesiologist: 'Тестовый врач' };
  await db.cases.put(c);
  location.hash = '#/';
  const el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 100 && el.querySelector('.hdr .avatar')?.textContent !== 'ТВ'; i++) await tick();
  expect(el.querySelector('.hdr .avatar')?.textContent).toBe('ТВ');
  expect(el.querySelector('.top')?.textContent).not.toContain('Сеть есть');
  await act(async () => { location.hash = '#/case/unified-design-2/maintenance'; dispatchEvent(new HashChangeEvent('hashchange')); });
  for (let i = 0; i < 100 && !el.querySelector('button[aria-label="Таймер"]'); i++) await tick();
  expect(el.querySelector('button[aria-label="Таймер"]')?.textContent).toContain('Таймер');
});
