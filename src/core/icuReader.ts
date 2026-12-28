// Единая карта пациента: справочник пациентов ОРИТ и их анализы для наркозной карты. Только чтение строк сервера ОРИТ
// (/sync/pull: patients, days, events) — сервер и ОРИТ не меняются. Чистая логика, без сети и базы.
// Значения, единицы, референс и метки анализов — как записаны в ОРИТ (с бланка). Своих норм здесь нет.
import type { CaseRec } from '../db/db';
import type { Species } from './logic';

export interface IcuRowLike { tbl?: string; id?: string; data?: unknown }

export interface IcuPatientCard {
  patientId: string;
  code: string;
  name: string;
  /** Вид как записан в ОРИТ («Собака», «Кошка»). */
  species: string;
  ownerName: string;
  birthDate: string;
  /** Возраст на дату последних суток (или на сегодня), как в листе ОРИТ. */
  age: string;
  allergies: string;
  chronic: string;
  problems: string;
  weightKg: string;
  weightAt: string;
  dayId: string;
  dayDate: string;
  /** Пациент выписан/переведён (исход на последних сутках). */
  closed: boolean;
}

export interface IcuLabItem { code: string; value: string; unit: string; ref: string; flag: string; error: boolean }
export interface IcuLabPanel { kind: string; label: string; title: string; takenAt: string; text: string; items: IcuLabItem[] }
export interface IcuLabRecord { at: string; dayDate: string; text: string; panels: IcuLabPanel[] }
export interface IcuKeyMetric { key: string; label: string; value: string; unit: string; arrow: '↑' | '↓' | ''; at: string }
/** Снимок анализов ОРИТ, сохранённый в карте: завершённая карта показывает его, а не текущие данные ОРИТ. */
export interface IcuLabsSnapshot { patientId: string; fetchedAt: string; labs: IcuLabRecord[] }

const str = (x: unknown, max = 2000): string => (typeof x === 'string' ? x.trim().slice(0, max) : typeof x === 'number' && Number.isFinite(x) ? String(x) : '');
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

export const speciesFromIcu = (s: string): Species | null => { const t = norm(s); return /^(собак|пес|щен|dog)/.test(t) ? 'dog' : /^(кош|кот|cat)/.test(t) ? 'cat' : null; };

// ---------- возраст (как в листе ОРИТ, core/age.ts) ----------
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const parseDay = (s: string) => { const m = s.match(DAY_RE); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; };
function ageFromBirth(birth: string, on: string) {
  const b = parseDay(birth), o = parseDay(on); if (!b || !o) return null;
  let y = o.y - b.y, m = o.m - b.m, d = o.d - b.d;
  if (d < 0) { m--; d += new Date(o.m === 1 ? o.y - 1 : o.y, o.m === 1 ? 12 : o.m - 1, 0).getDate(); }
  if (m < 0) { y--; m += 12; }
  return y < 0 ? null : { y, m, d };
}
const monthsText = (t: number) => { const y = Math.floor(t / 12), m = t % 12; return y >= 1 ? (m ? `${y} г. ${m} мес.` : `${y} г.`) : `${m} мес.`; };
export function icuAgeText(p: Record<string, unknown>, onDate: string): string {
  const a = ageFromBirth(str(p.birthDate), onDate);
  if (a) { if (a.y >= 1) return a.m ? `${a.y} г. ${a.m} мес.` : `${a.y} г.`; if (a.m >= 1) return `${a.m} мес.`; return `${a.d} дн.`; }
  const y = Number(str(p.ageYears).replace(',', '.')) || 0, mo = Number(str(p.ageMonths).replace(',', '.')) || 0;
  if (!y && !mo) return '';
  let total = Math.floor(y) * 12 + Math.floor(mo);
  const f = parseDay(str(p.ageAsOf)), o = parseDay(onDate);
  if (f && o) { const el = (o.y - f.y) * 12 + (o.m - f.m) - (o.d < f.d ? 1 : 0); if (el > 0) total += el; }
  return total > 0 ? `≈ ${monthsText(total)}` : '';
}

const todayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

interface Idx { patients: Map<string, Record<string, unknown>>; days: Map<string, Record<string, unknown>>; events: Record<string, unknown>[] }
function indexRows(rows: readonly IcuRowLike[]): Idx {
  const patients = new Map<string, Record<string, unknown>>(), days = new Map<string, Record<string, unknown>>(), events: Record<string, unknown>[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const d = obj(r.data); const id = str(d.id) || str(r.id);
    if (r.tbl === 'patients' && id) patients.set(id, d);
    else if (r.tbl === 'days' && id) days.set(id, d);
    else if (r.tbl === 'events') events.push(d);
  }
  return { patients, days, events };
}

