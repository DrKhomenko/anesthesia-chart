// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { confirmDoseDeviation, db, newCase, newNamedDrugAdmin, recalcAdmin } from '../db/db';
import { resetUnsavedForTests } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('JSON-экспорт содержит версию формата и явную отметку подтверждения у каждого введения', async () => {
  localStorage.clear(); resetUnsavedForTests();
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'fake-export', patientName: 'Вымышленный пёс', weightKg: '10' };
  await db.cases.put(c);
  const base = { ...newNamedDrugAdmin(c, 'Вымышленный препарат'), doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml' as const };
  const normal = { ...recalcAdmin(base, '10'), id: 'normal' };
  const dev = { ...recalcAdmin({ ...base, id: newNamedDrugAdmin(c, 'x').id, manualOverride: true, volumeMl: 10 }, '10'), id: 'dev' };
  const confirmed = { ...dev, id: 'confirmed' };
  const pending = { ...normal, id: 'pending', pendingWeight: true };
  await db.drugAdmins.bulkPut([normal, dev, confirmed, pending]);
  await confirmDoseDeviation(confirmed, 'Тестовый врач', 'Тестовое подтверждение');

  let blob: Blob | null = null;
  const create = vi.fn((b: Blob) => { blob = b; return 'blob:fake'; });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { downloadAllCases } = await import('./SyncSection');
  await downloadAllCases();
  click.mockRestore();
  expect(blob).not.toBeNull();
  const text = await new Promise<string>((resolve, reject) => {
    const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = reject; r.readAsText(blob!);
  });
  const json = JSON.parse(text);
  expect(json.formatVersion).toBe(1);
  expect(Object.fromEntries(json.tables.drugAdmins.map((a: { id: string; confirmationRequired: boolean }) => [a.id, a.confirmationRequired])))
    .toEqual({ normal: false, dev: true, confirmed: false, pending: true });
  expect(Object.fromEntries(json.tables.drugAdmins.map((a: { id: string; confirmationReasons: string[] }) => [a.id, a.confirmationReasons])))
    .toEqual({ normal: [], dev: ['dose_deviation'], confirmed: [], pending: ['no_weight'] });
  expect((await db.drugAdmins.get('dev') as unknown as Record<string, unknown>).confirmationRequired).toBeUndefined();
});
