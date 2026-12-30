// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { RegionalSection } from './RegionalSection';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, recalcAdmin, saveWithAudit, type Drug, type DrugAdmin, repeatDrugAdmin } from '../db/db';
import { PremedScreen } from './PremedScreen';
import { PrintView } from './PrintView';
import { HeaderScreen } from './HeaderScreen';
import { rememberCaseFields, resetUnsavedForTests, unsavedMarks } from './unsaved';
import { syncOnce } from '../sync/engine';
import { toRemote } from '../sync/core';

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
async function click(text: string) {
  const b = [...el.querySelectorAll('button')].find(x => x.textContent?.includes(text));
  expect(b).toBeTruthy();
  await act(async () => { b!.click(); });
  await tick(); await tick();
}

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: '28', stage: 'premed' as const };
  await db.cases.put(c);
  const drug: Drug = { ...meta(), id: 'fake-drug', name: 'Вымышленный препарат', genericName: '', defaultConcentration: 2, concentrationUnit: 'mg/ml', doseUnit: 'mg/kg', minDose: null, maxDose: null, defaultRoutes: ['в/в'], isControlled: false, isUserAdded: false, isActive: true };
  await db.drugs.put(drug);
  await db.drugAdmins.put({ ...recalcAdmin({ ...newNamedDrugAdmin(c, 'Вымышленный препарат'), drugId: 'fake-drug', doseValue: '3', concentration: 2, concentrationUnit: 'mg/ml' }, '28'), id: 'initial' });
});
afterEach(async () => { await unmount(); });

/** Несохранённый вес 20 и пришедший с сервера вес 10. */
async function openConflict() {
  const stored = (await db.cases.get('fake-case'))!;
  rememberCaseFields(stored.id, { weightKg: '20' }, stored as unknown as Record<string, unknown>, stored.patientName);
  const remote = { ...stored, weightKg: '10', updatedAt: new Date(Date.now() + 1000).toISOString(), version: stored.version + 1, deviceId: 'fake-other-device' };
  const row = { ...toRemote('cases', remote as never), server_updated_at: new Date().toISOString() };
  await syncOnce({ push: async () => [], pull: async table => table === 'cases' ? [row] : [] }, null);
  expect(unsavedMarks().find(m => m.path === 'weightKg')).toMatchObject({ value: '20', serverConflict: true, serverValue: '10' });
}

const all = () => document.body;
function field(label: string): HTMLInputElement {
  const x = all().querySelector<HTMLInputElement>('input[aria-label="' + label + '"]');
  expect(x).toBeTruthy();
  return x!;
}
async function fill(input: HTMLInputElement, value: string) {
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await tick();
}
async function press(text: string, scope: ParentNode = document.body) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  expect(b).toBeTruthy();
  await act(async () => { b!.click(); });
  await tick(); await tick();
}
async function addDuring(extra: Partial<DrugAdmin>) {
  const c = (await db.cases.get('fake-case'))!;
  const row = { ...newNamedDrugAdmin(c, 'Вымышленный препарат'), id: 'during', drugId: 'fake-drug', doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml' as const, ...extra };
  await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin(row, ''), { caseId: c.id });
}
async function choose10() {
  await mount(createElement(HeaderScreen, { id: 'fake-case', onSaved: () => {} }));
  await click('Взять с сервера');
  for (let i = 0; i < 5; i++) await tick();
}
async function selectDuring() {
  await premed();
  const row = [...el.querySelectorAll<HTMLButtonElement>('button.prow')].find(b => !b.textContent?.includes('84'));
  expect(row).toBeTruthy();
  await act(async () => { row!.click(); });
  await tick();
}

it('расхождение назначенной и введённой дозы видно на экране и печати; ровно в 2 раза подтверждение не нужно', async () => {
  await openConflict();
  await addDuring({ manualOverride: true, volumeMl: 4 });
  await choose10();
  const before = await db.drugAdmins.get('during');
  await selectDuring();
  const mark = [...el.querySelectorAll<HTMLElement>('button.prow *')].find(x => x.textContent === 'назначено 2 → введено 4 мг/кг');
  expect(mark).toBeTruthy();
  expect(mark!.style.color).toBe('var(--amber)');
  expect(el.textContent).not.toContain('Нужно подтверждение врача');
  await mount(createElement(PrintView, { id: 'fake-case' }));
  const printed = [...el.querySelectorAll<HTMLElement>('*')].find(x => x.textContent === 'назначено 2 → введено 4 мг/кг');
  expect(printed).toBeTruthy();
  expect(await db.drugAdmins.get('during')).toEqual(before);
});

