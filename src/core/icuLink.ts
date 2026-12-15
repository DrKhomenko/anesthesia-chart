// Связь наркозной карты с листом ОРИТ (модуль ОРИТ: https://drkhomenko.github.io/icu-chart/). Чистая логика, без сети и базы.
// Контракт v1 (тот же текст в репозитории ОРИТ, core/anesthesia.ts и core/anesLink.ts):
//   лист ОРИТ → карта: ссылка …/anesthesia-chart/#/icu?v=1&link=&pid=&day=&date=&name=&sp=&w=&age=&code=&al=&own=  и/или событие plan в ОРИТ на сервере (own / patient.owner — владелец, с 10.12.2026);
//   карта → лист ОРИТ: события kind:'anesthesia' (op 'sync') в таблице events сервера ОРИТ и/или ссылка …/icu-chart/#/anesthesia?v=1&link=&day=&case=&num=&start=&end=&proc=.
// Владелец приходит из ОРИТ (own / patient.owner) и записывается в поле «Владелец» карты, если оно пустое. ownerName карт теперь синхронизируется между устройствами (решение Александра 10.12.2026). Что не пришло из ОРИТ — остаётся пустым.
import type { CaseRec } from '../db/db';
import type { Species } from './logic';

export interface IcuLink { linkId: string; patientId: string; dayId: string; dayDate: string; code?: string }
export interface IcuImport extends IcuLink { name: string; speciesRaw: string; species: Species | null; weightKg: string; age: string; allergies: string; owner: string }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
export const speciesFromRu = (s: string): Species | null => { const t = s.trim().toLowerCase(); return t === 'собака' ? 'dog' : t === 'кошка' ? 'cat' : null; };

/** Разбор ссылки из ОРИТ (#/icu?...). Без link/pid/day/date — null: карта не создаётся. */
export function parseIcuHash(hash: string): IcuImport | null {
  const m = /^#\/icu\?(.*)$/.exec(hash);
  if (!m) return null;
  const p = new URLSearchParams(m[1]);
  if (p.get('v') !== '1') return null;
  const linkId = p.get('link') ?? '', patientId = p.get('pid') ?? '', dayId = p.get('day') ?? '', dayDate = p.get('date') ?? '';
  if (!linkId || !patientId || !dayId || !DAY.test(dayDate)) return null;
  const g = (k: string) => (p.get(k) ?? '').trim().slice(0, 300);
  const speciesRaw = g('sp');
  return { linkId, patientId, dayId, dayDate, code: g('code') || undefined, name: g('name'), speciesRaw, species: speciesFromRu(speciesRaw), weightKg: g('w').replace(',', '.'), age: g('age'), allergies: g('al'), owner: g('own') };
}

/** Заполнить пустую карту данными из ОРИТ. Вес остаётся неподтверждённым (врач подтверждает сам); вид — только собака/кошка, иначе не меняем и показываем предупреждение. */
export function caseFromImport(base: CaseRec, imp: IcuImport): CaseRec {
  const link: IcuLink = { linkId: imp.linkId, patientId: imp.patientId, dayId: imp.dayId, dayDate: imp.dayDate, ...(imp.code ? { code: imp.code } : {}) };
  return {
    ...base, icuLink: link,
    patientName: imp.name || base.patientName, ageText: imp.age || base.ageText, weightKg: imp.weightKg || base.weightKg, weightConfirmedAt: null,
    allergiesNotes: imp.allergies || base.allergiesNotes, species: imp.species ?? base.species,
    ownerName: base.ownerName || imp.owner,
  };
}
/** Что показать врачу на экране подтверждения: строки «поле — значение», пустое помечено. */
export function importRows(imp: IcuImport): { k: string; v: string; empty: boolean; warn?: string }[] {
  const r = (k: string, v: string, warn?: string) => ({ k, v: v || '—', empty: !v, ...(warn ? { warn } : {}) });
  return [
    r('Кличка', imp.name), r('Вид', imp.speciesRaw, imp.speciesRaw && !imp.species ? 'в карте только собака и кошка — выберите вид вручную' : undefined),
    r('Вес, кг', imp.weightKg.replace('.', ','), imp.weightKg ? 'вес нужно подтвердить в карте' : 'в листе ОРИТ вес не записан'),
    r('Возраст', imp.age), r('Код листа ОРИТ', imp.code ?? ''), ...(imp.allergies ? [r('Аллергии', imp.allergies)] : []), ...(imp.owner ? [r('Владелец', imp.owner)] : []),
  ];
}

