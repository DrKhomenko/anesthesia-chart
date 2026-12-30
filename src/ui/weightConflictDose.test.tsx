// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, recalcAdmin, repeatDrugAdmin, saveWithAudit, type Drug } from '../db/db';
import { PremedScreen } from './PremedScreen';
import { PrintView } from './PrintView';
import { SyncSection } from './SyncSection';
import type { RegionalBlock } from '../db/db';
import { HeaderScreen } from './HeaderScreen';
import { saveDictation } from './dictationSave';
import { retryUnsavedMark } from './unsavedRetry';
import { putMark, rememberCaseFields, resetUnsavedForTests, unsavedMarks } from './unsaved';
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

async function addFromAllSources() {
  await premed();
  await click('Повторить эту дозу');
  await act(async () => {
    const c = (await db.cases.get('fake-case'))!;
    await saveDictation({ c: { ...c, weightKg: '20' }, items: [{ kind: 'drug', name: 'Вымышленный препарат', drugId: 'fake-drug', isNew: false, doseValue: '3', doseUnit: 'mg/kg', raw: 'вымышленный препарат 3 мг/кг' }], at: new Date().toISOString(), phase: 'premed' });

    const initial = (await db.drugAdmins.get('initial'))!;
    const pending = { ...initial, doseValue: '3', note: 'повтор записи' };
    putMark({ key: 'DrugAdmin:initial:note', caseId: c.id, entityType: 'DrugAdmin', entityId: 'initial', field: 'note', path: 'note', value: pending.note, text: 'Не сохранено', at: Date.now(), payload: pending });
    await retryUnsavedMark(unsavedMarks().find(m => m.key === 'DrugAdmin:initial:note')!);

    const current = (await db.cases.get('fake-case'))!;
    const timer = { ...repeatDrugAdmin(current, initial), id: 'timer-repeat' };
    await saveWithAudit(db.drugAdmins, 'DrugAdmin', timer, { caseId: c.id });
  });
  // Правка существующего введения на экране тоже вызывает пересчёт.
  const route = [...el.querySelectorAll<HTMLButtonElement>('.seg button')].find(b => b.textContent === 'IM · в/м');
  expect(route).toBeTruthy();
  await act(async () => { route!.click(); });
  await tick(); await tick();
}

