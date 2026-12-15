import { describe, expect, it } from 'vitest';
import { approvedConcentration, catalogConcentration, dictDrugTitle, dictDrugVolume, resolveConcentration } from './drugVolume';
import { calcDose } from './logic';
import { newDrugAdmin, newNamedDrugAdmin, recalcAdmin, repeatDrugAdmin, type CaseRec, type Drug, type DrugAdmin } from '../db/db';
import type { DictItem } from './dictation';

const c = { id: 'c1', weightKg: '4,2', stage: 'maintenance', anesthesiologist: 'АК', anesthetist: '' } as unknown as CaseRec;
const drug = (p: Partial<Drug>): Drug => ({ id: 'd1', name: 'Пропофол', genericName: '', defaultConcentration: null, concentrationUnit: 'mg/ml', doseUnit: 'mg/kg', minDose: null, maxDose: null, defaultRoutes: ['в/в'], isControlled: false, isUserAdded: true, isActive: true, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...p } as Drug);

describe('концентрация для мл', () => {
  it('берёт концентрацию из утверждённого справочника', () => {
    expect(approvedConcentration('Пропофол')).toEqual({ value: 10, unit: 'mg/ml' });
    expect(approvedConcentration('пропофол')).toEqual({ value: 10, unit: 'mg/ml' });
  });
  it('пусто, если в утверждённом справочнике концентрации нет или единица Ед/мл', () => {
    expect(approvedConcentration('Дексмедетомидин')).toBeNull();
    expect(approvedConcentration('Вазопрессин (аргинин-вазопрессин)')).toBeNull();
    expect(approvedConcentration('неизвестный препарат')).toBeNull();
  });
  it('справочник клиники важнее утверждённого', () => {
    expect(resolveConcentration('Пропофол', drug({ defaultConcentration: 20, concentrationUnit: 'mg/ml' }))).toEqual({ concentration: 20, concentrationUnit: 'mg/ml' });
    expect(resolveConcentration('Пропофол', drug({}))).toEqual({ concentration: 10, concentrationUnit: 'mg/ml' });
    expect(resolveConcentration('Нечто', null)).toEqual({ concentration: null, concentrationUnit: 'mg/ml' });
  });
  it('поиск в справочнике клиники по id и по названию', () => {
    const cat = [{ id: 'x', name: 'Пропофол', defaultConcentration: 20, concentrationUnit: 'mg/ml' as const }];
    expect(catalogConcentration('Пропофол', 'x', cat).concentration).toBe(20);
    expect(catalogConcentration('пропофол', null, cat).concentration).toBe(20);
    expect(catalogConcentration('Пропофол', null, []).concentration).toBe(10);
  });
});

describe('мл = вес × доза ÷ концентрация', () => {
  it('пропофол 2 мг/кг, 4,2 кг, 10 мг/мл → 0,84 мл; 20 мг/мл → 0,42 мл', () => {
    const r1 = calcDose({ weightKg: '4,2', dose: '2', doseUnit: 'mg/kg', concentration: 10, concUnit: 'mg/ml' });
    const r2 = calcDose({ weightKg: '4,2', dose: '2', doseUnit: 'mg/kg', concentration: 20, concUnit: 'mg/ml' });
    expect(r1.ok && r1.volumeMl).toBeCloseTo(0.84, 5);
    expect(r2.ok && r2.volumeMl).toBeCloseTo(0.42, 5);
  });
  it('новая строка введения получает концентрацию и объём пересчитывается после правки', () => {
    const row = newDrugAdmin(c, drug({}), { phase: 'maintenance' });
    expect(row.concentration).toBe(10);
    expect(row.phase).toBe('maintenance');
    const withDose = recalcAdmin({ ...row, doseValue: '2' }, c.weightKg);
    expect(withDose.volumeMl).toBeCloseTo(0.84, 5);
    const conc20 = recalcAdmin({ ...withDose, concentration: 20 }, c.weightKg);
    expect(conc20.volumeMl).toBeCloseTo(0.42, 5);
  });
  it('по названию без справочника клиники — тоже из утверждённого; иначе пусто', () => {
    expect(newNamedDrugAdmin(c, 'Пропофол').concentration).toBe(10);
    expect(newNamedDrugAdmin(c, 'Мидазолам').concentration).toBeNull();
  });
  it('старое введение без концентрации при открытии не меняется, при повторе берёт утверждённую', () => {
    const old = { ...newNamedDrugAdmin(c, 'Мидазолам'), drugNameSnapshot: 'Пропофол', concentration: null, doseValue: '2', volumeMl: null } as DrugAdmin;
    expect(recalcAdmin(old, c.weightKg).volumeMl).toBeNull();
    const rep = repeatDrugAdmin(c, old);
    expect(rep.concentration).toBe(10);
    expect(rep.volumeMl).toBeCloseTo(0.84, 5);
  });
});

describe('голосовая проверка фразы', () => {
  const it0 = { kind: 'drug', name: 'Пропофол', drugId: null, isNew: false, raw: 'пропофол 2', doseValue: '2', doseUnit: 'mg/kg', route: 'в/в' } as DictItem;
  it('объём и заголовок', () => {
    const v = dictDrugVolume(it0, '4,2');
    expect(v).toBe('0,84');
    expect(dictDrugTitle(it0 as Extract<DictItem, { kind: 'drug' }>, v)).toBe('Пропофол · 2 мг/кг · 0,84 мл · в/в');
  });
  it('без дозы объёма нет', () => {
    expect(dictDrugVolume({ ...it0, doseValue: undefined } as DictItem, '4,2')).toBeNull();
  });
});
