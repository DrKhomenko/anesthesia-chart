import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { ChartDB, seed, addDrugToFormulary, saveWithAudit } from '../db/db';
import { fromRemote, toRemote } from '../sync/core';
import { INITIALS_REQUIRED, addedByCaption, cleanInitials, initialsOk } from './drugAdded';

describe('инициалы при добавлении препарата в справочник наркозной карты', () => {
  it('пустые инициалы и одни пробелы не годятся', () => {
    expect(initialsOk('')).toBe(false);
    expect(initialsOk('   ')).toBe(false);
    expect(initialsOk(undefined)).toBe(false);
    expect(initialsOk(' АК ')).toBe(true);
    expect(cleanInitials(' АК ')).toBe('АК');
    expect(INITIALS_REQUIRED).toMatch(/инициалы/);
  });

  it('без инициалов препарат не сохраняется', async () => {
    const d = new ChartDB('da1'); await seed(d);
    for (const by of [undefined, '', '   ']) {
      const r = await addDrugToFormulary({ name: 'Тест-препарат', addedBy: by }, d);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.reason).toBe('no_initials');
    }
    expect(await d.drugs.count()).toBe(0);
  });

  it('с инициалами сохраняет addedBy (без пробелов) и addedAt', async () => {
    const d = new ChartDB('da2'); await seed(d);
    const r = await addDrugToFormulary({ name: 'Тест-препарат', addedBy: '  АК ' }, d);
    expect(r.ok).toBe(true);
    const stored = await d.drugs.where('name').equals('Тест-препарат').first();
    expect(stored?.addedBy).toBe('АК');
    expect(stored?.addedAt).toBeTruthy();
    expect(Number.isNaN(Date.parse(stored!.addedAt!))).toBe(false);
    expect(stored?.addedAt).toBe(stored?.createdAt);
  });

  it('дубль: существующая запись не получает инициалов задним числом', async () => {
    const d = new ChartDB('da3'); await seed(d);
    const first = await addDrugToFormulary({ name: 'Тест-препарат', addedBy: 'АК' }, d);
    expect(first.ok).toBe(true);
    const old = { ...(first.ok ? first.drug : null)! };
    delete old.addedBy; delete old.addedAt;
    await d.drugs.put(old); // старая запись без полей
    const dup = await addDrugToFormulary({ name: 'тест-препарат', addedBy: 'ИП' }, d);
    expect(!dup.ok && dup.reason).toBe('duplicate');
    const stored = await d.drugs.get(old.id);
    expect(stored && 'addedBy' in stored).toBe(false);
  });

  it('правка препарата не стирает, кто его добавил', async () => {
    const d = new ChartDB('da4'); await seed(d);
    const r = await addDrugToFormulary({ name: 'Тест-препарат', addedBy: 'АК' }, d);
    if (!r.ok) throw new Error('не добавлен');
    await saveWithAudit(d.drugs, 'Drug', { ...r.drug, isActive: false }, { database: d });
    const stored = await d.drugs.get(r.drug.id);
    expect(stored?.addedBy).toBe('АК');
  });

  it('подпись «добавил АБ · 10.12.2026»; у старых записей подписи нет', () => {
    const at = new Date(2026, 11, 10, 14, 30).toISOString();
    expect(addedByCaption({ addedBy: 'АБ', addedAt: at })).toBe('добавил АБ · 10.12.2026');
    expect(addedByCaption({ addedBy: 'АБ' })).toBe('добавил АБ');
    expect(addedByCaption({})).toBe('');
    expect(addedByCaption({ addedBy: '  ', addedAt: at })).toBe('');
  });

  it('синхронизация переносит addedBy/addedAt вместе с записью препарата', async () => {
    const d = new ChartDB('da5'); await seed(d);
    const r = await addDrugToFormulary({ name: 'Тест-препарат', addedBy: 'АК' }, d);
    if (!r.ok) throw new Error('не добавлен');
    const back = fromRemote(JSON.parse(JSON.stringify(toRemote('drugs', r.drug as never)))) as { addedBy?: string; addedAt?: string };
    expect(back.addedBy).toBe('АК');
    expect(back.addedAt).toBe(r.drug.addedAt);
  });
});
