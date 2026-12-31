// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, newNamedDrugAdmin, recalcAdmin, saveWithAudit } from '../db/db';
import { rememberCaseFields, resetUnsavedForTests, unsavedMarks } from './unsaved';
import { syncOnce } from '../sync/engine';
import { toRemote } from '../sync/core';
import { App } from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.unstubAllGlobals();
  location.hash = '';
});

it.each([390, 1024])('ширина %i: конфликт веса явно объясняет, почему карта не отправлена', async width => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: '28', stage: 'header' as const };
  await db.cases.put(c);
  const drug = recalcAdmin({ ...newNamedDrugAdmin(c, 'Вымышленный препарат'), doseValue: '3', concentration: 2, concentrationUnit: 'mg/ml' }, '28');
  await saveWithAudit(db.drugAdmins, 'DrugAdmin', drug, { caseId: c.id });
  location.hash = '#/case/fake-case/header';
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 60 && !el.querySelector('.pstrip'); i++) await tick();
  expect(el.querySelector('.weight-conflict-sync')).toBeNull();

  await act(async () => {
    rememberCaseFields(c.id, { weightKg: '20' }, c as unknown as Record<string, unknown>, c.patientName);
    const remote = { ...c, weightKg: '10', updatedAt: new Date(Date.now() + 1000).toISOString(), version: c.version + 1, deviceId: 'fake-other-device' };
    await syncOnce({ push: async () => [], pull: async table => table === 'cases' ? [{ ...toRemote('cases', remote as never), server_updated_at: new Date().toISOString() }] : [] }, null);
    await syncOnce({ push: async () => [], pull: async () => [] }, null);
  });
  expect(unsavedMarks().some(m => m.serverConflict)).toBe(true);
  for (let i = 0; i < 60 && !el.querySelector('.weight-conflict-sync'); i++) await tick();
  const error = el.querySelector('.weight-conflict-sync');
  expect(error?.getAttribute('role')).toBe('alert');
  expect(error?.textContent).toContain('не отправлена');
  expect(error?.textContent).toContain('разный вес');
  expect(error?.textContent).toContain('выберите правильный вес');
  expect(error?.querySelector('a')?.getAttribute('href')).toBe('#/case/fake-case/header');
  if (width === 390) expect(el.querySelector('.phone-status-chip')?.textContent).toMatch(/Конфликт веса|Не отправлено \d+/);

  const take = [...el.querySelectorAll('button')].find(b => b.textContent === 'Взять с сервера');
  expect(take).toBeTruthy();
  await act(async () => { take!.click(); });
  for (let i = 0; i < 60 && el.querySelector('.weight-conflict-sync'); i++) await tick();
  expect(el.querySelector('.weight-conflict-sync')).toBeNull();
});
