// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { RegionalSection } from './RegionalSection';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, recalcAdmin, saveWithAudit, type Drug, type DrugAdmin, type RegionalBlock, repeatDrugAdmin, adminForOutput, ChartDB } from '../db/db';
import { PremedScreen } from './PremedScreen';
import { PrintView } from './PrintView';
import { HeaderScreen } from './HeaderScreen';
import { rememberCaseFields, resetUnsavedForTests, unsavedMarks } from './unsaved';
import { syncOnce } from '../sync/engine';
import { toRemote, type RemoteRow } from '../sync/core';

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

for (const concentration of [0, null, '' as unknown as null]) {
  it('концентрация ' + JSON.stringify(concentration) + ': мг и мг/кг не рассчитаны', async () => {
    const initial = (await db.drugAdmins.get('initial'))!;
    const row: DrugAdmin = { ...initial, doseValue: '2', concentration, manualOverride: true, volumeMl: 5, totalMg: 56 };
    await db.drugAdmins.put(row);

    await premed();
    const button = el.querySelector<HTMLButtonElement>('button.prow')!;
    expect(button.querySelector('[data-u="всего, мг"]')?.textContent).toBe('—');
    expect(button.querySelector('[data-u="мг/кг"]')?.textContent).toBe('—');
    await act(async () => { button.click(); });
    await tick();
    expect(el.querySelector('.formula')?.textContent).toContain('28 кг = — мг/кг');
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);

    await mount(createElement(PrintView, { id: 'fake-case' }));
    const printed = [...el.querySelectorAll('tr')].find(tr => tr.textContent?.includes('Вымышленный препарат') && tr.querySelectorAll('td').length > 4)!;
    expect(printed.querySelectorAll('td')[3].textContent).toBe('—');
    expect(printed.querySelectorAll('td')[5].textContent).toBe('—');
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);

    expect(adminForOutput(row).totalMg).toBeNull();
    expect(adminForOutput(row).doseValue).toBe('2');
    expect(await db.drugAdmins.get('initial')).toEqual(row);
  });
}
