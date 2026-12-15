/**
 * Концентрация для расчёта мл = вес × доза ÷ концентрация.
 * Порядок: справочник клиники (если там есть число и единица) → утверждённый справочник формата «б» → пусто.
 * Дозы отсюда не берутся и не подставляются: врач вводит дозу сам.
 */
import approved from '../reference/approved-2026-11-26-b.json';
import { normalizeDrugName, officialDrugName } from './formulary';
import { calcDose, fmt, type ConcUnit, type DoseUnit } from './logic';
import { ROUTE_LABEL, type DictItem } from './dictation';

type ApprovedConcFile = { drugs: { name: string; concentration?: string | number | null; concUnit?: string | null }[] };
const APPROVED = (approved as ApprovedConcFile).drugs;

/** Единицы утверждённого справочника, которые умеет расчёт. «Ед/мл» и прочие — не переводятся. */
const APPROVED_UNIT: Readonly<Record<string, ConcUnit>> = { 'мг/мл': 'mg/ml', 'мкг/мл': 'mcg/ml', '%': 'percent' };

/** Позиция справочника клиники в объёме, нужном для подстановки концентрации. */
export interface CatalogConc { id: string; name: string; defaultConcentration: number | null; concentrationUnit: ConcUnit }

export interface ConcChoice { concentration: number | null; concentrationUnit: ConcUnit }

/** Концентрация из утверждённого справочника по названию (с синонимами). Нет числа или единица не поддерживается — null. */
export function approvedConcentration(name: string): { value: number; unit: ConcUnit } | null {
  const official = officialDrugName(name);
  if (!official) return null;
  const row = APPROVED.find(d => d.name === official);
  if (!row) return null;
  const unit = APPROVED_UNIT[(row.concUnit ?? '').trim()];
  if (!unit) return null;
  const raw = String(row.concentration ?? '').trim().replace(',', '.');
  if (!raw || !/^\d+(\.\d+)?$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? { value, unit } : null;
}

/** Концентрация для новой строки введения: из справочника клиники, иначе из утверждённого, иначе пусто. */
export function resolveConcentration(name: string, drug: Pick<CatalogConc, 'name' | 'defaultConcentration' | 'concentrationUnit'> | null): ConcChoice {
  const own = drug?.defaultConcentration;
  if (own != null && own > 0 && drug?.concentrationUnit) return { concentration: own, concentrationUnit: drug.concentrationUnit };
  const fromApproved = approvedConcentration(drug?.name || name) ?? (drug?.name ? approvedConcentration(name) : null);
  return fromApproved
    ? { concentration: fromApproved.value, concentrationUnit: fromApproved.unit }
    : { concentration: null, concentrationUnit: drug?.concentrationUnit ?? 'mg/ml' };
}

/** То же по позиции из справочника клиники: сначала по id, потом по названию. */
export function catalogConcentration(name: string, drugId: string | null | undefined, catalog: readonly CatalogConc[] | undefined): ConcChoice {
  const byId = drugId ? catalog?.find(d => d.id === drugId) : undefined;
  const byName = catalog?.find(d => normalizeDrugName(d.name) === normalizeDrugName(name));
  return resolveConcentration(name, byId ?? byName ?? null);
}

/** Объём (строкой, как на экране) для препарата, распознанного голосом. Без дозы или концентрации — null. */
export function dictDrugVolume(it: DictItem, weightKg: string, catalog?: readonly CatalogConc[]): string | null {
  if (it.kind !== 'drug' || !it.doseValue) return null;
  const conc = catalogConcentration(it.name, it.drugId, catalog);
  const r = calcDose({ weightKg, dose: it.doseValue, doseUnit: (it.doseUnit ?? 'mg/kg') as DoseUnit, concentration: conc.concentration, concUnit: conc.concentrationUnit });
  return r.ok ? fmt(r.volumeMl) : null;
}

/** Заголовок препарата на экране проверки фразы: название · доза · объём · путь. */
export function dictDrugTitle(it: Extract<DictItem, { kind: 'drug' }>, volume: string | null): string {
  const dose = it.doseValue ? `${it.doseValue} ${it.doseUnit === 'mcg/kg' ? 'мкг/кг' : 'мг/кг'}` : it.volumeMl ? `${it.volumeMl} мл` : it.spokenOther ?? '';
  const parts = [it.name];
  if (dose) parts.push(dose);
  if (volume) parts.push(`${volume} мл`);
  if (it.route) parts.push(ROUTE_LABEL[it.route]);
  return parts.join(' · ');
}