const isWeight = (e: Record<string, unknown>) => e.kind === 'weight' || (e.kind === 'mon' && e.rowId === 'weight');
const weightText = (v: unknown): string => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? String(v) : '';
  if (typeof v === 'string') { const t = v.trim().replace(',', '.'); const n = Number(t); return t && Number.isFinite(n) && n > 0 ? t : ''; }
  if (v && typeof v === 'object') return weightText((v as Record<string, unknown>).value ?? (v as Record<string, unknown>).v);
  return '';
};

/** Справочник пациентов ОРИТ: не скрытые дубли, свежие сверху (по дате последних суток). */
export function icuPatientsFromRows(rows: readonly IcuRowLike[], today = todayKey()): IcuPatientCard[] {
  const { patients, days, events } = indexRows(rows);
  const daysByPatient = new Map<string, { id: string; d: Record<string, unknown> }[]>();
  for (const [id, d] of days) {
    if (d.archivedAt) continue;
    const pid = str(d.patientId); if (!pid) continue;
    const list = daysByPatient.get(pid) ?? []; list.push({ id, d }); daysByPatient.set(pid, list);
  }
  // Вес: в каждой клетке (сутки + строка + час) действует последняя запись; очищенная (void) клетку обнуляет.
  const cell = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    if (!isWeight(e)) continue;
    const k = `${str(e.patientDayId)}|${str(e.rowId)}|${String(e.slot ?? '')}`;
    const cur = cell.get(k);
    if (!cur || str(e.createdAt) >= str(cur.createdAt)) cell.set(k, e);
  }
  const out: IcuPatientCard[] = [];
  for (const [pid, p] of patients) {
    if (p.archivedAt) continue;
    const pd = (daysByPatient.get(pid) ?? []).sort((a, b) => str(a.d.date).localeCompare(str(b.d.date)) || str(a.d.createdAt).localeCompare(str(b.d.createdAt)));
    const last = pd[pd.length - 1];
    const dayIds = new Set(pd.map(x => x.id));
    const w = [...cell.values()].filter(e => dayIds.has(str(e.patientDayId)) && e.status !== 'void' && weightText(e.value))
      .sort((a, b) => (str(a.time) || str(a.createdAt)).localeCompare(str(b.time) || str(b.createdAt)) || str(a.createdAt).localeCompare(str(b.createdAt))).pop();
    // Аллергии и хронические копируются в следующие сутки: берём с последних суток, где они записаны.
    const lastWith = (k: 'allergies' | 'chronic') => { for (let i = pd.length - 1; i >= 0; i--) { const v = str(pd[i].d[k]); if (v) return v; } return ''; };
    const dayDate = str(last?.d.date, 10);
    out.push({
      patientId: pid, code: str(p.code, 60), name: str(p.name, 200), species: str(p.species, 40), ownerName: str(p.ownerName, 200),
      birthDate: str(p.birthDate, 10), age: icuAgeText(p, dayDate || today),
      allergies: lastWith('allergies'), chronic: lastWith('chronic'),
      // «Проблемы» (диагноз) переносятся в следующие сутки, но на новых сутках могут быть пустыми: берём последние сутки, где они записаны.
      problems: (() => { for (let i = pd.length - 1; i >= 0; i--) { const v = str(pd[i].d.problems); if (v) return v; } return ''; })(),
      weightKg: w ? weightText(w.value) : '', weightAt: w ? str(w.time, 40) || str(w.createdAt, 40) : '',
      dayId: last?.id ?? '', dayDate, closed: !!last?.d.closedAt,
    });
  }
  return out.sort((a, b) => Number(a.closed) - Number(b.closed) || b.dayDate.localeCompare(a.dayDate) || a.name.localeCompare(b.name, 'ru'));
}

/** Поиск по кличке, коду E-note и владельцу. */
export function filterIcuPatients(list: readonly IcuPatientCard[], q: string): IcuPatientCard[] {
  const t = norm(q); if (!t) return [...list];
  return list.filter(p => [p.name, p.code, p.ownerName].some(s => norm(s).includes(t)));
}

