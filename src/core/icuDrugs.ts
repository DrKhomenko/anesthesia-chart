// Единый справочник: препараты справочника ОРИТ, доступные в наркозной карте. Только чтение.
// Источник: последняя версия refSets kind 'drugs' с сервера клиники (правки клиники в ОРИТ), иначе утверждённый справочник ОРИТ v2 (22.12.2026).
// В db.drugs наркозной карты ничего не записывается: справочник анестезии и его правки не меняются.
import fallback from '../reference/icu-drugs-2026-12-22-v2.json';
import type { Drug, RouteRu } from '../db/db';
import type { ConcUnit } from './logic';
import { normalizeDrugName } from './formulary';
import type { IcuRowLike } from './icuReader';

export interface IcuDrugRef { name: string; concentration?: string; concUnit?: string; defaultRoute?: string; synonyms?: string[] }
/** Препарат ОРИТ в виде позиции справочника наркозной карты + исходная единица концентрации ОРИТ. */
export type IcuDrug = Drug & { fromIcu: true; icuConcText: string; icuConcUnit: string; icuConcUnsupported: boolean; synonyms: string[] };

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : typeof x === 'number' && Number.isFinite(x) ? String(x) : '');
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/** Последняя версия списка препаратов ОРИТ из строк сервера; null — списка на сервере нет. */
export function icuDrugRefsFromRows(rows: readonly IcuRowLike[] | null | undefined): IcuDrugRef[] | null {
  let best: { version: number; createdAt: string; items: unknown[] } | null = null;
  for (const r of rows ?? []) {
    if (r?.tbl !== 'refSets') continue;
    const d = obj(r.data);
    if (d.kind !== 'drugs' || !Array.isArray(d.items)) continue;
    const version = Number(d.version) || 0, createdAt = str(d.createdAt);
    if (!best || version > best.version || (version === best.version && createdAt > best.createdAt)) best = { version, createdAt, items: d.items };
  }
  if (!best) return null;
  return best.items.map(i => { const o = obj(i); return { name: str(o.name), concentration: str(o.concentration), concUnit: str(o.concUnit), defaultRoute: str(o.defaultRoute), synonyms: Array.isArray(o.synonyms) ? o.synonyms.map(str).filter(Boolean) : [] }; }).filter(d => d.name);
}

export const ICU_DRUGS_FALLBACK: IcuDrugRef[] = (fallback as { drugs: IcuDrugRef[] }).drugs;

const UNIT: Record<string, ConcUnit> = { 'мг/мл': 'mg/ml', 'мкг/мл': 'mcg/ml', '%': 'percent' };
const ROUTES: RouteRu[] = ['в/в', 'в/м', 'п/к', 'внутрь', 'ингаляционно'];
function routeOf(s: string): RouteRu {
  const t = s.toLowerCase();
  return ROUTES.find(r => t.startsWith(r)) ?? (t.startsWith('po') || t.startsWith('пер') ? 'внутрь' : 'в/в');
}

/**
 * Препарат ОРИТ → позиция для выбора в наркозной карте.
 * Концентрация подставляется только в мг/мл, мкг/мл или %: Ед/мл, мэкв/мл, мг/таб и пр. не переводятся и не подставляются
 * (число не попадает в чужую единицу) — врач вводит концентрацию сам.
 */
export function icuDrugToDrug(r: IcuDrugRef): IcuDrug {
  const unitRaw = (r.concUnit ?? '').trim();
  const unit = UNIT[unitRaw.toLowerCase()];
  const n = Number((r.concentration ?? '').replace(',', '.'));
  const ok = !!unit && Number.isFinite(n) && n > 0;
  const unsupported = !!unitRaw && !unit;
  return {
    id: 'icu:' + normalizeDrugName(r.name), createdAt: '', updatedAt: '', deletedAt: null, version: 1, deviceId: '', syncState: 'synced',
    name: r.name.trim(), genericName: '', defaultConcentration: ok ? n : null, concentrationUnit: ok ? unit : 'mg/ml',
    doseUnit: 'mg/kg', minDose: null, maxDose: null, defaultRoutes: [routeOf(r.defaultRoute ?? '')], isControlled: false, isUserAdded: false, isActive: true,
    fromIcu: true, icuConcText: (r.concentration ?? '').trim(), icuConcUnit: unitRaw, icuConcUnsupported: unsupported, synonyms: r.synonyms ?? [],
  };
}

export const isIcuDrug = (d: Drug): d is IcuDrug => (d as Partial<IcuDrug>).fromIcu === true;

/** Подпись концентрации в списке выбора. */
export function icuConcLabel(d: IcuDrug): string {
  if (d.icuConcUnsupported) return `концентрация в ОРИТ ${[d.icuConcText, d.icuConcUnit].filter(Boolean).join(' ')} — в наркозной карте не подставляется, укажите мг/мл вручную`;
  return '';
}

/**
 * Список выбора: сначала справочник анестезии, затем препараты ОРИТ, которых в нём нет (без дублей по названию: регистр, пробелы, ё).
 * q — поиск по названию и синонимам.
 */
export function mergedDrugChoices(anes: readonly Drug[], icu: readonly IcuDrugRef[], q = ''): Drug[] {
  const seen = new Set(anes.map(d => normalizeDrugName(d.name)));
  const extra: Drug[] = [];
  for (const r of icu) {
    const k = normalizeDrugName(r.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    extra.push(icuDrugToDrug(r));
  }
  const t = normalizeDrugName(q);
  const hit = (d: Drug) => !t || normalizeDrugName(d.name).includes(t) || normalizeDrugName(d.genericName ?? '').includes(t)
    || (isIcuDrug(d) && d.synonyms.some(s => normalizeDrugName(s).includes(t)));
  return [...anes.filter(hit), ...extra.filter(hit).sort((a, b) => a.name.localeCompare(b.name, 'ru'))];
}
