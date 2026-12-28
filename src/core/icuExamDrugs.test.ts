import { describe, expect, it } from 'vitest';
import { applyIcuPatient, examForCase, examSnapshotPatch, examStale24h, examWhen, icuExamFromRows, icuPatientsFromRows } from './icuReader';
import { icuConcLabel, icuDrugRefsFromRows, icuDrugToDrug, mergedDrugChoices, ICU_DRUGS_FALLBACK } from './icuDrugs';
import { newCase, type Drug } from '../db/db';

// Вымышленные данные, без реальных пациентов.
const rows = [
  { tbl: 'patients', id: 'p1', data: { id: 'p1', name: 'Тест-Кот', species: 'Кошка' } },
  { tbl: 'days', id: 'd1', data: { id: 'd1', patientId: 'p1', date: '2026-12-26', problems: 'Панкреатит' } },
  { tbl: 'days', id: 'd2', data: { id: 'd2', patientId: 'p1', date: '2026-12-27', problems: '' } },
  { tbl: 'events', id: 'm1', data: { patientDayId: 'd1', kind: 'mon', rowId: 'temp', slot: 2, time: '2026-12-26T14:30:00', value: '38,1', status: 'done', createdAt: '2026-12-26T14:30:00' } },
  { tbl: 'events', id: 'm2', data: { patientDayId: 'd2', kind: 'mon', rowId: 'temp', slot: 1, time: '2026-12-27T13:20:00', value: '39,0', status: 'done', createdAt: '2026-12-27T13:20:00' } },
  { tbl: 'events', id: 'm3', data: { patientDayId: 'd2', kind: 'mon', rowId: 'temp', slot: 3, time: '2026-12-27T15:20:00', value: null, status: 'void', createdAt: '2026-12-27T15:20:00' } },
  { tbl: 'events', id: 'm4', data: { patientDayId: 'd2', kind: 'mon', rowId: 'bp', slot: 1, time: '2026-12-27T13:20:00', value: { sys: '120', dia: '70', map: '90', mapManual: false }, status: 'done', createdAt: '2026-12-27T13:20:00' } },
  { tbl: 'events', id: 'm5', data: { patientDayId: 'd2', kind: 'mon', rowId: 'pulse', slot: 0, time: '2026-12-27T12:10:00', value: '180', status: 'done', createdAt: '2026-12-27T12:10:00' } },
];

describe('диагноз из ОРИТ', () => {
  it('если на последних сутках «Проблемы» пустые — берётся последняя запись с прошлых суток', () => {
    const p = icuPatientsFromRows(rows, '2026-12-28')[0];
    expect(p.problems).toBe('Панкреатит');
    const c = { ...newCase(), diagnosis: '' };
    expect(applyIcuPatient(c, p, 'fill').diagnosis).toBe('Панкреатит');
    expect(applyIcuPatient({ ...c, diagnosis: 'свой' }, p, 'fill').diagnosis).toBeUndefined();
    expect(applyIcuPatient({ ...c, diagnosis: 'свой', stage: 'closed' }, p, 'refresh').diagnosis).toBeUndefined();
  });
});

describe('последние физикальные из ОРИТ', () => {
  it('последнее значение строки с временем клетки часа; очищенная клетка не считается', () => {
    const items = icuExamFromRows(rows, 'p1');
    const temp = items.find(i => i.key === 'temp')!;
    expect(temp.value).toBe('39,0');
    expect(examWhen(temp.at)).toBe('27.12 13:00');
    expect(items.find(i => i.key === 'bp')!.value).toBe('120/70 · МАД 90');
    expect(examWhen(items.find(i => i.key === 'pulse')!.at)).toBe('27.12 12:00');
    expect(examStale24h(temp.at, Date.parse(temp.at) + 25 * 3600_000)).toBe(true);
    expect(examStale24h(temp.at, Date.parse(temp.at) + 3600_000)).toBe(false);
  });
  it('снимок не пишется в завершённую карту; завершённая без снимка ничего не показывает', () => {
    const items = icuExamFromRows(rows, 'p1');
    expect(examSnapshotPatch({ stage: 'closed', isLocked: false }, 'p1', items)).toBeNull();
    expect(examSnapshotPatch({ stage: 'premed', isLocked: true }, 'p1', items)).toBeNull();
    expect(examSnapshotPatch({ stage: 'premed', isLocked: false }, 'p1', items)?.icuExamSnapshot.items).toEqual(items);
    expect(examForCase({ stage: 'closed', isLocked: false }, items)).toEqual([]);
    const snap = { patientId: 'p1', fetchedAt: '', items: [items[0]] };
    expect(examForCase({ stage: 'closed', isLocked: false, icuPatientId: 'p1', icuExamSnapshot: snap }, items)).toEqual([items[0]]);
  });
});

describe('единый справочник препаратов', () => {
  const anes = [{ id: 'a1', name: 'Пропофол', genericName: '' }, { id: 'a2', name: 'Золетил', genericName: '' }] as Drug[];
  it('сначала препараты анестезии, затем ОРИТ без дублей по названию (регистр, пробелы, ё)', () => {
    const list = mergedDrugChoices(anes, [{ name: '  пропофол ' }, { name: 'Метоклопрамид', synonyms: ['Церукал'] }, { name: 'Гепарин' }]);
    expect(list.map(d => d.name)).toEqual(['Пропофол', 'Золетил', 'Гепарин', 'Метоклопрамид']);
    expect(mergedDrugChoices(anes, [{ name: 'Метоклопрамид', synonyms: ['Церукал'] }], 'церукал').map(d => d.name)).toEqual(['Метоклопрамид']);
  });
  it('Ед/мл и мэкв/мл не подставляются как мг/мл, мг/мл и % подставляются', () => {
    const hep = icuDrugToDrug({ name: 'Гепарин', concentration: '5000', concUnit: 'Ед/мл' });
    expect(hep.defaultConcentration).toBeNull();
    expect(hep.icuConcUnsupported).toBe(true);
    expect(icuConcLabel(hep)).toContain('Ед/мл');
    expect(icuDrugToDrug({ name: 'Калия хлорид', concentration: '4', concUnit: 'мэкв/мл' }).defaultConcentration).toBeNull();
    const p = icuDrugToDrug({ name: 'Пропофол', concentration: '10', concUnit: 'мг/мл' });
    expect([p.defaultConcentration, p.concentrationUnit]).toEqual([10, 'mg/ml']);
    expect(icuDrugToDrug({ name: 'Севофлуран', concentration: '100', concUnit: '%' }).concentrationUnit).toBe('percent');
  });
  it('берётся последняя версия списка препаратов ОРИТ; утверждённый запасной список не пуст', () => {
    const refs = icuDrugRefsFromRows([
      { tbl: 'refSets', id: 'r1', data: { kind: 'drugs', version: 1, items: [{ name: 'Старый' }] } },
      { tbl: 'refSets', id: 'r2', data: { kind: 'drugs', version: 2, items: [{ name: 'Новый', concUnit: 'мг/мл', concentration: '5' }] } },
      { tbl: 'refSets', id: 'r3', data: { kind: 'routes', version: 9, items: [{ name: 'в/в' }] } },
    ]);
    expect(refs?.map(r => r.name)).toEqual(['Новый']);
    expect(icuDrugRefsFromRows([])).toBeNull();
    expect(ICU_DRUGS_FALLBACK.length).toBeGreaterThan(100);
  });
});
