// Какой газ спрашивать в поддержании: выбранный на индукции, иначе настройка клиники.
export type GasId = 'sevo' | 'iso';
/** Выбор в новой записи: ингаляционный газ или явно «Без газа» (ТВВА, седация). */
export type GasChoice = GasId | 'none';
export type DefaultGasSetting = GasId | 'ask';

export const GAS_RU: Record<GasId, string> = { sevo: 'Sevo', iso: 'Iso' };
export const GAS_FIELD: Record<GasId, 'sevoPct' | 'isoPct'> = { sevo: 'sevoPct', iso: 'isoPct' };
export const FIELD_TO_GAS: Record<string, GasId> = { sevoPct: 'sevo', isoPct: 'iso' };

export function normalizeDefaultGas(v: unknown): DefaultGasSetting {
  return v === 'sevo' || v === 'iso' || v === 'ask' ? v : 'ask';
}

export function gasFromInduction(v: unknown): GasId | null {
  return v === 'sevo' || v === 'iso' ? v : null;
}

/**
 * Порядок: смена газа в карте (переключатель) → газ индукции → настройка клиники.
 * null значит «спросить один раз», не оба поля каждый раз.
 */
export function resolveCaseGas(opts: {
  maintenanceGas?: string | null;
  inductionGas?: string | null;
  defaultGas?: unknown;
}): GasChoice | null {
  if (opts.maintenanceGas === 'none') return 'none';
  const over = gasFromInduction(opts.maintenanceGas);
  if (over) return over;
  const ind = gasFromInduction(opts.inductionGas);
  if (ind) return ind;
  const def = normalizeDefaultGas(opts.defaultGas);
  return def === 'ask' ? null : def;
}

export function otherGas(g: GasId): GasId { return g === 'sevo' ? 'iso' : 'sevo'; }

/** Подпись ячейки таблицы/PDF: «Sevo 2,2», при двух газах в старой записи — оба. */
export function formatTickGas(tick: { gas?: GasChoice; sevoPct?: number | null; isoPct?: number | null }, fmt: (n: number, d?: number) => string): string {
  if (tick.gas === 'none') return 'без газа';
  const parts: string[] = [];
  if (tick.sevoPct != null) parts.push(`Sevo ${fmt(tick.sevoPct, 1)}`);
  if (tick.isoPct != null) parts.push(`Iso ${fmt(tick.isoPct, 1)}`);
  return parts.length ? parts.join(' / ') : '—';
}

/** Колонка «Газ»: если во всех живых записях только один газ (или записей нет) — его имя, иначе «Газ». */
export function gasColumnLabel(ticks: { gas?: GasChoice; sevoPct?: number | null; isoPct?: number | null }[], preferred: GasChoice | null): string {
  const hasS = ticks.some(t => t.gas !== 'none' && t.sevoPct != null);
  const hasI = ticks.some(t => t.gas !== 'none' && t.isoPct != null);
  const hasNone = ticks.some(t => t.gas === 'none');
  if (hasNone) return hasS || hasI ? 'Газ' : 'Без газа';
  if (preferred === 'none') return hasS ? 'Sevo' : hasI ? 'Iso' : 'Без газа';
  if (hasS && hasI) return 'Газ';
  if (hasS) return 'Sevo';
  if (hasI) return 'Iso';
  return preferred ? GAS_RU[preferred] : 'Газ';
}

type GasData = { id?: string; gas?: GasChoice; sevoPct?: number | null; isoPct?: number | null };

function gasDescription(v: GasData): { text: string; count: number } {
  const parts: string[] = [];
  if (v.sevoPct != null) parts.push('Sevo ' + String(v.sevoPct).replace('.', ',') + '%');
  if (v.isoPct != null) parts.push('Iso ' + String(v.isoPct).replace('.', ',') + '%');
  if (!parts.length && (v.gas === 'sevo' || v.gas === 'iso')) parts.push(GAS_RU[v.gas]);
  return { text: parts.join(' и '), count: parts.length };
}

/** Замена газа на «без газа» или обратно в той же минуте требует решения врача. */
export function gasConflict(existing: GasData | undefined, patch: GasData): { message: string; key: string } | null {
  if (!existing) return null;
  let message: string | null = null;
  if (patch.gas === 'none' && existing.gas !== 'none') {
    const old = gasDescription(existing);
    if (old.count) message = 'В эту минуту уже ' + (old.count > 1 ? 'записаны ' : 'записан ') + old.text + '. Заменить на «без газа»?';
  } else if (existing.gas === 'none' && patch.gas !== 'none') {
    const next = gasDescription(patch);
    if (next.count) message = 'В эту минуту уже записано «без газа». Заменить на ' + next.text + '?';
  }
  if (!message) return null;
  return { message, key: JSON.stringify([existing.id, existing.gas ?? null, existing.sevoPct ?? null, existing.isoPct ?? null,
    patch.gas ?? null, patch.sevoPct ?? null, patch.isoPct ?? null]) };
}
