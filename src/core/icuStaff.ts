// Справочник сотрудников ОРИТ (refSets kind 'staff') в наркозной карте. Только чтение: в ОРИТ ничего не записывается.
import type { IcuRowLike } from './icuReader';

export interface IcuStaff { fullName: string; initials: string; role: string }

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/** Активные сотрудники последней версии списка ОРИТ; пусто — списка нет. Архивные не предлагаются. */
export function icuStaffFromRows(rows: readonly IcuRowLike[] | null | undefined): IcuStaff[] {
  let best: { version: number; createdAt: string; items: unknown[] } | null = null;
  for (const r of rows ?? []) {
    if (r?.tbl !== 'refSets') continue;
    const d = obj(r.data);
    if (d.kind !== 'staff' || !Array.isArray(d.items)) continue;
    const version = Number(d.version) || 0, createdAt = str(d.createdAt);
    if (!best || version > best.version || (version === best.version && createdAt > best.createdAt)) best = { version, createdAt, items: d.items };
  }
  return (best?.items ?? []).map(obj).filter(o => o.archived !== true && str(o.initials))
    .map(o => ({ fullName: str(o.fullName), initials: str(o.initials).toUpperCase(), role: str(o.role) }));
}