// ---------- карта → лист ОРИТ ----------
export interface IcuDesired { caseId: string; caseNumber: string; startAt: string | null; endAt: string | null; procedure: string; cancelled: boolean }
export const desiredOf = (c: CaseRec): IcuDesired => ({ caseId: c.id, caseNumber: c.number, startAt: c.anesthesiaStartAt ?? null, endAt: c.anesthesiaEndAt ?? null, procedure: (c.operation ?? '').trim(), cancelled: !!c.deletedAt });
/** Нечего отправлять: время не отмечалось ни разу. */
export const isEmptyDesired = (d: IcuDesired): boolean => !d.startAt && !d.endAt && !d.cancelled;
export const desiredKey = (d: IcuDesired): string => JSON.stringify([d.startAt, d.endAt, d.procedure, d.cancelled]);
const hash = (s: string): string => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(16); };
/** Нужно ли отправлять: sent — ключ последней успешно отправленной версии (хранится на этом устройстве). */
export const needsIcuSend = (d: IcuDesired, sent: string | null): boolean => (sent == null ? !isEmptyDesired(d) : sent !== desiredKey(d));

export const initialsOf = (name: string | undefined): string => (name ?? '').split(/[\s.,]+/).filter(Boolean).map(w => w[0].toUpperCase()).join('').slice(0, 3) || 'карта';

/** Номер клетки листа ОРИТ (сутки 12:00 → 11:00), 0 если вне суток — ОРИТ в любом случае считает по времени события. */
export function icuSlot(dayDate: string, iso: string): number {
  const [y, m, d] = dayDate.split('-').map(Number);
  const i = Math.floor((Date.parse(iso) - new Date(y, m - 1, d, 12, 0, 0, 0).getTime()) / 3600000);
  return i >= 0 && i < 24 ? i : 0;
}

export interface IcuRow { tbl: 'events'; id: string; data: Record<string, unknown>; updated_at: string; device_id: string }
/** Строка таблицы events сервера ОРИТ. id детерминированный (одно состояние = одна строка): повторная отправка не плодит дубли. */
export function icuEventRow(c: CaseRec, link: IcuLink, d: IcuDesired, ctx: { deviceId: string; now: Date; by?: string }): IcuRow {
  const nowIso = ctx.now.toISOString();
  const time = d.startAt ?? d.endAt ?? nowIso;
  const id = `an:${link.linkId}:${hash(desiredKey(d))}`;
  const meta = d.cancelled
    ? { v: 1, op: 'cancel', src: 'anesthesia' }
    : { v: 1, op: 'sync', caseId: d.caseId, caseNumber: d.caseNumber, procedure: d.procedure, startAt: d.startAt, endAt: d.endAt, src: 'anesthesia' };
  return {
    tbl: 'events', id, updated_at: nowIso, device_id: ctx.deviceId,
    data: { id, patientDayId: link.dayId, kind: 'anesthesia', rowId: link.linkId, slot: icuSlot(link.dayDate, time), time, value: null, status: 'done',
      ...(d.cancelled ? { reason: 'карта удалена в наркозной карте' } : {}), authorInitials: ctx.by ?? initialsOf(c.anesthesiologist || c.anesthetist), createdAt: nowIso, deviceId: ctx.deviceId, updatedAt: nowIso, anesthesia: meta },
  };
}

