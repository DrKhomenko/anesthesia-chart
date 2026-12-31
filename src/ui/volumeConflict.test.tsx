// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, newNamedDrugAdmin, recalcAdmin } from '../db/db';
import { baseOf } from '../db/volumeBase';
import { App } from './App';
import { downloadAllCases } from './SyncSection';
import { syncOnce } from '../sync/engine';
import type { SyncClient } from '../sync/client';
import type { RemoteRow } from '../sync/core';
import { resetUnsavedForTests, unsavedState } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const key = 'anes.draft.manual-volume:fake-admin';

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals();
  location.hash = '';
});

async function setup(conflict: boolean) {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', weightKg: '28', stage: 'premed' as const };
  await db.cases.put(c);
  const a = recalcAdmin({ ...newNamedDrugAdmin(c, 'Вымышленный препарат'), id: 'fake-admin', doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml' as const }, '28');
  const original = { ...a, id: 'fake-admin', phase: 'premed' as const, manualOverride: true, volumeMl: 11.26, syncState: 'pending' as const };
  await db.drugAdmins.put(original);
  localStorage.setItem(key, JSON.stringify({ t: Date.now() - 1000, fields: { volume: '9.75', reason: '', volDirty: '1', reasonDirty: '' }, checks: {}, chips: [], base: baseOf(original) }));
  if (conflict) await db.drugAdmins.put({ ...original, volumeMl: 5, totalMg: 50, note: 'другая правка', version: original.version + 1, updatedAt: new Date().toISOString() });
}

function server() {
  const sent: string[] = [];
  const client: SyncClient = {
    async push(batch: RemoteRow[]) { for (const r of batch) sent.push(r.tbl + ':' + r.id); return []; },
    async pull() { return []; },
  };
  return { client, sent };
}

async function exportAdmins() {
  let blob: Blob | null = null;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (b: Blob) => { blob = b; return 'blob:fake'; } });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await downloadAllCases();
  const text = await new Promise<string>((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsText(blob!);
  });
  return JSON.parse(text).tables.drugAdmins as { id: string; volumeMl: number; confirmationRequired: boolean; confirmationReasons: string[] }[];
}

it.each([
  ['Оставить 9,75', 9.75],
  ['Взять 5', 5],
] as const)('более новая запись создаёт расхождение до выбора врача: %s', async (button, expected) => {
  await setup(true);
  const before = await db.drugAdmins.get('fake-admin');
  location.hash = '#/case/fake-case/premed';
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(App)));
  for (let i = 0; i < 60 && !el.querySelector('.phone-status-chip')?.textContent?.includes('расхождение'); i++) await tick();

  expect(await db.drugAdmins.get('fake-admin')).toEqual(before);
  expect(localStorage.getItem(key)).not.toBeNull();
  const row = el.querySelector('.prow-wrap.has-volume-conflict')!;
  expect(row).not.toBeNull();
  expect(row.textContent).toContain('На устройстве: 9,75 мл');
  expect(row.textContent).toContain('В базе (новее): 5 мл');
  const chip = el.querySelector('.phone-status-chip')!;
  expect(chip.textContent).toBe('Есть расхождение 1');
  expect(chip.querySelector('.phone-status-dot')!.className).toContain('aging');

  await expect(downloadAllCases()).rejects.toThrow('Сначала решите расхождение');
  const srv = server();
  const sync = await syncOnce(srv.client, null);
  expect(srv.sent).not.toContain('drugAdmins:fake-admin');
  expect(sync.failed.some(f => f.key === 'drugAdmins:fake-admin')).toBe(true);
  expect(await db.drugAdmins.get('fake-admin')).toEqual(before);

  const b = [...row.querySelectorAll('button')].find(x => x.textContent === button)!;
  expect(b).toBeTruthy();
  await act(async () => { b.click(); });
  for (let i = 0; i < 60 && localStorage.getItem(key) !== null; i++) await tick();
  await tick();
  expect(localStorage.getItem(key)).toBeNull();
  const saved = (await db.drugAdmins.get('fake-admin'))!;
  expect(saved.volumeMl).toBe(expected);
  expect(saved.note).toBe('другая правка');
  const exported = (await exportAdmins()).find(x => x.id === 'fake-admin')!;
  expect(exported.volumeMl).toBe(expected);
  expect(exported.confirmationReasons).not.toContain('unsaved_draft');
});

it('сбой записи блокирует отправку препарата и помечает экспорт', async () => {
  await setup(false);
  await db.cases.update('fake-case', { syncState: 'pending' });
  vi.spyOn(db.drugAdmins, 'put').mockRejectedValue(new Error('fake disk failure'));
  const srv = server();
  const sync = await syncOnce(srv.client, null);
  expect(srv.sent).not.toContain('drugAdmins:fake-admin');
  expect(srv.sent).toContain('cases:fake-case');
  expect(sync.failed).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'drugAdmins:fake-admin', error: expect.stringContaining('несохранённый') })]));
  const exported = (await exportAdmins()).find(x => x.id === 'fake-admin')!;
  expect(exported.volumeMl).toBe(11.26);
  expect(exported.confirmationRequired).toBe(true);
  expect(exported.confirmationReasons).toContain('unsaved_draft');
  expect(localStorage.getItem(key)).not.toBeNull();
  expect(unsavedState()).toBe('failed');

  vi.restoreAllMocks();
  const retry = await syncOnce(srv.client, null);
  expect(retry.failed).toEqual([]);
  expect(srv.sent).toContain('drugAdmins:fake-admin');
  expect((await db.drugAdmins.get('fake-admin'))!.volumeMl).toBe(9.75);
});
