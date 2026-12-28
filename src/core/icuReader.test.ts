import { describe, expect, it } from 'vitest';
import {
  applyIcuPatient, filterIcuPatients, icuLabsChanged, icuLabsFromRows, icuPatientsFromRows, keyPreopMetrics, labArrow, labWhen,
  labsForCase, matchIcuPatient, snapshotPatch, stale24h,
} from './icuReader';
import type { CaseRec } from '../db/db';

// Вымышленные данные, без реальных пациентов.
const rows = [
  { tbl: 'patients', id: 'p1', data: { id: 'p1', code: 'E-100', name: 'Тест-Пёс', species: 'Собака', ownerName: 'Владелец А', birthDate: '2020-06-15' } },
  { tbl: 'patients', id: 'p2', data: { id: 'p2', code: 'E-200', name: 'Тест-Кот', species: 'Кошка', ownerName: 'Владелец Б', ageYears: '3', ageAsOf: '2026-01-10' } },
  { tbl: 'patients', id: 'p3', data: { id: 'p3', code: 'E-200', name: 'Дубль кода', species: 'Кошка' } },
  { tbl: 'patients', id: 'p4', data: { id: 'p4', code: 'E-400', name: 'Скрытый', species: 'Собака', archivedAt: '2026-12-01' } },
  { tbl: 'days', id: 'd1', data: { id: 'd1', patientId: 'p1', date: '2026-12-20', problems: 'старое', allergies: 'нет' } },
  { tbl: 'days', id: 'd2', data: { id: 'd2', patientId: 'p1', date: '2026-12-27', problems: 'Пиометра', chronic: 'ХБП' } },
  { tbl: 'days', id: 'd3', data: { id: 'd3', patientId: 'p2', date: '2026-12-26', closedAt: '2026-12-26T10:00:00Z' } },
  // вес: старый, новый, и очищенная клетка позже нового — очищенная не считается
  { tbl: 'events', id: 'w1', data: { patientDayId: 'd1', kind: 'weight', rowId: 'dayWeight', slot: 1, time: '2026-12-20T13:00:00Z', value: '10', status: 'done', createdAt: '2026-12-20T13:00:00Z' } },
  { tbl: 'events', id: 'w2', data: { patientDayId: 'd2', kind: 'weight', rowId: 'dayWeight', slot: 2, time: '2026-12-27T14:00:00Z', value: '9,4', status: 'done', createdAt: '2026-12-27T14:00:00Z' } },
  { tbl: 'events', id: 'w3', data: { patientDayId: 'd2', kind: 'weight', rowId: 'dayWeight', slot: 3, time: '2026-12-27T15:00:00Z', value: '30', status: 'done', createdAt: '2026-12-27T15:00:00Z' } },
  { tbl: 'events', id: 'w4', data: { patientDayId: 'd2', kind: 'weight', rowId: 'dayWeight', slot: 3, time: '2026-12-27T15:00:00Z', value: null, status: 'void', createdAt: '2026-12-27T15:05:00Z' } },
  // новый формат E-note (kind) и старый формат (analyzer)
  { tbl: 'events', id: 'l1', data: { patientDayId: 'd1', kind: 'lab', rowId: 'labs', slot: 4, time: '2026-12-20T16:00:00Z', value: 'Гематолог: HCT 40 %', status: 'done', createdAt: '2026-12-20T16:00:00Z',
    labs: [{ analyzer: 'hema', takenAt: '2026-12-20T15:30', items: [{ code: 'HCT', value: '40', unit: '%', ref: '37-55', flag: '' }, { code: 'PLT', value: '250', unit: 'тыс/мкл', ref: '148-484', flag: '' }] }] } },
  { tbl: 'events', id: 'l2', data: { patientDayId: 'd2', kind: 'lab', rowId: 'labs', slot: 5, time: '2026-12-27T17:00:00Z', value: '', status: 'done', createdAt: '2026-12-27T17:00:00Z',
    labs: [
      { analyzer: 'hema', kind: 'oak', takenAt: '2026-12-27T16:40', items: [{ code: 'HCT', value: '28', unit: '%', ref: '37-55', flag: 'L' }, { code: 'HGB', value: '95', unit: 'г/л', ref: '', flag: '' }, { code: 'WBC', value: '22', unit: 'тыс/мкл', ref: '6-17', flag: '' }] },
      { analyzer: 'easyra', kind: 'biochem', takenAt: '2026-12-27T16:40', items: [{ code: 'ALB', value: '35', unit: 'г/л', ref: '25-40', flag: '' }, { code: 'CREA', value: '180', unit: 'мкмоль/л', ref: '44-159', flag: '' }, { code: 'K', value: '3.1', unit: 'ммоль/л', ref: '', flag: 'L' }, { code: 'iCa', value: '1.2', unit: 'ммоль/л', ref: '1.1-1.4', flag: '' }] },
      { analyzer: 'other', kind: 'urine', takenAt: '', items: [{ code: 'SG', value: '1.030', unit: '', ref: '', flag: '' }] },
    ] } },
  // исправленная клетка: последняя запись void — не показывается
  { tbl: 'events', id: 'l3', data: { patientDayId: 'd2', kind: 'lab', rowId: 'labs', slot: 8, time: '2026-12-27T20:00:00Z', value: 'x', status: 'done', createdAt: '2026-12-27T20:00:00Z' } },
  { tbl: 'events', id: 'l4', data: { patientDayId: 'd2', kind: 'lab', rowId: 'labs', slot: 8, time: '2026-12-27T20:00:00Z', value: null, status: 'void', createdAt: '2026-12-27T20:10:00Z' } },
  { tbl: 'events', id: 'l5', data: { patientDayId: 'd3', kind: 'lab', rowId: 'labs', slot: 2, time: '2026-12-26T14:00:00Z', value: 'Лактат 2', status: 'done', createdAt: '2026-12-26T14:00:00Z',
    labs: [{ analyzer: 'other', kind: 'fluoro', items: [{ code: 'LAC', value: '2.0', unit: 'ммоль/л', ref: '', flag: '' }] }] } },
];

