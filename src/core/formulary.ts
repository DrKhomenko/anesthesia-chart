/**
 * Утверждённый справочник препаратов (формат «б», 26.11.2026).
 * Источник проверки «в справочнике / нет». Дозы и диапазоны из файла здесь не используются и не подставляются.
 */
import approved from '../reference/approved-2026-11-26-b.json';

export const OFF_FORMULARY_LABEL = 'вне справочника';

type ApprovedFile = { drugs: { name: string }[] };

/** Только названия. Состав списка не менять. */
export const APPROVED_DRUG_NAMES: readonly string[] = (approved as ApprovedFile).drugs.map(d => d.name);

/**
 * Торговые названия — синонимы распознавания, ведущие к позиции формата «б».
 * Цефтриаксон сюда не входит: он может узнаваться по словарю диктовки, но остаётся вне справочника.
 */
export const TRADE_SYNONYMS: Readonly<Record<string, string>> = {
  'Золетил': 'Тилетамин + золазепам (Золетил)',
  'Дексдомитор': 'Дексмедетомидин',
  'Антиседан': 'Атипамезол',
  'Церения': 'Маропитант',
};

export function normalizeDrugName(s: string): string {
  return s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

function prefixMatch(candidate: string, officialOrTrade: string): boolean {
  const c = normalizeDrugName(candidate);
  const o = normalizeDrugName(officialOrTrade);
  if (!c || !o) return false;
  if (c === o) return true;
  return c.startsWith(`${o} `) || c.startsWith(`${o}-`) || c.startsWith(`${o}(`);
}

/** Официальное имя из справочника, если название или торговый синоним к нему сводятся. Иначе null. */
export function officialDrugName(name: string): string | null {
  const n = normalizeDrugName(name);
  if (!n) return null;
  const exact = APPROVED_DRUG_NAMES.find(x => normalizeDrugName(x) === n);
  if (exact) return exact;
  for (const official of APPROVED_DRUG_NAMES) {
    if (prefixMatch(name, official)) return official;
  }
  for (const [trade, official] of Object.entries(TRADE_SYNONYMS)) {
    if (prefixMatch(name, trade) || normalizeDrugName(trade) === n) return official;
  }
  return null;
}

export function isApprovedDrug(name: string): boolean {
  return officialDrugName(name) != null;
}

/** Имя для записи: официальное, если есть, иначе как введено. */
export function displayDrugName(name: string): string {
  return officialDrugName(name) ?? name.trim();
}

export function isOffFormulary(name: string): boolean {
  return !isApprovedDrug(name);
}

/** Подпись в списке, сводке и PDF. Старое событие без флага — только имя. */
export function labeledDrugName(name: string, offFormulary?: boolean | null): string {
  return offFormulary ? `${name} (${OFF_FORMULARY_LABEL})` : name;
}

/** Совпадает ли позиция каталога устройства с утверждённым названием (для подхвата id, не для членства). */
export function catalogMatchesOfficial(catalogName: string, official: string): boolean {
  if (prefixMatch(catalogName, official)) return true;
  const o = normalizeDrugName(official);
  for (const [trade, off] of Object.entries(TRADE_SYNONYMS)) {
    if (normalizeDrugName(off) === o && prefixMatch(catalogName, trade)) return true;
  }
  return false;
}
