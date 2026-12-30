// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, recalcAdmin, saveWithAudit, type Drug, type DrugAdmin, adminForOutput } from '../db/db';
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

const MARK = 'Доза записана до выбора веса — подтвердите введённый объём';

async function addDuring(extra: Partial<DrugAdmin>) {
  const c = (await db.cases.get('fake-case'))!;
  const row = { ...newNamedDrugAdmin(c, 'Вымышленный препарат'), id: 'during', drugId: 'fake-drug', doseValue: '3', concentration: 2, concentrationUnit: 'mg/ml' as const, ...extra };
  await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin(row, ''), { caseId: c.id });
}
async function choose10() {
  await mount(createElement(HeaderScreen, { id: 'fake-case', onSaved: () => {} }));
  await click('Взять с сервера');
  for (let i = 0; i < 5; i++) await tick();
}
async function selectDuring() {
  await premed();
  const rows = [...el.querySelectorAll<HTMLButtonElement>('button.prow')];
  const row = rows.find(b => b.textContent?.includes('Вымышленный препарат') && !b.textContent.includes('84'));
  expect(row).toBeTruthy();
  await act(async () => { row!.click(); });
  await tick();
}
function values() {
  return [...el.querySelectorAll('button.prow')].map(b => ({
    dose: b.querySelector('[data-u="мг/кг"]')?.textContent,
    ml: b.querySelector('.pvl')?.textContent,
    mg: b.querySelector('[data-u="всего, мг"]')?.textContent,
    text: b.textContent,
  }));
}

it('врач ввёл 2 мл при конфликте 20/10 и выбрал 10: в карте 2 мл и мг по концентрации', async () => {
  await openConflict();
  await addDuring({ manualOverride: true, volumeMl: 2 });
  const initial = await db.drugAdmins.get('initial');
  await choose10();
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: 2, totalMg: 4, weightKgUsed: '10' });
  expect(await db.drugAdmins.get('initial')).toEqual(initial);
  await selectDuring();
  expect(values()).toEqual(expect.arrayContaining([expect.objectContaining({ ml: '2', mg: '4', dose: '0,4' })]));
  expect(el.querySelector('.formula')?.textContent).toContain('4 мг');
  // Сохранение другой правки не должно менять фактически введённое.
  const route = [...el.querySelectorAll<HTMLButtonElement>('.seg button')].find(b => b.textContent === 'IM · в/м');
  await act(async () => { route!.click(); });
  await tick(); await tick();
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: 2, totalMg: 4 });
});

it('доза без объёма при конфликте: после выбора веса пометка, мл пустые до подтверждения', async () => {
  await openConflict();
  await addDuring({});
  await choose10();
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: null, totalMg: null });
  await selectDuring();
  const mark = [...el.querySelectorAll<HTMLElement>('div, span')].find(x => x.textContent === MARK);
  expect(mark).toBeTruthy();
  expect(mark!.closest('.err, .e')).toBeNull();
  const amber = mark!.closest<HTMLElement>('.warn') ?? mark!;
  expect(amber.style.color + amber.className).toMatch(/amber|warn|lh w/);
  expect(values().some(v => v.ml === '—' && v.mg !== '84')).toBe(true);

  // Посторонняя правка не подтверждает объём.
  const route = [...el.querySelectorAll<HTMLButtonElement>('.seg button')].find(b => b.textContent === 'IM · в/м');
  await act(async () => { route!.click(); });
  await tick(); await tick();
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: null, totalMg: null });

  await click('Подтвердить объём');
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: 15, totalMg: 30 });
  expect(el.textContent).not.toContain(MARK);
});

it('неподтверждённый объём можно исправить', async () => {
  await openConflict();
  await addDuring({});
  await choose10();
  await selectDuring();
  const input = el.querySelector<HTMLInputElement>('input[aria-label="Введённый объём, мл"]');
  expect(input).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2,5');
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Подтвердить объём');
  expect(await db.drugAdmins.get('during')).toMatchObject({ volumeMl: 2.5, totalMg: 5 });
});

it('введение до конфликта: на экране, в печати и экспорте видны его мг и мл', async () => {
  await openConflict();
  await addDuring({});
  await mount(createElement(PrintView, { id: 'fake-case' }));
  const drugRows = [...el.querySelectorAll('tr')].filter(tr => tr.textContent?.includes('Вымышленный препарат') && tr.querySelectorAll('td').length > 4);
  expect(drugRows.length).toBe(2);
  const historical = drugRows.find(tr => tr.querySelectorAll('td')[5].textContent === '84');
  expect(historical).toBeTruthy();
  expect(historical!.querySelectorAll('td')[4].textContent).toBe('42');
  expect(historical!.textContent).not.toContain('вес не выбран');
  expect(drugRows.filter(tr => tr.textContent?.includes('вес не выбран')).length).toBe(1);

  await premed();
  expect(values()).toEqual(expect.arrayContaining([expect.objectContaining({ ml: '42', mg: '84' })]));
  expect(adminForOutput((await db.drugAdmins.get('initial'))!)).toEqual(await db.drugAdmins.get('initial'));

  await db.drugAdmins.delete('during');
  await mount(createElement(PrintView, { id: 'fake-case' }));
  const total = [...el.querySelectorAll('tr')].find(tr => tr.textContent?.includes('Вымышленный препарат') && tr.querySelectorAll('td').length === 4);
  expect([...total!.querySelectorAll('td')].slice(2).map(td => td.textContent)).toEqual(['84', '42']);
});