/** Пациент ОРИТ для карты: по id пациента ОРИТ, иначе по коду E-note (только если код один на одного пациента). */
export function matchIcuPatient(list: readonly IcuPatientCard[], by: { patientId?: string; code?: string }): IcuPatientCard | null {
  if (by.patientId) { const p = list.find(x => x.patientId === by.patientId); if (p) return p; }
  const code = norm(by.code ?? ''); if (!code) return null;
  const hits = list.filter(x => norm(x.code) === code);
  return hits.length === 1 ? hits[0] : null;
}

export const linkedIcuPatientId = (c: Pick<CaseRec, 'icuLink' | 'icuPatientId'>): string => c.icuPatientId || c.icuLink?.patientId || '';

// ---------- анализы ----------
const KIND_RU: Record<string, string> = { oak: 'ОАК', biochem: 'БХ', urine: 'ОАМ', pcr: 'ПЦР', fluoro: 'Флуоро', external: 'Сторонняя' };
function kindOf(p: Record<string, unknown>, items: IcuLabItem[]): string {
  const k = str(p.kind, 20); if (k && KIND_RU[k]) return k;
  const a = str(p.analyzer, 20);
  if (a === 'hema') return 'oak';
  if (a === 'easyra' || a === 'drichem') return 'biochem';
  const codes = items.map(i => i.code.toUpperCase());
  if (codes.some(c => c === 'WBC' || c === 'RBC' || c === 'HGB' || c === 'PLT')) return 'oak';
  if (codes.some(c => c === 'CREA' || c === 'UREA' || c === 'BUN' || c === 'ALT' || c === 'ICA')) return 'biochem';
  return 'external';
}
function panel(p: unknown): IcuLabPanel | null {
  const o = obj(p);
  const items: IcuLabItem[] = (Array.isArray(o.items) ? o.items : []).map(i => { const it = obj(i); return { code: str(it.code, 40), value: str(it.value, 40), unit: str(it.unit, 30), ref: str(it.ref, 40), flag: str(it.flag, 10), error: it.error === true }; })
    .filter(i => i.code || i.value);
  const note = [str(o.note), o.pending === true ? 'ожидается' : ''].filter(Boolean).join(' · ');
  if (!items.length && !note && !str(o.title)) return null;
  const kind = kindOf(o, items);
  return { kind, label: KIND_RU[kind], title: str(o.title, 200), takenAt: str(o.takenAt, 30), text: note, items };
}

/** Все анализы пациента (все его сутки), новые сверху. В каждой клетке — последняя запись; очищенные (void) не показываются. */
export function icuLabsFromRows(rows: readonly IcuRowLike[], patientId: string): IcuLabRecord[] {
  if (!patientId) return [];
  const { days, events } = indexRows(rows);
  const dayIds = new Map<string, string>();
  for (const [id, d] of days) if (str(d.patientId) === patientId && !d.archivedAt) dayIds.set(id, str(d.date, 10));
  const latest = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    if (e.kind !== 'lab') continue;
    const dayId = str(e.patientDayId); if (!dayIds.has(dayId)) continue;
    const k = `${dayId}|${String(e.slot ?? '')}|${String(e.rowId ?? 'labs')}`;
    const cur = latest.get(k);
    if (!cur || str(e.createdAt) >= str(cur.createdAt)) latest.set(k, e);
  }
  return [...latest.values()].filter(e => e.status !== 'void').map(e => ({
    at: str(e.time, 40), dayDate: dayIds.get(str(e.patientDayId)) ?? '', text: str(e.value),
    panels: (Array.isArray(e.labs) ? e.labs : []).map(panel).filter((p): p is IcuLabPanel => !!p),
  })).filter(l => l.panels.length > 0 || l.text)
    .sort((a, b) => labTimeMs(b) - labTimeMs(a));
}

/** Время забора: с бланка панели (местное «ГГГГ-ММ-ДДTЧЧ:ММ»), иначе время записи в листе. */
function recordMs(l: IcuLabRecord): number {
  const t = l.panels.map(p => p.takenAt).filter(Boolean).sort()[0] || l.at;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : NaN;
}
const labTimeMs = (l: IcuLabRecord) => { const m = recordMs(l); return Number.isFinite(m) ? m : -Infinity; };