const base = (over: Partial<CaseRec> = {}): CaseRec => ({
  id: 'c1', number: '1', date: '2026-12-28T08:00:00Z', patientName: '', species: 'dog', breed: '', sex: '', ageText: '', weightKg: '', weightConfirmedAt: null,
  ownerName: '', allergiesNotes: '', diagnosis: '', operation: '', surgeon: '', assistant: '', anesthesiologist: '', anesthetist: '', asaClass: null, asaEmergency: false,
  meds24h: [], meds24hNone: false, preopLabs: {}, baselineVitals: {}, stage: 'header', isLocked: false,
  createdAt: '', updatedAt: '', version: 1, deviceId: 'd', syncState: 'savedLocal', ...over,
} as CaseRec);

describe('справочник пациентов ОРИТ', () => {
  const list = icuPatientsFromRows(rows, '2026-12-28');
  it('собирает пациента: код, последние сутки, последний неочищенный вес, аллергии/хронические/проблемы, возраст', () => {
    const p = list.find(x => x.patientId === 'p1')!;
    expect(p.code).toBe('E-100');
    expect(p.dayId).toBe('d2');
    expect(p.weightKg).toBe('9.4');
    expect(p.weightAt).toBe('2026-12-27T14:00:00Z');
    expect(p.problems).toBe('Пиометра');
    expect(p.allergies).toBe('нет');
    expect(p.chronic).toBe('ХБП');
    expect(p.age).toBe('6 г. 6 мес.');
    expect(list.find(x => x.patientId === 'p4')).toBeUndefined();
    expect(list.find(x => x.patientId === 'p2')!.closed).toBe(true);
    expect(list[list.length - 1].patientId).toBe('p2');
  });
  it('ищет по кличке, коду и владельцу', () => {
    expect(filterIcuPatients(list, 'владелец а').map(p => p.patientId)).toEqual(['p1']);
    expect(filterIcuPatients(list, 'e-100').map(p => p.patientId)).toEqual(['p1']);
    expect(filterIcuPatients(list, 'кот').map(p => p.patientId)).toEqual(['p2']);
  });
  it('сопоставляет по id пациента ОРИТ, запасной вариант — по коду E-note, если код уникален', () => {
    expect(matchIcuPatient(list, { patientId: 'p1' })!.patientId).toBe('p1');
    expect(matchIcuPatient(list, { patientId: 'нет', code: 'e-100' })!.patientId).toBe('p1');
    expect(matchIcuPatient(list, { code: 'E-200' })).toBeNull();
    expect(matchIcuPatient(list, {})).toBeNull();
  });
});

