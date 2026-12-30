// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { HeaderScreen } from './HeaderScreen';
import { flushOpenCase } from './useCase';
import { resetUnsavedForTests, scanJournal, unsavedMarks } from './unsaved';
import { syncOnce } from '../sync/engine';
import { toRemote } from '../sync/core';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let el: HTMLDivElement;
let failing = false;
const fail = () => { if (failing) throw new DOMException('quota', 'QuotaExceededError'); };
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const weightInput = () => [...el.querySelectorAll('label.field')].find(l => l.querySelector('.fl')?.textContent === 'Вес, кг')!.querySelector('input')!;
const setInput = (input: HTMLInputElement, v: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

async function mount() {
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(createElement(HeaderScreen, { id: 'fake-case', onSaved: () => {} })));
  for (let i = 0; i < 100 && !el.querySelector('input'); i++) await tick();
}
async function unmount() {
  if (root) await act(async () => root!.unmount());
  root = null; el?.remove();
}

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  failing = false;
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: '28' });
  db.cases.hook('updating', fail);
});
afterEach(async () => {
  failing = false;
  db.cases.hook('updating').unsubscribe(fail);
  await unmount();
});

/** Врач ввёл вес 20, сохранение сорвалось: в базе 28, на экране 20, отметка есть. */
async function unsavedWeight20() {
  failing = true;
  await act(async () => { setInput(weightInput(), '20'); });
  await act(async () => { await flushOpenCase().catch(() => {}); });
  failing = false;
  expect((await db.cases.get('fake-case'))!.weightKg).toBe('28');
  expect(unsavedMarks().some(m => m.path === 'weightKg' && m.value === '20')).toBe(true);
}

/** Pull приносит вес того же поля с другого устройства. */
async function pullWeight(value: string, aheadMs: number) {
  const stored = (await db.cases.get('fake-case'))!;
  const remote = { ...stored, weightKg: value, updatedAt: new Date(Date.now() + aheadMs).toISOString(), version: stored.version + 1, deviceId: 'fake-other-device' };
  const row = { ...toRemote('cases', remote as never), server_updated_at: new Date().toISOString() };
  await act(async () => { await syncOnce({ push: async () => [], pull: async table => table === 'cases' ? [row] : [] }, null); });
  await tick(); await tick();
}

async function breedChangeAndReload() {
  const breed = [...el.querySelectorAll('input')].find(i => i.closest('label, div')?.textContent?.startsWith('Порода'));
  expect(breed).toBeTruthy();
  await act(async () => { setInput(breed!, 'Тестовая порода'); breed!.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { await flushOpenCase(); });
  await unmount();
  resetUnsavedForTests(); scanJournal();
  await mount();
}

for (const from of ['открытая карта', 'настройки'] as const) {
  it('pull (' + from + '): несохранённый вес 20 не стирается серверным 10, видны оба значения', async () => {
    await mount();
    await unsavedWeight20();
    if (from === 'настройки') { await unmount(); resetUnsavedForTests(); scanJournal(); }
    await pullWeight('10', 1000);
    if (from === 'настройки') await mount();
    expect((await db.cases.get('fake-case'))!.weightKg).toBe('10');
    expect(unsavedMarks().some(m => m.path === 'weightKg' && m.value === '20')).toBe(true);
    expect(weightInput().value).toBe('20');
    expect(el.textContent).toContain('на этом iPad: 20');
    expect(el.textContent).toContain('с сервера: 10');

    await breedChangeAndReload();
    expect((await db.cases.get('fake-case'))!.weightKg).toBe('10');
    expect(unsavedMarks().some(m => m.path === 'weightKg' && m.value === '20')).toBe(true);
    expect(el.textContent).toContain('с сервера: 10');
  });
}

it('часы второго устройства на 2 часа вперёд: несохранённые 20 не пропадают, видны оба значения', async () => {
  await mount();
  await unsavedWeight20();
  await pullWeight('10', 2 * 3_600_000);
  expect(unsavedMarks().some(m => m.path === 'weightKg' && m.value === '20')).toBe(true);
  expect(weightInput().value).toBe('20');
  expect(el.textContent).toContain('на этом iPad: 20');
  expect(el.textContent).toContain('с сервера: 10');
});

it('сервер принёс то же значение, что не сохранено: отметка снимается', async () => {
  await mount();
  await unsavedWeight20();
  await pullWeight('20', 1000);
  expect((await db.cases.get('fake-case'))!.weightKg).toBe('20');
  expect(unsavedMarks().some(m => m.path === 'weightKg')).toBe(false);
});

async function conflictThen(button: string) {
  await mount();
  await unsavedWeight20();
  await pullWeight('10', 1000);
  const b = [...el.querySelectorAll('button')].find(x => x.textContent === button)!;
  expect(b).toBeTruthy();
  await act(async () => { b.click(); });
  await tick(); await tick();
}

it('выбор «Оставить на этом iPad» записывает 20 обычной правкой и снимает отметку', async () => {
  await conflictThen('Оставить на этом iPad');
  expect((await db.cases.get('fake-case'))!.weightKg).toBe('20');
  expect(weightInput().value).toBe('20');
  expect(unsavedMarks().some(m => m.path === 'weightKg')).toBe(false);
});

it('выбор «Взять с сервера» оставляет 10 и снимает отметку', async () => {
  await conflictThen('Взять с сервера');
  expect((await db.cases.get('fake-case'))!.weightKg).toBe('10');
  expect(weightInput().value).toBe('10');
  expect(unsavedMarks().some(m => m.path === 'weightKg')).toBe(false);
});