export function labWhen(l: IcuLabRecord): string {
  const t = l.panels.map(p => p.takenAt).filter(Boolean).sort()[0] || l.at;
  const d = new Date(t);
  if (!Number.isFinite(d.getTime())) return /^\d{4}-\d{2}-\d{2}$/.test(l.dayDate) ? l.dayDate.slice(8) + '.' + l.dayDate.slice(5, 7) : '';
  const p = (n: number) => String(n).padStart(2, '0');
  const hasTime = /T\d{2}:\d{2}/.test(t);
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}${hasTime ? ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) : ''}`;
}

export const stale24h = (l: IcuLabRecord, now = Date.now()): boolean => { const m = recordMs(l); return Number.isFinite(m) && now - m > 24 * 3600_000; };

const KEYS: { key: string; label: string; codes: string[] }[] = [
  { key: 'HCT', label: 'HCT', codes: ['HCT'] }, { key: 'HGB', label: 'HGB', codes: ['HGB'] }, { key: 'PLT', label: 'PLT', codes: ['PLT'] },
  { key: 'WBC', label: 'WBC', codes: ['WBC'] }, { key: 'ALB', label: 'ALB', codes: ['ALB', 'ALB-PS'] }, { key: 'TP', label: 'TP', codes: ['TP', 'TP-PS'] },
  { key: 'CREA', label: 'CREA', codes: ['CREA', 'CRE', 'CREA-PS'] }, { key: 'UREA', label: 'UREA', codes: ['UREA', 'BUN', 'BUN-PS'] },
  { key: 'GLU', label: 'GLU', codes: ['GLU', 'GLU-PS'] }, { key: 'ALT', label: 'ALT', codes: ['ALT', 'ALT-PS'] }, { key: 'ALP', label: 'ALP', codes: ['ALP', 'ALKP', 'ALP-PS'] },
  { key: 'K', label: 'K', codes: ['K'] }, { key: 'NA', label: 'Na', codes: ['NA'] }, { key: 'ICA', label: 'iCa', codes: ['ICA', 'CA', 'CA-PS'] },
  { key: 'LAC', label: 'LAC', codes: ['LAC'] },
];
const NUM = '[<>]?\\d+(?:[.,]\\d+)?';
const REF_RE = new RegExp(`(${NUM})\\s*(?:-|–|—|~)\\s*(${NUM})`);
const numOf = (s: string) => Number(s.replace(/^[<>]/, '').replace(',', '.'));

/** ↑/↓: метка с бланка (H/L/↑/↓), иначе сравнение с референсом бланка. Нет ни того, ни другого — без стрелки. */
export function labArrow(it: Pick<IcuLabItem, 'value' | 'ref' | 'flag'>): '↑' | '↓' | '' {
  const f = it.flag.trim().toUpperCase();
  if (/^(H|HH|HI|HIGH|↑)$/.test(f)) return '↑';
  if (/^(L|LL|LO|LOW|↓)$/.test(f)) return '↓';
  const m = REF_RE.exec(it.ref);
  if (!m || !/^\d/.test(it.value.trim())) return '';
  const v = numOf(it.value), lo = numOf(m[1]), hi = numOf(m[2]);
  if (![v, lo, hi].every(Number.isFinite)) return '';
  return v > hi ? '↑' : v < lo ? '↓' : '';
}

/** Ключевые предоперационные показатели: для каждого — самое свежее значение среди анализов (анализы уже новые сверху). */
export function keyPreopMetrics(labs: readonly IcuLabRecord[]): IcuKeyMetric[] {
  const out: IcuKeyMetric[] = [];
  for (const k of KEYS) {
    for (const l of labs) {
      let hit: IcuLabItem | undefined;
      for (const code of k.codes) { hit = l.panels.flatMap(p => p.items).find(i => i.code.trim().toUpperCase() === code && !i.error && i.value); if (hit) break; }
      if (hit) { out.push({ key: k.key, label: k.key === 'ICA' && hit.code.trim().toUpperCase().startsWith('CA') ? 'Ca' : k.label, value: hit.value, unit: hit.unit, arrow: labArrow(hit), at: labWhen(l) }); break; }
    }
  }
  return out;
}

// ---------- запись в карту ----------
export const caseFrozen = (c: Pick<CaseRec, 'stage' | 'isLocked'>): boolean => c.isLocked || c.stage === 'closed';

const blank = (v: unknown) => v == null || String(v).trim() === '';

/**
 * Данные пациента ОРИТ → шапка карты. mode 'fill' — только пустые поля (ручной ввод не трогаем);
 * 'refresh' — явное «Обновить из ОРИТ»: непустые значения ОРИТ заменяют поля карты. Пустое в ОРИТ никогда не стирает поле.
 * Завершённая/закрытая карта не меняется никогда. ASA из ОРИТ не берётся.
 */
export function applyIcuPatient(c: CaseRec, p: IcuPatientCard, mode: 'fill' | 'refresh'): Partial<CaseRec> {
  if (caseFrozen(c)) return {};
  const patch: Partial<CaseRec> = {};
  const put = <K extends keyof CaseRec>(k: K, v: CaseRec[K] | '' | null) => {
    if (blank(v) || c[k] === v) return;
    if (mode === 'fill' && !blank(c[k])) return;
    (patch as Record<string, unknown>)[k] = v;
  };
  put('patientName', p.name);
  put('ownerName', p.ownerName);
  put('ageText', p.age);
  put('allergiesNotes', p.allergies);
  put('diagnosis', p.problems);
  const sp = speciesFromIcu(p.species);
  if (sp && sp !== c.species && (mode === 'refresh' || blank(c.patientName))) patch.species = sp;
  if (p.weightKg && p.weightKg !== c.weightKg && (mode === 'refresh' || blank(c.weightKg))) { patch.weightKg = p.weightKg; patch.weightConfirmedAt = null; }
  if (c.icuPatientId !== p.patientId) patch.icuPatientId = p.patientId;
  // Другой пациент — прежний снимок анализов к нему не относится.
  if (linkedIcuPatientId(c) && linkedIcuPatientId(c) !== p.patientId && c.icuLabsSnapshot) patch.icuLabsSnapshot = undefined;
  if (linkedIcuPatientId(c) && linkedIcuPatientId(c) !== p.patientId && c.icuExamSnapshot) patch.icuExamSnapshot = undefined;
  return patch;
}

/** Можно ли сохранить снимок анализов: только в незавершённую карту и только если он изменился. */
export function snapshotPatch(c: Pick<CaseRec, 'stage' | 'isLocked' | 'icuLabsSnapshot'>, patientId: string, labs: IcuLabRecord[], now = new Date().toISOString()): Partial<CaseRec> | null {
  if (caseFrozen(c) || !patientId) return null;
  const prev = c.icuLabsSnapshot;
  if (prev && prev.patientId === patientId && JSON.stringify(prev.labs) === JSON.stringify(labs)) return null;
  return { icuLabsSnapshot: { patientId, fetchedAt: now, labs } };
}

/** Какие анализы показать: в завершённой карте — только снимок; в активной — снимок, а если его нет — текущие данные ОРИТ. */
export function labsForCase(c: Pick<CaseRec, 'stage' | 'isLocked' | 'icuLabsSnapshot' | 'icuPatientId' | 'icuLink'>, live: IcuLabRecord[] | null): IcuLabRecord[] {
  // Снимок другого пациента (после смены пациента) не показываем.
  if (c.icuLabsSnapshot && (!linkedIcuPatientId(c) || c.icuLabsSnapshot.patientId === linkedIcuPatientId(c))) return c.icuLabsSnapshot.labs;
  return caseFrozen(c) ? [] : live ?? [];
}

/** В ОРИТ появились другие анализы, чем в снимке карты. */
export const icuLabsChanged = (c: Pick<CaseRec, 'icuLabsSnapshot'>, live: IcuLabRecord[] | null): boolean =>
  !!live && !!c.icuLabsSnapshot && JSON.stringify(live) !== JSON.stringify(c.icuLabsSnapshot.labs);

// ---------- последние физикальные показатели (мониторинг ОРИТ) ----------
/** Один показатель последнего осмотра в ОРИТ. at — время замера (начало клетки часа листа ОРИТ), ISO. */
export interface IcuExamItem { key: string; label: string; value: string; unit: string; at: string }
/** Снимок последних физикальных из ОРИТ, сохранённый в карте (завершённая карта показывает только его). */
export interface IcuExamSnapshot { patientId: string; fetchedAt: string; items: IcuExamItem[] }

const EXAM_ROWS: { key: string; label: string; unit: string }[] = [
  { key: 'temp', label: 'T°', unit: '°C' }, { key: 'pulse', label: 'ЧСС', unit: '/мин' }, { key: 'rr', label: 'ЧДД', unit: '/мин' },
  { key: 'bp', label: 'АД', unit: 'мм рт. ст.' }, { key: 'mucosa', label: 'Слизистые/СНК', unit: '' }, { key: 'glucose', label: 'Глюкоза', unit: 'ммоль/л' },
];

/** Начало клетки часа листа ОРИТ: сутки начинаются в 12:00 (местное время), клетка 0 = 12:00. */
function slotIso(dayDate: string, slot: unknown): string {
  const d = parseDay(dayDate); const s = Number(slot);
  if (!d || !Number.isInteger(s) || s < 0 || s > 23) return '';
  return new Date(d.y, d.m - 1, d.d, 12 + s, 0, 0, 0).toISOString();
}

const bpText = (v: unknown): string => {
  if (typeof v === 'string') return v.trim();
  const o = obj(v);
  const sys = str(o.sys, 10), dia = str(o.dia, 10), map = str(o.map, 10);
  const sd = sys && dia ? `${sys}/${dia}` : sys || dia;
  return [sd, map ? `МАД ${map}` : ''].filter(Boolean).join(' · ');
};
const monText = (rowId: string, v: unknown): string => rowId === 'bp' ? bpText(v) : typeof v === 'string' ? v.trim().slice(0, 200) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';

/**
 * Последние физикальные показатели пациента из мониторинга ОРИТ (events kind 'mon').
 * В каждой клетке (сутки + строка + час) действует последняя запись; очищенная (void) клетку обнуляет.
 * Для каждой строки — самое позднее по времени замера непустое значение. SpO₂ в листе ОРИТ не ведётся.
 */
export function icuExamFromRows(rows: readonly IcuRowLike[], patientId: string): IcuExamItem[] {
  if (!patientId) return [];
  const { days, events } = indexRows(rows);
  const dayDate = new Map<string, string>();
  for (const [id, d] of days) if (str(d.patientId) === patientId && !d.archivedAt) dayDate.set(id, str(d.date, 10));
  const cell = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    if (e.kind !== 'mon') continue;
    const dayId = str(e.patientDayId); if (!dayDate.has(dayId)) continue;
    const k = `${dayId}|${str(e.rowId)}|${String(e.slot ?? '')}`;
    const cur = cell.get(k);
    if (!cur || str(e.createdAt) >= str(cur.createdAt)) cell.set(k, e);
  }
  const out: IcuExamItem[] = [];
  for (const r of EXAM_ROWS) {
    let best: { at: string; value: string } | null = null;
    for (const e of cell.values()) {
      if (str(e.rowId) !== r.key || e.status === 'void') continue;
      const value = monText(r.key, e.value); if (!value) continue;
      const at = slotIso(dayDate.get(str(e.patientDayId)) ?? '', e.slot) || str(e.time, 40);
      if (!at || !Number.isFinite(Date.parse(at))) continue;
      if (!best || Date.parse(at) > Date.parse(best.at)) best = { at, value };
    }
    if (best) out.push({ key: r.key, label: r.label, value: best.value, unit: r.unit, at: best.at });
  }
  return out;
}

/** Время замера: «28.12 13:00». */
export function examWhen(at: string): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const examStale24h = (at: string, now = Date.now()): boolean => { const m = Date.parse(at); return Number.isFinite(m) && now - m > 24 * 3600_000; };

/** Снимок физикальных: только в незавершённую карту и только если изменился. */
export function examSnapshotPatch(c: Pick<CaseRec, 'stage' | 'isLocked'> & { icuExamSnapshot?: IcuExamSnapshot }, patientId: string, items: IcuExamItem[], now = new Date().toISOString()): { icuExamSnapshot: IcuExamSnapshot } | null {
  if (caseFrozen(c) || !patientId) return null;
  const prev = c.icuExamSnapshot;
  if (prev && prev.patientId === patientId && JSON.stringify(prev.items) === JSON.stringify(items)) return null;
  return { icuExamSnapshot: { patientId, fetchedAt: now, items } };
}

/** Что показать: снимок этого пациента; в активной карте без снимка — текущие данные ОРИТ; в завершённой без снимка — ничего. */
export function examForCase(c: Pick<CaseRec, 'stage' | 'isLocked' | 'icuPatientId' | 'icuLink'> & { icuExamSnapshot?: IcuExamSnapshot }, live: IcuExamItem[] | null): IcuExamItem[] {
  const s = c.icuExamSnapshot;
  if (s && (!linkedIcuPatientId(c) || s.patientId === linkedIcuPatientId(c))) return s.items;
  return caseFrozen(c) ? [] : live ?? [];
}
