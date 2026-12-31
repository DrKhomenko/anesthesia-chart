// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, newNamedDrugAdmin, recalcAdmin } from '../db/db';
import { baseOf } from '../db/volumeBase';
import { App } from './App';
import { downloadAllCases } from './SyncSection';
import { resetUnsavedForTests, unsavedNotes, unsavedState } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals();
  location.hash = '';
});

it.each([
  ['9.75', '28', true],
  ['неверно', '28', false],
  ['9.75', '0', false],
] as const)('при запуске переносит черновик объёма %s (вес %s кг)', async (volume, weight, applies) => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: weight, stage: 'header' as const };
  await db.cases.put(c);
  const a = recalcAdmin({ ...newNamedDrugAdmin(c, 'Вымышленный препарат'), id: 'fake-admin', doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml' as const }, '28');
  await db.drugAdmins.put({ ...a, id: 'fake-admin', manualOverride: true, volumeMl: 11.26, syncState: 'synced' });
  const key = 'anes.draft.manual-volume:fake-admin';
  localStorage.setItem(key, JSON.stringify({ t: Date.now(), fields: { volume, reason: '', volDirty: '1', reasonDirty: '' }, checks: {}, chips: [], base: baseOf((await db.drugAdmins.get('fake-admin'))!) }));
  expect(unsavedState()).toBe('failed');

  location.hash = '#/';
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 60 && !el.querySelector('.casecard'); i++) await tick();

  const stored = (await db.drugAdmins.get('fake-admin'))!;
  let blob: Blob | null = null;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (b: Blob) => { blob = b; return 'blob:fake'; } });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await downloadAllCases();
  const text = await new Promise<string>((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsText(blob!);
  });
  const exported = JSON.parse(text).tables.drugAdmins.find((x: { id: string }) => x.id === 'fake-admin');
  if (applies) {
    expect(stored.volumeMl).toBe(9.75);
    expect(stored.syncState).toBe('pending');
    expect(exported.volumeMl).toBe(9.75);
    expect(localStorage.getItem(key)).toBeNull();
    expect(unsavedState()).toBe('saved');
  } else {
    expect(stored.volumeMl).toBe(11.26);
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(exported.confirmationRequired).toBe(true);
    expect(exported.confirmationReasons).toContain('unsaved_draft');
    expect(unsavedState()).toBe('failed');
    expect(unsavedNotes().join(' ')).toContain('не сохранён в карту');
  }
  for (let i = 0; i < 60 && !el.querySelector('.phone-status-chip')?.textContent?.includes(applies ? 'Не отправлено' : 'Не сохранено'); i++) await tick();
  await tick();
  const chip = el.querySelector('.phone-status-chip')!;
  if (applies) expect(chip.textContent).toBe('Не отправлено 1');
  else {
    expect(chip.textContent).toBe('Не сохранено');
    expect(chip.querySelector('.phone-status-dot')!.className).toContain('aging');
  }
});