for (const volume of [5, 0.9]) {
  it('расхождение больше чем в 2 раза требует подтверждения врача: ' + volume + ' мл', async () => {
    await openConflict();
    await addDuring({ manualOverride: true, volumeMl: volume });
    await choose10();
    const before = (await db.drugAdmins.get('during'))!;
    await selectDuring();
    expect(el.textContent).toContain('Нужно подтверждение врача');
    const confirm = [...el.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Подтвердить расхождение');
    expect(confirm).toBeTruthy();
    expect(confirm!.disabled).toBe(true);
    await fill(field('Врач, подтвердивший расхождение'), 'Тестовый врач');
    await fill(field('Причина расхождения доз'), 'Вымышленная причина изменения дозы');
    await press('Подтвердить расхождение');
    const after = (await db.drugAdmins.get('during'))!;
    expect(after.doseDeviationConfirmation).toMatchObject({ by: 'Тестовый врач', reason: 'Вымышленная причина изменения дозы' });
    expect(after.doseDeviationConfirmation!.at).toBeTruthy();
    expect(after).toMatchObject({ doseValue: before.doseValue, totalMg: before.totalMg, volumeMl: before.volumeMl, weightKgUsed: before.weightKgUsed });
    expect(el.textContent).not.toContain('Нужно подтверждение врача');

    await mount(createElement(PrintView, { id: 'fake-case' }));
    expect(el.textContent).toContain('Подтвердил врач: Тестовый врач');

    // Новое значение снова требует подтверждения.
    await act(async () => {
      await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...after, volumeMl: 6 }, '10'), { caseId: 'fake-case' });
    });
    await selectDuring();
    expect(el.textContent).toContain('Нужно подтверждение врача');
    await mount(createElement(PrintView, { id: 'fake-case' }));
    expect(el.textContent).toContain('Нужно подтверждение врача');
  });
}

it('ручной объём без конфликта веса тоже показывает расхождение; одинаковые дозы — без пометки', async () => {
  const initial = (await db.drugAdmins.get('initial'))!;
  await db.drugAdmins.put({ ...initial, manualOverride: true, volumeMl: 42 });
  await premed();
  expect(el.textContent).not.toContain('назначено');
  await db.drugAdmins.put({ ...initial, manualOverride: true, volumeMl: 28 });
  await premed();
  expect(el.querySelector('button.prow')?.textContent).toContain('назначено 3 → введено 2 мг/кг');
});

it('регионарная анестезия при конфликте: процент и объём вводятся и сохраняются, мг/кг не считается', async () => {
  await openConflict();
  const c = (await db.cases.get('fake-case'))!;
  await mount(createElement(RegionalSection, { c, onSaved: () => {}, phase: 'induction' }));
  await press('+ Блокада');
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const labels = [...dialog.querySelectorAll<HTMLLabelElement>('label')];
  const name = labels.find(l => l.textContent?.includes('Название блокады'))?.querySelector('input');
  await fill(name!, 'Тестовая блокада');
  await fill(field('Концентрация, %'), '0.5');
  await fill(field('Объём, мл'), '4');
  expect(dialog.textContent).toContain('20 мг');
  expect(dialog.textContent).toContain('мг/кг: вес не выбран');
  expect(dialog.textContent).not.toMatch(/[0-9] мг\/кг/);
  await press('Сохранить', dialog);
  const saved = await db.regionalBlocks.toArray();
  expect(saved).toHaveLength(1);
  expect(saved[0].anesthetics[0]).toMatchObject({ concentrationPct: '0.5', volumeMl: '4' });
  expect(el.textContent).toContain('4 мл');

  await choose10();
  await mount(createElement(RegionalSection, { c: (await db.cases.get('fake-case'))!, onSaved: () => {}, phase: 'induction' }));
  expect(el.textContent).toContain('2 мг/кг');
});

it('повтор неподтверждённой дозы явно показывает новый объём и расчёт от выбранного веса', async () => {
  await openConflict();
  await addDuring({});
  await choose10();
  const original = (await db.drugAdmins.get('during'))!;
  await selectDuring();
  await click('Повторить эту дозу');
  await tick();
  const copies = (await db.drugAdmins.toArray()).filter(a => a.repeatOfId);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toMatchObject({ volumeMl: 2, totalMg: 20, weightKgUsed: '10' });
  const text = 'Новый объём повтора: 2 мл. 10 кг × 2 мг/кг = 20 мг ÷ 10 мг/мл = 2 мл';
  expect([...el.querySelectorAll('button.prow')].some(b => b.textContent?.includes(text))).toBe(true);
  expect(await db.drugAdmins.get('during')).toEqual(original);

  const timer = repeatDrugAdmin((await db.cases.get('fake-case'))!, original);
  await saveWithAudit(db.drugAdmins, 'DrugAdmin', timer, { caseId: 'fake-case' });
  await mount(createElement(PrintView, { id: 'fake-case' }));
  expect([...el.querySelectorAll('tr')].filter(tr => tr.textContent?.includes(text))).toHaveLength(2);
});