/** Ссылка обратно в ОРИТ с готовыми данными (явное действие, когда сервер недоступен). Подтверждается врачом в ОРИТ. */
export function returnUrl(icuBase: string, c: CaseRec, link: IcuLink): string {
  const d = desiredOf(c);
  const p = new URLSearchParams({ v: '1', link: link.linkId, day: link.dayId, case: c.id, num: c.number });
  if (d.startAt) p.set('start', d.startAt);
  if (d.endAt) p.set('end', d.endAt);
  if (d.procedure) p.set('proc', d.procedure.slice(0, 300));
  return `${icuBase}#/anesthesia?${p}`;
}
/** Рабочий адрес листа ОРИТ. Всегда сервер клиники: на drkhomenko.github.io/icu-chart/ другое локальное хранилище и пустой список пациентов. */
export const ICU_CHART_URL = 'https://icu.152-234-212-35.sslip.io/icu-chart/';
/** Адрес листа ОРИТ для ссылок из наркозной карты. Не зависит от того, откуда открыта наркозная карта (раньше брался из document.baseURI и с github.io вёл на github.io). */
export const icuBaseOf = (_baseUri?: string): string => ICU_CHART_URL;
/** Рабочий адрес самой наркозной карты. */
export const ANESTHESIA_CHART_URL = 'https://icu.152-234-212-35.sslip.io/anesthesia-chart/';
/** Открыта ли страница со старого адреса GitHub Pages. */
export const isGithubPagesHost = (hostname: string): boolean => /(^|\.)github\.io$/i.test(hostname.trim());
export const hasTimes = (c: CaseRec): boolean => !!(c.anesthesiaStartAt || c.anesthesiaEndAt);

// ---------- запросы из ОРИТ (plan) ----------
export interface IcuPlan { linkId: string; patientId: string; dayId: string; dayDate: string; by: string; at: string; name: string; speciesRaw: string; weightKg: string; age: string; code: string; allergies: string; owner: string }
/** Строка с сервера ОРИТ → запрос на анестезию (op plan) или null. Строки других видов и битые игнорируются. */
export function planFromRow(row: { tbl?: string; data?: unknown }): IcuPlan | null {
  if (row?.tbl !== 'events' || !row.data || typeof row.data !== 'object') return null;
  const e = row.data as Record<string, unknown>;
  const a = e.anesthesia as Record<string, unknown> | undefined;
  if (e.kind !== 'anesthesia' || !a || a.op !== 'plan' || a.v !== 1) return null;
  const pt = (a.patient ?? {}) as Record<string, unknown>;
  const s = (x: unknown) => (typeof x === 'string' ? x.trim().slice(0, 300) : '');
  const linkId = s(e.rowId), dayId = s(e.patientDayId), patientId = s(a.patientId), dayDate = s(a.dayDate), at = s(e.time);
  if (!linkId || !dayId || !patientId || !DAY.test(dayDate) || !ISO.test(at)) return null;
  return { linkId, patientId, dayId, dayDate, by: s(e.authorInitials), at, name: s(pt.name), speciesRaw: s(pt.species), weightKg: s(pt.weightKg).replace(',', '.'), age: s(pt.age), code: s(pt.code), allergies: s(pt.allergies), owner: s(pt.owner) };
}
/** Отменённые связи (op cancel без restore после него) — запрос не показываем. */
export function cancelledLinks(rows: { tbl?: string; data?: unknown }[]): Set<string> {
  const last = new Map<string, { op: string; at: string }>();
  for (const r of rows) {
    const e = (r?.data ?? {}) as Record<string, unknown>; const a = e.anesthesia as Record<string, unknown> | undefined;
    if (r?.tbl !== 'events' || e.kind !== 'anesthesia' || !a || (a.op !== 'cancel' && a.op !== 'restore')) continue;
    const id = String(e.rowId ?? ''), at = String(e.createdAt ?? '');
    const cur = last.get(id); if (!cur || at >= cur.at) last.set(id, { op: String(a.op), at });
  }
  return new Set([...last].filter(([, v]) => v.op === 'cancel').map(([k]) => k));
}
export const planToImport = (p: IcuPlan): IcuImport => ({ linkId: p.linkId, patientId: p.patientId, dayId: p.dayId, dayDate: p.dayDate, code: p.code || undefined, name: p.name, speciesRaw: p.speciesRaw, species: speciesFromRu(p.speciesRaw), weightKg: p.weightKg, age: p.age, allergies: p.allergies, owner: p.owner });
export const PLAN_WINDOW_MS = 36 * 3600 * 1000;

/** Подпись для PDF наркозной карты: код листа ОРИТ, только если карта связана с ОРИТ (иначе пусто). Кода нет — только дата листа. */
export function icuSheetPdfLabel(link?: IcuLink | null): string {
  if (!link) return '';
  const d = DAY.test(link.dayDate ?? '') ? link.dayDate.split('-').reverse().join('.') : '';
  const code = (link.code ?? '').trim();
  if (code) return `Лист ОРИТ: код ${code}${d ? ` от ${d}` : ''}`;
  return d ? `Лист ОРИТ от ${d}` : 'Лист ОРИТ';
}
