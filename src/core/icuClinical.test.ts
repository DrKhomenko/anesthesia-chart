import { describe, expect, it } from 'vitest';
import { diagnosisView, icuClinicalFromRows, icuLabWhen } from './icuClinical';

const link = { dayId: 'd2', patientId: 'p1', dayDate: '2026-12-15' };
const rows = [
  { tbl: 'days', id: 'd1', data: { id: 'd1', patientId: 'p1', date: '2026-12-14', problems: 'старое' } },
  { tbl: 'days', id: 'd2', data: { id: 'd2', patientId: 'p1', date: '2026-12-15', problems: 'Пиометра', chronic: 'ХБП' } },
  { tbl: 'days', id: 'd3', data: { id: 'd3', patientId: 'p1', date: '2026-12-16', problems: 'позже' } },
  { tbl: 'days', id: 'x1', data: { id: 'x1', patientId: 'p2', date: '2026-12-15', problems: 'чужой' } },
  { tbl: 'events', id: 'l1', data: { kind: 'lab', patientDayId: 'd1', slot: 3, rowId: 'labs', status: 'done', time: '2026-12-14T15:00:00Z', createdAt: '2026-12-14T15:01:00Z', value: 'Гематология',
    labs: [{ analyzer: 'hema', takenAt: '', items: [{ code: 'HCT', value: '31,2', unit: '%', ref: '37-55', flag: 'L', error: false }] }] } },
  { tbl: 'events', id: 'l2', data: { kind: 'lab', patientDayId: 'd2', slot: 2, rowId: 'labs', status: 'done', time: '2026-12-15T14:00:00Z', createdAt: '2026-12-15T14:01:00Z', value: 'easy RA: CREA 180' } },
  { tbl: 'events', id: 'l3', data: { kind: 'lab', patientDayId: 'd2', slot: 2, rowId: 'labs', status: 'void', time: '2026-12-15T14:00:00Z', createdAt: '2026-12-15T14:05:00Z', value: '' } },
  { tbl: 'events', id: 'l4', data: { kind: 'lab', patientDayId: 'x1', slot: 2, rowId: 'labs', status: 'done', time: '2026-12-15T14:00:00Z', createdAt: '2026-12-15T14:01:00Z', value: 'чужие анализы' } },
  { tbl: 'events', id: 'l5', data: { kind: 'lab', patientDayId: 'd3', slot: 2, rowId: 'labs', status: 'done', time: '2026-12-16T14:00:00Z', createdAt: '2026-12-16T14:01:00Z', value: 'после' } },
  { tbl: 'events', id: 'm1', data: { kind: 'mon', patientDayId: 'd2', slot: 2, value: 5 } },
];

describe('диагноз и анализы из ОРИТ', () => {
  it('берёт проблемы связанных суток и анализы пациента до суток связи, без чужих и очищенных', () => {
    const c = icuClinicalFromRows(rows, link, 'T');
    expect(c).toMatchObject({ found: true, problems: 'Пиометра', chronic: 'ХБП', dayId: 'd2' });
    expect(c.labs.map(l => l.text)).toEqual(['Гематология']);
    expect(c.labs[0].panels[0]).toMatchObject({ analyzerLabel: 'Гематология' });
    expect(c.labs[0].panels[0].items[0]).toMatchObject({ code: 'HCT', value: '31,2', ref: '37-55', flag: 'L' });
    expect(icuLabWhen(c.labs[0])).toMatch(/^14\.12 /);
  });
  it('суток нет на сервере — found false', () => {
    expect(icuClinicalFromRows([], link).found).toBe(false);
  });
  it('диагноз: из ОРИТ при связи, ручной текст сохраняется рядом; без связи — ручной', () => {
    const c = icuClinicalFromRows(rows, link);
    expect(diagnosisView('свой', c, true)).toEqual({ fromIcu: true, text: 'Пиометра', manualKept: 'свой' });
    expect(diagnosisView('Пиометра', c, true).manualKept).toBe('');
    expect(diagnosisView('свой', c, false)).toEqual({ fromIcu: false, text: 'свой', manualKept: '' });
    expect(diagnosisView('свой', { ...c, problems: '' }, true)).toEqual({ fromIcu: false, text: 'свой', manualKept: '' });
  });
});