describe('анализы из ОРИТ', () => {
  const labs = icuLabsFromRows(rows, 'p1');
  it('новый и старый формат панелей, новые сверху, очищенные не показываются, чужие пациенты не попадают', () => {
    expect(labs).toHaveLength(2);
    expect(labs[0].panels.map(p => p.label)).toEqual(['ОАК', 'БХ', 'ОАМ']);
    expect(labs[1].panels[0].label).toBe('ОАК');
    expect(icuLabsFromRows(rows, 'p2')[0].panels[0].label).toBe('Флуоро');
    expect(icuLabsFromRows(rows, '')).toEqual([]);
  });
  it('ключевые показатели — самые свежие, со стрелками по метке бланка или референсу', () => {
    const k = Object.fromEntries(keyPreopMetrics(labs).map(m => [m.key, m]));
    expect(k.HCT).toMatchObject({ value: '28', arrow: '↓' });
    expect(k.PLT).toMatchObject({ value: '250', arrow: '' });
    expect(k.WBC).toMatchObject({ value: '22', arrow: '↑' });
    expect(k.CREA).toMatchObject({ value: '180', arrow: '↑' });
    expect(k.K).toMatchObject({ value: '3.1', arrow: '↓' });
    expect(k.ICA).toMatchObject({ value: '1.2', label: 'iCa', arrow: '' });
    expect(k.LAC).toBeUndefined();
    expect(labArrow({ value: '<0.5', ref: '1-2', flag: '' })).toBe('');
  });
  it('время забора и свежесть >24 ч', () => {
    expect(labWhen(labs[0])).toBe('27.12 16:40');
    const now = new Date(2026, 11, 28, 12, 0).getTime();
    expect(stale24h(labs[0], now)).toBe(false);
    expect(stale24h(labs[1], now)).toBe(true);
  });
});

describe('запись в карту и снимок', () => {
  const p = icuPatientsFromRows(rows, '2026-12-28').find(x => x.patientId === 'p1')!;
  it('выбор пациента заполняет только пустые поля, ручной ввод остаётся', () => {
    const c = base({ patientName: 'Вручную', weightKg: '11' });
    const patch = applyIcuPatient(c, p, 'fill');
    expect(patch.patientName).toBeUndefined();
    expect(patch.weightKg).toBeUndefined();
    expect(patch).toMatchObject({ ownerName: 'Владелец А', diagnosis: 'Пиометра', icuPatientId: 'p1' });
    expect(applyIcuPatient(base(), p, 'fill')).toMatchObject({ patientName: 'Тест-Пёс', weightKg: '9.4', weightConfirmedAt: null });
  });
  it('«Обновить из ОРИТ» заменяет поля значениями ОРИТ, но пустое в ОРИТ не стирает', () => {
    const patch = applyIcuPatient(base({ patientName: 'Вручную', weightKg: '11', breed: 'мопс' }), p, 'refresh');
    expect(patch).toMatchObject({ patientName: 'Тест-Пёс', weightKg: '9.4' });
    expect(patch.breed).toBeUndefined();
  });
  it('завершённая или закрытая карта: вес, ASA и снимок анализов не меняются', () => {
    const labs = icuLabsFromRows(rows, 'p1');
    for (const over of [{ stage: 'closed' as const }, { isLocked: true }]) {
      const c = base({ ...over, weightKg: '11', asaClass: 3, icuPatientId: 'p1', icuLabsSnapshot: { patientId: 'p1', fetchedAt: 'x', labs: [labs[1]] } });
      expect(applyIcuPatient(c, p, 'refresh')).toEqual({});
      expect(applyIcuPatient(c, p, 'fill')).toEqual({});
      expect(snapshotPatch(c, 'p1', labs)).toBeNull();
      expect(labsForCase(c, labs)).toEqual([labs[1]]);
      expect(labsForCase({ ...c, icuLabsSnapshot: undefined }, labs)).toEqual([]);
    }
  });
  it('активная карта: снимок сохраняется при изменении, показывается снимок, новые данные ОРИТ видны как изменение', () => {
    const labs = icuLabsFromRows(rows, 'p1');
    const c = base({ icuPatientId: 'p1' });
    const sp = snapshotPatch(c, 'p1', [labs[1]])!;
    expect(sp.icuLabsSnapshot!.labs).toEqual([labs[1]]);
    const c2 = { ...c, ...sp };
    expect(snapshotPatch(c2, 'p1', [labs[1]])).toBeNull();
    expect(labsForCase(c2, labs)).toEqual([labs[1]]);
    expect(icuLabsChanged(c2, labs)).toBe(true);
  });
});