for (const choice of [
  { button: 'Оставить на этом iPad', weight: '20', mg: 60, ml: '30' },
  { button: 'Взять с сервера', weight: '10', mg: 30, ml: '15' },
]) {
  it('конфликт веса 20 против 10: дозы не считаются до выбора — ' + choice.button, async () => {
    await openConflict();
    await addFromAllSources();

    const rows = await db.drugAdmins.toArray();
    expect(rows.length).toBe(4);
    for (const r of rows) {
      if (r.id === 'initial') { expect(r).toMatchObject({ totalMg: 84, volumeMl: 42, weightKgUsed: '28' }); continue; }
      expect(r).toMatchObject({ totalMg: null, volumeMl: null, pendingWeight: true });
    }
    await tick();
    expect(el.querySelector('.formula')).toBeNull();
    expect(el.textContent).toContain('Сначала выберите вес');
    const links = [...el.querySelectorAll('a')].filter(a => a.getAttribute('href') === '#/case/fake-case/header');
    expect(links.length).toBeGreaterThan(0);

    await db.regionalBlocks.put({ ...meta(), caseId: 'fake-case', at: new Date().toISOString(), blockName: 'Тестовая блокада', side: '', anesthetics: [{ name: 'Тестовый анестетик', concentrationPct: '1', volumeMl: '4' }], guidance: '' } as unknown as RegionalBlock);
    await mount(createElement(PrintView, { id: 'fake-case' }));
    const printedRows = [...el.querySelectorAll('tr')];
    const drugRows = printedRows.filter(tr => tr.textContent?.includes('Вымышленный препарат'));
    expect(drugRows.length).toBe(5); // четыре введения и итог
    const printed = drugRows.map(tr => {
      const cells = [...tr.querySelectorAll('td')].map(td => td.textContent);
      return tr.querySelectorAll('td').length === 4 ? cells.slice(2) : cells.slice(4, 6);
    });
    expect(printed).toEqual(expect.arrayContaining([
      ['42', '84'],
      ['вес не выбран', 'вес не выбран'], ['вес не выбран', 'вес не выбран'], ['вес не выбран', 'вес не выбран'],
      ['вес не выбран', 'вес не выбран'],
    ]));
    expect(el.querySelector('.kv')?.textContent).toContain('Вес: вес не выбран');
    const regional = printedRows.find(tr => tr.textContent?.includes('Тестовая блокада'));
    expect(regional?.textContent).toContain('вес не выбран');

    // Экспорт JSON через кнопку настроек и отправка на сервер.
    let blob: Blob | undefined;
    const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (b: Blob | MediaSource) => { blob = b as Blob; return 'blob:fake'; };
    URL.revokeObjectURL = () => {};
    const clickAnchor = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {};
    try {
      await mount(createElement(SyncSection));
      await tick();
      const exportButton = [...el.querySelectorAll('button')].find(b => b.textContent?.includes('Сохранить все карты в файл'));
      expect(exportButton).toBeTruthy();
      await act(async () => { exportButton!.click(); });
      for (let i = 0; i < 20 && !blob; i++) await tick();
      expect(blob).toBeTruthy();
      const exported = JSON.parse(await new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(blob!);
      }));
      expect(exported.tables.cases[0].weightKg).toBeNull();
      expect(exported.tables.cases[0].weightConflict).toMatchObject({ status: 'вес не выбран', local: '20', server: '10' });
      expect(exported.tables.drugAdmins.length).toBe(4);
      for (const a of exported.tables.drugAdmins) {
        if (a.id === 'initial') expect(a).toMatchObject({ totalMg: 84, volumeMl: 42, weightKgUsed: '28' });
        else expect(a).toMatchObject({ totalMg: null, volumeMl: null, weightKgUsed: '' });
      }
    } finally {
      URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke;
      HTMLAnchorElement.prototype.click = clickAnchor;
    }

    const pushed: unknown[] = [];
    await syncOnce({ push: async batch => { pushed.push(...batch); return []; }, pull: async () => [] }, null);
    expect(pushed.filter(r => (r as { tbl: string }).tbl === 'drugAdmins')).toEqual([]);

    await mount(createElement(HeaderScreen, { id: 'fake-case', onSaved: () => {} }));
    await click(choice.button);
    expect(unsavedMarks().some(m => m.path === 'weightKg')).toBe(false);
    expect((await db.cases.get('fake-case'))!.weightKg).toBe(choice.weight);

    await premed();
    // Выбранное введение — записанное до конфликта: его значения не меняются.
    expect(el.textContent).toContain('Доза записана до выбора веса — подтвердите введённый объём');
    const pendingRow = [...el.querySelectorAll<HTMLButtonElement>('button.prow')].find(b => b.textContent?.includes('подтвердите введённый объём'));
    expect(pendingRow).toBeTruthy();
    await act(async () => { pendingRow!.click(); });
    await tick();
    expect(el.textContent).not.toContain('Сначала выберите вес');
    await click('Повторить эту дозу');
    const after = await db.drugAdmins.toArray();
    expect(after.length).toBe(5);
    const fresh = after.filter(r => !rows.some(old => old.id === r.id));
    expect(fresh[0]).toMatchObject({ weightKgUsed: choice.weight, totalMg: choice.mg, volumeMl: Number(choice.ml) });

    // Дозы без объёма, сохранённые во время конфликта, ждут подтверждения объёма.
    for (const r of after) {
      if (r.id === 'initial') expect(r).toMatchObject({ weightKgUsed: '28', totalMg: 84, volumeMl: 42 });
      else if (r.id === fresh[0].id) continue;
      else expect(r).toMatchObject({ weightKgUsed: choice.weight, totalMg: null, volumeMl: null, volumeBasis: 'unconfirmed' });
    }
    await mount(createElement(PrintView, { id: 'fake-case' }));
    expect(el.textContent).not.toContain('вес не выбран');
    const printedAfter = [...el.querySelectorAll('tr')].filter(tr => tr.textContent?.includes('Вымышленный препарат') && tr.querySelectorAll('td').length > 4);
    expect(printedAfter.length).toBe(5);
    expect(printedAfter.map(tr => tr.querySelectorAll('td')[5].textContent).sort()).toEqual(['84', String(choice.mg), '—', '—', '—'].sort());

  });
}
