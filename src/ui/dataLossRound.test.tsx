// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, newNamedDrugAdmin, recalcAdmin, saveWithAudit } from '../db/db';
import { App } from './App';
import { RecoveryScreen } from './RecoveryScreen';
import { resetUnsavedForTests, scanJournal, unsavedMarks } from './unsaved';
import { retryUnsavedMark } from './unsavedRetry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let failing = false;
const fail = () => { if (failing) throw new DOMException('quota', 'QuotaExceededError'); };
const roots: { root: Root; el: HTMLDivElement }[] = [];

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  failing = false;
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-d', patientName: 'Тест', stage: 'recovery', weightKg: '28', recovery: { tempAtExtubation: '37' } });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  db.cases.hook('updating', fail);
  db.drugAdmins.hook('updating', fail);
});
afterEach(async () => {
  failing = false;
  db.cases.hook('updating').unsubscribe(fail);
  db.drugAdmins.hook('updating').unsubscribe(fail);
  for (const r of roots.splice(0)) { await act(async () => r.root.unmount()); r.el.remove(); }
});
const tick = (ms = 40) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 80; i++) { if (check()) return; await tick(); }
  throw new Error('Не дождались');
}
async function mount(node: React.ReactElement) {
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el); roots.push({ root, el });
  await act(async () => root.render(node));
  return el;
}
async function input(i: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, value);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const tempIn = (el: HTMLElement) => [...el.querySelectorAll('label, .field')].find(x => (x.textContent ?? '').includes('T при экстубации'))?.querySelector('input') as HTMLInputElement;
const station = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Стационар')!;
const temp = async () => (await db.cases.get('c-d'))!.recovery?.tempAtExtubation;

async function propofol() {
  const c = (await db.cases.get('c-d'))!;
  const row = recalcAdmin({ ...newNamedDrugAdmin(c, 'Пропофол', { phase: 'recovery' }), doseValue: '2', doseUnit: 'mg/kg', concentration: 10, concentrationUnit: 'mg/ml' }, '28');
  await db.drugAdmins.put(row);
  return row;
}

it('1: «Повторить» для дозы пересчитывает мг и мл', async () => {
  const row = await propofol();
  expect(row.totalMg).toBe(56); expect(row.volumeMl).toBeCloseTo(5.6);
  failing = true;
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...row, doseValue: '4' }, '28'), { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  const mark = unsavedMarks().find(m => m.path === 'doseValue')!;
  expect(mark).toBeTruthy();
  await retryUnsavedMark(mark);
  const saved = (await db.drugAdmins.get(row.id))!;
  expect(saved.doseValue).toBe('4');
  expect(saved.totalMg).toBe(112);
  expect(saved.volumeMl).toBeCloseTo(11.2);
});

it('2: устаревшая вкладка, нажав «Стационар», не возвращает старую температуру и не снимает отметку', async () => {
  const tab2 = await mount(createElement(RecoveryScreen, { id: 'c-d', onSaved: vi.fn() }));
  await waitFor(() => !!tempIn(tab2));
  // вкладка 1: 37,1 сохранено, 36,8 не сохранилось
  const c = (await db.cases.get('c-d'))!;
  await saveWithAudit(db.cases, 'Case', { ...c, recovery: { ...c.recovery, tempAtExtubation: '37,1' } }, { caseId: 'c-d' });
  failing = true;
  const c1 = (await db.cases.get('c-d'))!;
  await expect(saveWithAudit(db.cases, 'Case', { ...c1, recovery: { ...c1.recovery, tempAtExtubation: '36,8' } }, { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  expect(unsavedMarks().some(m => m.path === 'recovery.tempAtExtubation')).toBe(true);
  await act(async () => station(tab2).click());
  await tick(600);
  expect((await db.cases.get('c-d'))!.recovery?.transferTo).toBe('ward');
  expect(await temp()).toBe('37,1');
  expect(unsavedMarks().some(m => m.path === 'recovery.tempAtExtubation' && m.value === '36,8')).toBe(true);
});

it('3: после «Повторить» во второй вкладке «Стационар» в первой не стирает температуру', async () => {
  await db.cases.update('c-d', { recovery: {} });
  failing = true;
  const c = (await db.cases.get('c-d'))!;
  await expect(saveWithAudit(db.cases, 'Case', { ...c, recovery: { ...c.recovery, tempAtExtubation: '36,8' } }, { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  const tab1 = await mount(createElement(RecoveryScreen, { id: 'c-d', onSaved: vi.fn() }));
  await waitFor(() => !!tempIn(tab1));
  const mark = unsavedMarks().find(m => m.path === 'recovery.tempAtExtubation')!;
  await retryUnsavedMark(mark);
  expect(await temp()).toBe('36,8');
  await act(async () => station(tab1).click());
  await tick(600);
  expect((await db.cases.get('c-d'))!.recovery?.transferTo).toBe('ward');
  expect(await temp()).toBe('36,8');
});

it('4: несохранённые концентрация и единица дозы получают отметку и переживают перезагрузку', async () => {
  const row = await propofol();
  failing = true;
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...row, concentration: 20 }, '28'), { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  expect(unsavedMarks().some(m => m.path === 'concentration' && m.value === 20)).toBe(true);
  failing = true;
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...row, doseUnit: 'mcg/kg' }, '28'), { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  expect(unsavedMarks().some(m => m.path === 'doseUnit' && m.value === 'mcg/kg')).toBe(true);
  failing = true;
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...row, concentrationUnit: 'mcg/ml' }, '28'), { caseId: 'c-d' })).rejects.toBeTruthy();
  failing = false;
  expect(unsavedMarks().some(m => m.path === 'concentrationUnit')).toBe(true);
  resetUnsavedForTests(); scanJournal();
  expect(unsavedMarks().some(m => m.path === 'concentration')).toBe(true);
  expect(unsavedMarks().some(m => m.path === 'doseUnit')).toBe(true);
});

it('5: в настройках видна общая отметка справочника с кнопкой «Отбросить»', async () => {
  const { putMark } = await import('./unsaved');
  putMark({ key: 'write:Breed:b1', caseId: null, entityType: 'Breed', entityId: 'b1', text: 'Не сохранено: запись «Йоркширский терьер»', at: Date.now(), create: false });
  location.hash = '#/settings';
  const el = await mount(createElement(App));
  await waitFor(() => (el.textContent ?? '').includes('Настройки'));
  await tick(200);
  expect(el.textContent).toContain('Йоркширский терьер');
  const btn = [...el.querySelectorAll<HTMLButtonElement>('.unsaved-marks button')].find(b => b.textContent === 'Отбросить');
  expect(btn).toBeTruthy();
  await act(async () => btn!.click());
  await tick(100);
  expect(unsavedMarks().some(m => m.key === 'write:Breed:b1')).toBe(false);
});
