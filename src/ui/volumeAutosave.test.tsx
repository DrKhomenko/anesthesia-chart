// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, newNamedDrugAdmin, recalcAdmin } from '../db/db';
import { PremedScreen } from './PremedScreen';
import { resetUnsavedForTests, unsavedState, waitForWrites } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let el: HTMLDivElement;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });

async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = null; el?.remove();
}
async function mount(node: ReactElement) {
  await unmount();
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(node));
  await tick(); await tick();
}
const premed = () => mount(createElement(PremedScreen, { id: 'fake-case', onSaved: () => {} }));
beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: '28', stage: 'premed' as const };
  await db.cases.put(c);
  await db.drugAdmins.put({ ...recalcAdmin({ ...newNamedDrugAdmin(c, 'Вымышленный препарат'), drugId: 'fake-drug', doseValue: '3', concentration: 2, concentrationUnit: 'mg/ml' }, '28'), id: 'initial' });
});
afterEach(async () => { await unmount(); });

const volume = () => [...el.querySelectorAll('label')].find(l => l.querySelector('.fl')?.textContent === 'Объём, мл')!.querySelector('input')!;
async function open() {
  const a = (await db.drugAdmins.get('initial'))!;
  await db.drugAdmins.put({ ...a, manualOverride: true, volumeMl: 5 });
  await premed();
}
async function type(value: string) {
  const input = volume();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const stored = async () => (await db.drugAdmins.get('initial'))!.volumeMl;
afterEach(() => { vi.restoreAllMocks(); });

it('объём сохраняется после ввода без ухода из поля, и сразу отмечается как несохранённый', async () => {
  await open();
  await type('8');
  expect(unsavedState()).not.toBe('saved');
  await act(async () => { await new Promise(r => setTimeout(r, 500)); await waitForWrites(); });
  expect(await stored()).toBe(8);
  expect(unsavedState()).toBe('saved');
});

for (const event of ['pagehide', 'visibilitychange', 'blur']) {
  it(event + ': объём записывается сразу', async () => {
    await open();
    await type('9');
    await act(async () => {
      if (event === 'pagehide') window.dispatchEvent(new Event('pagehide'));
      else if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        delete (document as unknown as { visibilityState?: string }).visibilityState;
      } else volume().focus(), volume().blur();
    });
    for (let i = 0; i < 10 && await stored() !== 9; i++) await tick();
    expect(await stored()).toBe(9);
    expect(unsavedState()).toBe('saved');
  });
}

it('ошибка записи объёма не показывает «Сохранено»', async () => {
  await open();
  vi.spyOn(db.drugAdmins, 'put').mockRejectedValue(new Error('fake disk failure'));
  await type('7');
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  await tick(); await tick();
  expect(await stored()).toBe(5);
  expect(unsavedState()).toBe('failed');
});
