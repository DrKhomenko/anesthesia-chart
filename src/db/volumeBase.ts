import type { DrugAdmin } from './db';

export interface VolumeBase { version: number; updatedAt: string; volumeMl: number | null }
export interface VolumeDraft { t: number; fields: Record<string, string>; checks: Record<string, boolean>; chips: string[]; base?: VolumeBase }
export const VOLUME_DRAFT_PREFIX = 'anes.draft.manual-volume:';

export const baseOf = (a: DrugAdmin): VolumeBase => ({ version: a.version, updatedAt: a.updatedAt, volumeMl: a.volumeMl ?? null });

export class VolumeConflictError extends Error {
  constructor() { super('Расхождение объёма: выберите значение в строке препарата.'); this.name = 'VolumeConflictError'; }
}

export function sameBase(a: VolumeBase | undefined, b: VolumeBase | undefined): boolean {
  return !!a && !!b && a.version === b.version && a.updatedAt === b.updatedAt && (a.volumeMl ?? null) === (b.volumeMl ?? null);
}

// Последовательные записи одного и того же ручного ввода продвигают исходную версию.
const transitions = new Map<string, { from: VolumeBase; to: VolumeBase }[]>();
export function advanceBase(id: string, base: VolumeBase): VolumeBase {
  const list = transitions.get(id) ?? [];
  let cur = base;
  for (const t of list) if (sameBase(t.from, cur) && !sameBase(t.from, t.to)) cur = t.to;
  return cur;
}
export function noteOwnVolumeWrite(before: DrugAdmin | VolumeBase | undefined, saved: DrugAdmin) {
  if (!before) return;
  const from: VolumeBase = { version: before.version, updatedAt: before.updatedAt, volumeMl: before.volumeMl ?? null };
  const to = baseOf(saved);
  const list = transitions.get(saved.id) ?? [];
  list.push({ from, to });
  transitions.set(saved.id, list.slice(-50));
  try {
    const raw = rawVolumeDraft(saved.id);
    const d = parseVolumeDraft(raw);
    if (d?.base && sameBase(d.base, from)) localStorage.setItem(VOLUME_DRAFT_PREFIX + saved.id, JSON.stringify({ ...d, base: to }));
  } catch { /* исходный черновик остаётся */ }
}

export function rawVolumeDraft(id: string): string | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(VOLUME_DRAFT_PREFIX + id); } catch { return null; }
}

export function parseVolumeDraft(raw: string | null): VolumeDraft | null {
  try {
    const d = raw ? JSON.parse(raw) as VolumeDraft : null;
    return d && typeof d === 'object' ? d : null;
  } catch { return null; }
}

export function sameVolumeDraft(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  const x = parseVolumeDraft(a), y = parseVolumeDraft(b);
  if (!x || !y) return false;
  const { base: _a, ...rx } = x;
  const { base: _b, ...ry } = y;
  return JSON.stringify(rx) === JSON.stringify(ry);
}

/** Любое изменение записи после начала правки требует явного выбора врача. */
export function isVolumeConflict(a: DrugAdmin | undefined, d: VolumeDraft | null): boolean {
  if (!a || !d) return false;
  if ('base' in d) return !d.base || !sameBase(baseOf(a), advanceBase(a.id, d.base));
  // Черновики предыдущей версии приложения не хранили исходную запись.
  return !Number.isFinite(d.t) || !(Date.parse(a.updatedAt) <= d.t);
}

export function volumeDraftIds(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const out: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(VOLUME_DRAFT_PREFIX)) out.push(k.slice(VOLUME_DRAFT_PREFIX.length));
    }
    return out;
  } catch { return []; }
}
