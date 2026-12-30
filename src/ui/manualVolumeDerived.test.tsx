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
async function putManual(legacy = false): Promise<DrugAdmin> {
  const initial = (await db.drugAdmins.get('initial'))!;
  const calculated = recalcAdmin({ ...initial, doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml' }, '28');
  const row = legacy
    ? { ...calculated, manualOverride: true, volumeMl: 11.26 }
    : recalcAdmin({ ...calculated, manualOverride: true, volumeMl: 11.26 }, '28');
  if (legacy) await db.drugAdmins.put(row);
  else await saveWithAudit(db.drugAdmins, 'DrugAdmin', row, { caseId: 'fake-case' });
  return (await db.drugAdmins.get('initial'))!;
}

for (const legacy of [true, false]) {
  it((legacy ? 'старое' : 'новое') + ' введение с ручным объёмом: мг выводятся из объёма, сохранённые данные не меняются', async () => {
    const before = await putManual(legacy);
    expect(before.totalMg).toBe(56);
    const audit = await db.audit.toArray();

    await premed();
    const row = el.querySelector<HTMLButtonElement>('button.prow')!;
    expect(row.querySelector('[data-u="всего, мг"]')?.textContent).toBe('112,6');
    expect(row.querySelector('[data-u="мг/кг"]')?.textContent).toBe('4,021');
    expect(row.textContent).toContain('назначено 2 → введено 4,021 мг/кг');
    await act(async () => { row.click(); });
    await tick();
    expect(el.querySelector('.formula')?.textContent).toContain('112,6 мг');

    await mount(createElement(PrintView, { id: 'fake-case' }));
    const printed = [...el.querySelectorAll('tr')].filter(tr => tr.textContent?.includes('Вымышленный препарат'));
    expect(printed).toHaveLength(2);
    expect(printed[0].querySelectorAll('td')[3].textContent).toContain('4,021 мг/кг');
    expect(printed[0].querySelectorAll('td')[3].textContent).toContain('назначено 2 → введено 4,021 мг/кг');
    expect(printed[0].querySelectorAll('td')[5].textContent).toBe('112,6');
    expect(printed[1].querySelectorAll('td')[2].textContent).toBe('112,6');
    expect(adminForOutput(before).totalMg).toBeCloseTo(112.6, 6);

    expect(await db.drugAdmins.get('initial')).toEqual(before);
    expect(await db.audit.toArray()).toEqual(audit);

    const pushed: RemoteRow[] = [];
    await db.drugAdmins.update('initial', { syncState: 'pending' });
    await syncOnce({ push: async batch => { pushed.push(...batch); return []; }, pull: async () => [] }, null);
    const sent = pushed.find(r => r.tbl === 'drugAdmins' && r.id === 'initial');
    expect(sent).toBeTruthy();
    expect(sent!.data.totalMg).toBe(56);
  });
}

it('«Повторить эту дозу» повторяет фактически введённый ручной объём, как таймер', async () => {
  const before = await putManual(true);
  await premed();
  const repeat = [...el.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Повторить эту дозу'))!;
  expect(repeat.textContent).toContain('Повторится введённый объём: 11,26 мл');
  await act(async () => { repeat.click(); });
  await tick(); await tick();
  const copy = (await db.drugAdmins.toArray()).find(a => a.repeatOfId);
  expect(copy).toBeTruthy();
  expect(copy).toMatchObject({ manualOverride: true, volumeMl: 11.26 });
  const timer = repeatDrugAdmin((await db.cases.get('fake-case'))!, before);
  expect(timer).toMatchObject({ manualOverride: true, volumeMl: 11.26 });
  const copies = [...el.querySelectorAll('button.prow')].filter(b => b.textContent?.includes('повтор'));
  expect(copies.some(b => b.textContent?.includes('Повторён введённый объём: 11,26 мл'))).toBe(true);
  expect(await db.drugAdmins.get('initial')).toEqual(before);
});

for (const [pct, ml] of [['0', '4'], ['0.5', '0'], ['0', '0']]) {
  it('регионарная анестезия ' + pct + '% и ' + ml + ' мл: подтверждение сохраняется, печатается и синхронизируется', async () => {
    const c = (await db.cases.get('fake-case'))!;
    await mount(createElement(RegionalSection, { c, onSaved: () => {}, phase: 'induction' }));
    await press('+ Блокада');
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const name = [...dialog.querySelectorAll<HTMLLabelElement>('label')].find(l => l.textContent?.includes('Название блокады'))?.querySelector('input');
    await fill(name!, 'Тестовая блокада');
    await fill(field('Концентрация, %'), pct);
    await fill(field('Объём, мл'), ml);
    await press('Сохранить', dialog);
    expect(await db.regionalBlocks.count()).toBe(0);
    expect(dialog.textContent).toContain('Нулевая концентрация или нулевой объём');
    expect(field('Концентрация, %').value).toBe(pct);
    expect(field('Объём, мл').value).toBe(ml);

    const confirm = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Подтвердить нулевые значения');
    expect(confirm).toBeTruthy();
    expect(confirm!.disabled).toBe(true);
    await fill(field('Врач, подтвердивший нулевые значения'), 'Тестовый врач');
    await fill(field('Причина нулевых значений'), 'Вымышленная причина нулевого значения');
    expect(confirm!.disabled).toBe(false);
    await press('Подтвердить нулевые значения', dialog);

    const saved = (await db.regionalBlocks.toArray())[0];
    expect(saved).toBeTruthy();
    expect(saved.anesthetics[0]).toMatchObject({ concentrationPct: pct, volumeMl: ml });
    const confirmation = (saved as RegionalBlock & { zeroConfirmation?: { by: string; at: string; reason: string } }).zeroConfirmation;
    expect(confirmation).toMatchObject({ by: 'Тестовый врач', reason: 'Вымышленная причина нулевого значения' });
    expect(confirmation!.at).toBeTruthy();

    await mount(createElement(PrintView, { id: 'fake-case' }));
    expect(el.textContent).toContain('Подтвердил врач: Тестовый врач');
    expect(el.textContent).toContain('Вымышленная причина нулевого значения');

    const server: RemoteRow[] = [];
    await syncOnce({ push: async batch => { server.push(...batch); return []; }, pull: async () => [] }, null);
    const remote = server.find(r => r.tbl === 'regionalBlocks' && r.id === saved.id);
    expect(remote).toBeTruthy();
    const second = new ChartDB('fake-second-device');
    try {
      await second.open();
      await syncOnce({ push: async () => [], pull: async table => table === 'records' ? [{ ...remote!, server_updated_at: new Date().toISOString() } as RemoteRow] : [] }, null, second);
      const received = await second.regionalBlocks.get(saved.id);
      expect(received).toBeTruthy();
      expect((received as RegionalBlock & { zeroConfirmation?: unknown }).zeroConfirmation).toEqual(confirmation);
    } finally {
      await second.delete();
    }
  });
}
