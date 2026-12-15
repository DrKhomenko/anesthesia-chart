// Диагноз и анализы из связанного листа ОРИТ — только чтение в наркозной карте. Чистая логика, без сети и базы.
// Источник: строки сервера ОРИТ (/sync/pull), которые наркозная карта уже читает для запросов «Анестезия»:
//   days  — сутки листа ОРИТ: problems («Проблемы», в печати ОРИТ — «диагноз»), chronic («Хронические проблемы»);
//   events kind:'lab' — клетка «Анализы»: value (текст) и labs (панели с бланка анализатора: код, значение, единицы, референс, метка — как напечатано).
// Своих норм и порогов здесь нет.
import type { IcuLink } from './icuLink';

export interface IcuLabItem { code: string; value: string; unit: string; ref: string; flag: string; error: boolean }
export interface IcuLabPanel { analyzer: string; analyzerLabel: string; takenAt: string; items: IcuLabItem[] }
export interface IcuLabEntry { at: string; dayDate: string; text: string; panels: IcuLabPanel[] }
export interface IcuClinical {
  dayId: string;
  /** Нашлись ли сутки листа ОРИТ на сервере. */
  found: boolean;
  /** «Проблемы» листа ОРИТ (диагноз). */
  problems: string;
  /** «Хронические проблемы» листа ОРИТ. */
  chronic: string;
  labs: IcuLabEntry[];
  /** Когда получено с сервера (ISO). */
  fetchedAt: string;
}

export interface IcuRowLike { tbl?: string; id?: string; data?: unknown }

const ANALYZER_RU: Record<string, string> = { easyra: 'easy RA', hema: 'Гематология', drichem: 'Dri-Chem', other: 'Анализы' };
export const icuAnalyzerLabel = (a: string): string => ANALYZER_RU[a] ?? 'Анализы';

const str = (x: unknown, max = 2000): string => (typeof x === 'string' ? x.trim().slice(0, max) : typeof x === 'number' ? String(x) : '');
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});

function panel(p: unknown): IcuLabPanel | null {
  const o = obj(p);
  const items = Array.isArray(o.items) ? o.items : [];
  const out: IcuLabItem[] = items.map(i => { const it = obj(i); return { code: str(it.code, 40), value: str(it.value, 40), unit: str(it.unit, 30), ref: str(it.ref, 40), flag: str(it.flag, 10), error: it.error === true }; })
    .filter(i => i.code || i.value);
  if (!out.length) return null;
  const analyzer = str(o.analyzer, 20);
  return { analyzer, analyzerLabel: icuAnalyzerLabel(analyzer), takenAt: str(o.takenAt, 30), items: out };
}

/**
 * Собрать диагноз и анализы для связанной карты.
 * Диагноз — из суток связи (link.dayId).
 * Анализы — из всех суток этого пациента с датой не позже суток связи (анализы прошлых суток стационара тоже нужны перед наркозом);
 * в каждой клетке (сутки + час) берётся последняя запись, очищенные (status 'void') не показываются.
 */
export function icuClinicalFromRows(rows: IcuRowLike[], link: Pick<IcuLink, 'dayId' | 'patientId' | 'dayDate'>, fetchedAt = new Date().toISOString()): IcuClinical {
  const days = new Map<string, Record<string, unknown>>();
  for (const r of rows) if (r?.tbl === 'days') { const d = obj(r.data); const id = str(d.id) || str(r.id); if (id) days.set(id, d); }
  const linked = days.get(link.dayId);
  const patientId = link.patientId || str(linked?.patientId);
  const dayIds = new Set<string>([link.dayId]);
  for (const [id, d] of days) {
    if (!patientId || str(d.patientId) !== patientId) continue;
    const date = str(d.date, 10);
    if (!link.dayDate || !date || date <= link.dayDate) dayIds.add(id);
  }
  const latest = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    if (r?.tbl !== 'events') continue;
    const e = obj(r.data);
    if (e.kind !== 'lab') continue;
    const dayId = str(e.patientDayId);
    if (!dayIds.has(dayId)) continue;
    const k = dayId + '|' + String(e.slot ?? '') + '|' + String(e.rowId ?? 'labs');
    const cur = latest.get(k);
    if (!cur || str(e.createdAt) >= str(cur.createdAt)) latest.set(k, e);
  }
  const labs: IcuLabEntry[] = [...latest.values()]
    .filter(e => e.status !== 'void')
    .map(e => {
      const panels = (Array.isArray(e.labs) ? e.labs : []).map(panel).filter((p): p is IcuLabPanel => !!p);
      const dayId = str(e.patientDayId);
      return { at: str(e.time, 40), dayDate: str(days.get(dayId)?.date, 10), text: str(e.value), panels };
    })
    .filter(l => l.panels.length > 0 || l.text)
    .sort((a, b) => a.at.localeCompare(b.at));
  return { dayId: link.dayId, found: !!linked, problems: str(linked?.problems), chronic: str(linked?.chronic), labs, fetchedAt };
}

/** Что показать в поле «Диагноз»: из ОРИТ, если связь есть и в ОРИТ диагноз записан; иначе — как введено в карте. Ручной текст не стирается. */
export function diagnosisView(manual: string, icu: IcuClinical | null | undefined, linked: boolean): { fromIcu: boolean; text: string; manualKept: string } {
  const m = (manual ?? '').trim();
  if (linked && icu?.found && icu.problems) {
    return { fromIcu: true, text: icu.problems, manualKept: m && m !== icu.problems ? m : '' };
  }
  return { fromIcu: false, text: m, manualKept: '' };
}

export const hasIcuLabs = (icu: IcuClinical | null | undefined): boolean => !!icu && icu.labs.length > 0;

/** Время анализа для подписи: «15.12 13:10». */
export function icuLabWhen(l: IcuLabEntry): string {
  const t = new Date(l.at);
  const hm = Number.isFinite(t.getTime()) ? t.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(l.dayDate) ? l.dayDate.slice(8) + '.' + l.dayDate.slice(5, 7) : '';
  return [d, hm].filter(Boolean).join(' ');
}
