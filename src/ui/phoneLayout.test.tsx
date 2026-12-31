// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { App } from './App';
import { resetUnsavedForTests, setDraftUnsaved } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.unstubAllGlobals();
  location.hash = '';
});

it.each([390, 768])('ширина %i: разделы и раскрываемая плашка статуса', async width => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'fake-phone', patientName: 'Тестовый пациент', stage: 'header' });
  location.hash = '#/case/fake-phone/header';
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 60 && !el.querySelector('.pstrip'); i++) await tick();
  await act(async () => { setDraftUnsaved('fake-draft', true, 'Есть несохранённый черновик формы.'); });
  const chip = el.querySelector<HTMLButtonElement>('.phone-status-chip');
  if (width === 768) {
    expect(el.querySelector('.hdr .mods')).not.toBeNull();
    expect(chip).toBeNull();
    expect(el.textContent).toContain('Есть несохранённый черновик формы.');
    return;
  }
  expect(el.querySelector('.hdr .mods')).toBeNull();
  for (const name of ['Карты', 'Таймер', 'Надиктовать']) expect(el.querySelector('.hdr button[aria-label="' + name + '"]')).not.toBeNull();
  expect(chip).not.toBeNull();
  expect(chip!.closest('.phone-status')!.querySelector('.clock')).not.toBeNull();
  for (let i = 0; i < 60 && !chip!.textContent?.includes('Не отправлено'); i++) await tick();
  expect(chip!.textContent).toBe('Не отправлено 1');
  expect(chip!.querySelector('.phone-status-dot')).not.toBeNull();
  expect(el.querySelector('#phone-status-details')).toBeNull();
  await act(async () => { chip!.click(); });
  expect(chip!.getAttribute('aria-expanded')).toBe('true');
  const details = el.querySelector('#phone-status-details')!.textContent;
  expect(details).toContain('Есть несохранённый черновик формы.');
  expect(details).toContain('Синхронизация выключена');
  expect(el.querySelectorAll('.asa-reminder-slot')).toHaveLength(1);
});
