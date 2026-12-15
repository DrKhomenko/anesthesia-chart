// Болюсы в модуле «Инфузии» наркозной карты.
// Подсказки — только из 2024 AAHA Fluid Therapy Guidelines for Dogs and Cats (Pardo et al., JAAHA 2024;60:131–163):
// с. 140 — начальная скорость в наркозе; с. 144 — болюс при гипотензии в наркозе и порог 20 мл/кг.
// Мастер жидкостной терапии — в листе ОРИТ, здесь его нет.
import { fmt, fmtTime, parseNum } from './logic';
import type { Species } from './logic';
import { sortedSegments, type InfusionSegment } from './infusions';

export const SRC_P140 = 'AAHA 2024, с. 140';
export const SRC_P144 = 'AAHA 2024, с. 144';

export interface BolusInfo {
  /** Плановая длительность, мин. */
  minutes: string;
  /** Кто ввёл. */
  by?: string;
  interrupted?: boolean;
  /** Фактический объём при ранней остановке, мл. */
  actualMl?: string | null;
  /** Фактическое окончание при ранней остановке. */
  stoppedAt?: string | null;
}

export interface BolusLike {
  id: string;
  solutionName: string;
  segments: InfusionSegment[];
  endedAt?: string | null;
  deletedAt?: string | null;
  bolus?: BolusInfo | null;
}

export const isBolusInfusion = (inf: { bolus?: BolusInfo | null; segments?: InfusionSegment[] | null }): boolean =>
  !!inf.bolus || !!(inf.segments ?? []).some(s => s.isBolus);

const num = (s: string | number | null | undefined): number | null => {
  const n = parseNum(s as string);
  return Number.isFinite(n) ? n : null;
};

export function bolusStart(inf: BolusLike): string | null {
  return sortedSegments(inf)[0]?.from ?? null;
}

/** Плановое окончание = начало + минуты. */
export function bolusPlannedEnd(inf: BolusLike): string | null {
  const st = bolusStart(inf);
  const m = num(inf.bolus?.minutes);
  if (!st || m == null || m <= 0) return null;
  return new Date(new Date(st).getTime() + m * 60_000).toISOString();
}

export function bolusEnd(inf: BolusLike): string | null {
  if (inf.bolus?.interrupted && inf.bolus.stoppedAt) return inf.bolus.stoppedAt;
  return inf.endedAt ?? bolusPlannedEnd(inf);
}

/** Плановый объём, мл. */
export function bolusPlannedMl(inf: BolusLike): number | null {
  const s = sortedSegments(inf).find(x => x.isBolus);
  return s ? num(s.bolusVolumeMl) : null;
}

/** Введённый объём: фактический при прерывании, иначе плановый. */
export function bolusGivenMl(inf: BolusLike): number | null {
  if (inf.bolus?.interrupted) {
    const a = num(inf.bolus.actualMl);
    if (a != null) return a;
  }
  return bolusPlannedMl(inf);
}

export function bolusMlPerKg(ml: number | null, weightKg: string | number | null | undefined): number | null {
  const w = num(weightKg);
  if (ml == null || w == null || w <= 0) return null;
  return ml / w;
}

/** Скорость болюса, мл/ч = объём / минуты × 60. При прерывании — фактический объём за фактическое время. */
export function bolusMlPerHour(inf: BolusLike): number | null {
  const st = bolusStart(inf);
  const en = bolusEnd(inf);
  const ml = bolusGivenMl(inf);
  if (!st || !en || ml == null) return null;
  const min = (new Date(en).getTime() - new Date(st).getTime()) / 60_000;
  if (!(min > 0)) return null;
  return ml / min * 60;
}

/** «Болюс Рингер 100 мл за 15 мин · 16:20–16:35»; прерванный — с фактическим объёмом и «прерван». */
export function bolusLabel(inf: BolusLike, time: (iso: string) => string = iso => fmtTime(new Date(iso))): string {
  const st = bolusStart(inf);
  const en = bolusEnd(inf);
  const ml = bolusGivenMl(inf);
  const mins = (inf.bolus?.minutes ?? '').trim();
  let s = `Болюс ${inf.solutionName || ''}`.trim();
  if (ml != null) s += ` ${fmt(ml, 1)} мл`;
  if (mins) s += ` за ${mins} мин`;
  if (st) s += ` · ${time(st)}${en ? '–' + time(en) : ''}`;
  if (inf.bolus?.interrupted) s += ' · прерван';
  return s;
}

/** Короткая подпись для полосы: «Рингер 100 мл». */
export function bolusShortLabel(inf: BolusLike): string {
  const ml = bolusGivenMl(inf);
  return `${inf.solutionName || 'Болюс'}${ml != null ? ' ' + fmt(ml, 1) + ' мл' : ''}${inf.bolus?.interrupted ? ' · прерван' : ''}`;
}

export function liveBoluses<T extends BolusLike>(rows: T[]): T[] {
  return rows.filter(r => !r.deletedAt && isBolusInfusion(r) && bolusStart(r))
    .sort((a, b) => (bolusStart(a) ?? '').localeCompare(bolusStart(b) ?? ''));
}

/** Сумма болюсов за наркоз, мл. */
export function bolusTotalMl(rows: BolusLike[]): number {
  return rows.filter(r => !r.deletedAt && isBolusInfusion(r)).reduce((a, r) => a + (bolusGivenMl(r) ?? 0), 0);
}

export const BOLUS_REVIEW_ML_PER_KG = 20;
/** Серая подсказка (не блокировка): суммарно болюсов за наркоз > 20 мл/кг. */
export function bolusReviewHint(rows: BolusLike[], weightKg: string | number | null | undefined): string | null {
  const perKg = bolusMlPerKg(bolusTotalMl(rows), weightKg);
  if (perKg == null || !(perKg > BOLUS_REVIEW_ML_PER_KG)) return null;
  return `Болюсов за наркоз ${fmt(perKg, 1)} мл/кг (> ${BOLUS_REVIEW_ML_PER_KG} мл/кг) — переоценить скорость и волемию (${SRC_P144})`;
}

export const HYPOTENSION_HINT = `При гипотензии: кристаллоид 5 мл/кг за 10 мин (${SRC_P144})`;

export function anesthesiaRateHint(species: Species): string {
  return `В наркозе начальная скорость: ${species === 'cat' ? 'кошки 3–5' : 'собаки 5'} мл/кг/ч (${SRC_P140})`;
}

/** Болюсы, идущие в момент at (для полосы в таблице показателей). */
export function bolusesAt<T extends BolusLike>(rows: T[], at: string): T[] {
  const t = new Date(at).getTime();
  return liveBoluses(rows).filter(b => {
    const st = new Date(bolusStart(b)!).getTime();
    const enIso = bolusEnd(b);
    const en = enIso ? new Date(enIso).getTime() : st;
    return t >= st && t <= Math.max(en, st);
  });
}

/** Положение полосы болюса на оси времени [%]. null — если вне диапазона. */
export function bolusBandPct(b: BolusLike, t0: number, t1: number): { left: number; width: number } | null {
  const stIso = bolusStart(b);
  if (!stIso || !(t1 > t0)) return null;
  const st = new Date(stIso).getTime();
  const enIso = bolusEnd(b);
  const en = enIso ? new Date(enIso).getTime() : st;
  if (en < t0 || st > t1) return null;
  const a = Math.max(st, t0), z = Math.min(Math.max(en, st), t1);
  return { left: (a - t0) / (t1 - t0) * 100, width: (z - a) / (t1 - t0) * 100 };
}
