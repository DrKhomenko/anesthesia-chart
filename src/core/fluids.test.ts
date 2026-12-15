import { describe, expect, it } from 'vitest';
import {
  BOLUS_REVIEW_ML_PER_KG, bolusBandPct, bolusEnd, bolusGivenMl, bolusLabel, bolusMlPerHour, bolusMlPerKg,
  bolusPlannedEnd, bolusReviewHint, bolusTotalMl, bolusesAt, type BolusLike,
} from './fluids';
import { infusionVolumeMl } from './infusions';

const iso = (hhmm: string) => new Date(`2026-12-15T${hhmm}:00`).toISOString();
const tm = (s: string) => { const d = new Date(s); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
function bolus(o: { name?: string; ml: string; min: string; from: string; interrupted?: boolean; actual?: string; stopped?: string }): BolusLike {
  return {
    id: o.from, solutionName: o.name ?? 'Рингер',
    segments: [{ id: 's', from: iso(o.from), rate: '', rateUnit: 'мл/ч', isBolus: true, bolusVolumeMl: o.ml }],
    endedAt: o.interrupted ? iso(o.stopped!) : null,
    bolus: { minutes: o.min, interrupted: o.interrupted, actualMl: o.actual ?? null, stoppedAt: o.interrupted ? iso(o.stopped!) : null },
  };
}

describe('болюс', () => {
  const b = bolus({ ml: '100', min: '15', from: '16:20' });
  it('подпись «Болюс Рингер 100 мл за 15 мин · 16:20–16:35»', () => {
    expect(bolusPlannedEnd(b)).toBe(iso('16:35'));
    expect(bolusLabel(b, tm)).toBe('Болюс Рингер 100 мл за 15 мин · 16:20–16:35');
  });
  it('мл/ч и мл/кг', () => {
    expect(bolusMlPerHour(b)).toBeCloseTo(400, 6);
    expect(bolusMlPerKg(100, '3,8')).toBeCloseTo(26.3158, 3);
    expect(bolusMlPerKg(100, '')).toBeNull();
  });
  it('остановлен раньше: фактический объём и «прерван»', () => {
    const x = bolus({ ml: '100', min: '15', from: '16:20', interrupted: true, actual: '40', stopped: '16:26' });
    expect(bolusGivenMl(x)).toBe(40);
    expect(bolusEnd(x)).toBe(iso('16:26'));
    expect(bolusLabel(x, tm)).toBe('Болюс Рингер 40 мл за 15 мин · 16:20–16:26 · прерван');
    expect(bolusMlPerHour(x)).toBeCloseTo(400, 6);
    expect(infusionVolumeMl(x, iso('18:00'))).toBe(40);
  });
  it('объём болюса входит в объём инфузии', () => {
    expect(infusionVolumeMl(b, iso('18:00'))).toBe(100);
  });
  it('порог > 20 мл/кг за наркоз', () => {
    expect(BOLUS_REVIEW_ML_PER_KG).toBe(20);
    const rows = [bolus({ ml: '50', min: '10', from: '10:00' }), bolus({ ml: '50', min: '10', from: '11:00' })];
    expect(bolusTotalMl(rows)).toBe(100);
    expect(bolusReviewHint(rows, '5')).toBeNull(); // ровно 20 — без подсказки
    const more = [...rows, bolus({ ml: '10', min: '10', from: '12:00' })];
    expect(bolusReviewHint(more, '5')).toContain('переоценить скорость и волемию (AAHA 2024, с. 144)');
    const cut = [bolus({ ml: '150', min: '10', from: '12:00', interrupted: true, actual: '30', stopped: '12:03' })];
    expect(bolusReviewHint(cut, '5')).toBeNull(); // считается фактически введённое
  });
  it('полоса и отметка в таблице', () => {
    expect(bolusBandPct(b, new Date(iso('16:00')).getTime(), new Date(iso('17:00')).getTime())).toEqual({ left: expect.closeTo(33.333, 2), width: expect.closeTo(25, 2) });
    expect(bolusesAt([b], iso('16:25'))).toHaveLength(1);
    expect(bolusesAt([b], iso('16:40'))).toHaveLength(0);
  });
});
