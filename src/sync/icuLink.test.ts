import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChartDB, newCase, saveWithAudit } from '../db/db';
import { caseByLink, createCaseFromIcu } from '../db/icuCase';
import { ANESTHESIA_CHART_URL, ICU_CHART_URL, cancelledLinks, caseFromImport, desiredKey, desiredOf, icuBaseOf, isGithubPagesHost, icuEventRow, icuSlot, importRows, initialsOf, needsIcuSend, parseIcuHash, planFromRow, planToImport, returnUrl, speciesFromRu } from '../core/icuLink';
import { fetchIcuPlans, flushIcuLinks, getSent, pendingIcu, resetSentMemory, type BridgeOps } from './icuBridge';
import type { IcuServerRow } from './client';

const hash = (o: Record<string, string>) => `#/icu?${new URLSearchParams({ v: '1', link: 'L1', pid: 'p1', day: 'd1', date: '2026-12-08', ...o })}`;
let n = 0;
const mkdb = () => new ChartDB(`icu-link-${++n}`);
beforeEach(() => { resetSentMemory(); try { localStorage.clear(); } catch { /* нет localStorage */ } });

describe('импорт параметров из ОРИТ', () => {
  it('разбор ссылки: нужные поля, пустое пустым, вид только собака/кошка', () => {
    const i = parseIcuHash(hash({ name: 'Мурка', sp: 'кошка', w: '4,2', age: '≈ 3 г.', code: 'K-17', al: 'пенициллин' }))!;
    expect(i).toMatchObject({ linkId: 'L1', patientId: 'p1', dayId: 'd1', dayDate: '2026-12-08', name: 'Мурка', species: 'cat', weightKg: '4.2', age: '≈ 3 г.', code: 'K-17', allergies: 'пенициллин' });
    const bare = parseIcuHash(hash({}))!;
    expect(bare).toMatchObject({ name: '', species: null, weightKg: '', age: '', allergies: '' }); expect(bare.code).toBeUndefined();
    expect(parseIcuHash(hash({ sp: 'хорёк' }))!.species).toBeNull();
    expect(speciesFromRu('Собака')).toBe('dog'); expect(speciesFromRu('')).toBeNull();
  });
  it('битая или чужая ссылка — null (карта не создаётся)', () => {
    expect(parseIcuHash('#/icu?v=1&link=L')).toBeNull();
    expect(parseIcuHash(hash({ date: 'вчера' }))).toBeNull();
    expect(parseIcuHash('#/icu?v=2&link=L&pid=p&day=d&date=2026-12-08')).toBeNull();
    expect(parseIcuHash('#/settings')).toBeNull();
  });
  it('карта из импорта: поля подставлены, вес НЕ подтверждён, владелец пуст, пустое не выдумывается', () => {
    const base = newCase();
    const c = caseFromImport(base, parseIcuHash(hash({ name: 'Мурка', sp: 'кошка', w: '4.2', code: 'K-17' }))!);
    expect(c).toMatchObject({ patientName: 'Мурка', species: 'cat', weightKg: '4.2', weightConfirmedAt: null, ownerName: '', ageText: '', allergiesNotes: '', sex: '', breed: '' });
    expect(c.icuLink).toEqual({ linkId: 'L1', patientId: 'p1', dayId: 'd1', dayDate: '2026-12-08', code: 'K-17' });
    // неизвестный вид: поле вида не трогаем (врач выберет), а на экране подтверждения — предупреждение
    const exotic = parseIcuHash(hash({ sp: 'хорёк', name: 'Фокс' }))!;
    expect(caseFromImport(base, exotic).species).toBe(base.species);
    expect(importRows(exotic).find(r => r.k === 'Вид')!.warn).toMatch(/вручную/);
    expect(importRows(parseIcuHash(hash({}))!).find(r => r.k === 'Вес, кг')!.warn).toMatch(/не записан/);
  });
  it('создание карты: только через createCaseFromIcu; вторая карта по той же связи не создаётся', async () => {
    const d = mkdb();
    const imp = parseIcuHash(hash({ name: 'Мурка', sp: 'кошка' }))!;
    expect(await d.cases.count()).toBe(0);
    const a = await createCaseFromIcu(imp, d), b = await createCaseFromIcu(imp, d);
    expect(a.existed).toBe(false); expect(b).toEqual({ id: a.id, existed: true });
    expect(await d.cases.count()).toBe(1);
    expect((await caseByLink('L1', d))!.patientName).toBe('Мурка');
    const rec = (await d.cases.get(a.id))!;
    expect(rec.syncState).toBe('pending'); expect((await d.audit.where('entityId').equals(a.id).toArray()).some(x => x.field === 'icuLink')).toBe(true);
  });
});

describe('карта → ОРИТ: событие синхронизации', () => {
  const NOW = new Date('2026-12-08T11:30:00.000Z');
  const mk = (p: Partial<ReturnType<typeof newCase>> = {}) => ({ ...caseFromImport(newCase(), parseIcuHash(hash({ name: 'Мурка' }))!), anesthesiologist: 'Хоменко Александр', operation: 'Кастрация', ...p });
  it('строка events: контракт v1, детерминированный id, время и процедура как отмечены, владельца нет', () => {
    const c = mk({ anesthesiaStartAt: '2026-12-08T11:05:00.000Z', anesthesiaEndAt: null, ownerName: 'Иванов Иван' });
    const row = icuEventRow(c, c.icuLink!, desiredOf(c), { deviceId: 'dev-A', now: NOW });
    expect(row).toMatchObject({ tbl: 'events', device_id: 'dev-A', updated_at: NOW.toISOString() });
    expect(row.id).toMatch(/^an:L1:[0-9a-f]+$/);
    expect(row.data).toMatchObject({ id: row.id, kind: 'anesthesia', rowId: 'L1', patientDayId: 'd1', status: 'done', value: null, authorInitials: 'ХА', createdAt: NOW.toISOString(), anesthesia: { v: 1, op: 'sync', caseId: c.id, caseNumber: c.number, procedure: 'Кастрация', startAt: '2026-12-08T11:05:00.000Z', endAt: null, src: 'anesthesia' } });
    expect(JSON.stringify(row)).not.toContain('Иванов');
    // то же состояние → тот же id (повторная отправка не создаёт дубль); другое → другой id
    expect(icuEventRow(c, c.icuLink!, desiredOf(c), { deviceId: 'dev-A', now: new Date(NOW.getTime() + 5000) }).id).toBe(row.id);
    const closed = { ...c, anesthesiaEndAt: '2026-12-08T12:20:00.000Z' };
    expect(icuEventRow(closed, closed.icuLink!, desiredOf(closed), { deviceId: 'dev-A', now: NOW }).id).not.toBe(row.id);
  });
  it('удалённая карта → cancel с причиной; номер клетки по суткам 12:00; инициалы', () => {
    const c = mk({ anesthesiaStartAt: '2026-12-08T11:05:00.000Z', deletedAt: '2026-12-08T11:40:00.000Z' });
    const r = icuEventRow(c, c.icuLink!, desiredOf(c), { deviceId: 'd', now: NOW });
    expect(r.data).toMatchObject({ reason: expect.stringContaining('удалена'), anesthesia: { op: 'cancel' } });
    expect(icuSlot('2026-12-08', new Date(2026, 11, 8, 14, 30).toISOString())).toBe(2);
    expect(icuSlot('2026-12-08', new Date(2026, 11, 8, 9, 0).toISOString())).toBe(0); // вне суток
    expect(initialsOf('Хоменко Александр')).toBe('ХА'); expect(initialsOf('')).toBe('карта');
  });
  it('что отправлять: ничего без времени; после отметки — да; после успешной отправки — нет; после правки времени — снова', () => {
    const c = mk();
    expect(needsIcuSend(desiredOf(c), null)).toBe(false);
    const s = mk({ anesthesiaStartAt: '2026-12-08T11:05:00.000Z' });
    expect(needsIcuSend(desiredOf(s), null)).toBe(true);
    expect(needsIcuSend(desiredOf(s), desiredKey(desiredOf(s)))).toBe(false);
    expect(needsIcuSend(desiredOf({ ...s, anesthesiaStartAt: '2026-12-08T11:10:00.000Z' }), desiredKey(desiredOf(s)))).toBe(true);
    expect(needsIcuSend(desiredOf({ ...s, anesthesiaStartAt: null }), desiredKey(desiredOf(s)))).toBe(true); // время убрали — ОРИТ тоже должен узнать
  });
  it('flushIcuLinks: отправляет только связанные карты с отметкой; ошибка сети ничего не теряет; успех запоминается', async () => {
    const d = mkdb();
    const linked = mk({ anesthesiaStartAt: '2026-12-08T11:05:00.000Z' }), plain = { ...newCase(), anesthesiaStartAt: '2026-12-08T11:05:00.000Z' }, idle = mk({ id: 'idle-case' });
    for (const c of [linked, plain, idle]) await saveWithAudit(d.cases, 'Case', c, { caseId: c.id, database: d });
    const got: IcuServerRow[] = []; let fail = true;
    const ops: BridgeOps = { async push(rows) { if (fail) throw new TypeError('Load failed'); got.push(...rows); }, async pull() { return []; } };
    expect((await pendingIcu(d)).map(c => c.id)).toEqual([linked.id]);
    await expect(flushIcuLinks(ops, d, NOW)).rejects.toThrow();
    expect(getSent(linked.id)).toBeNull(); expect((await pendingIcu(d)).length).toBe(1);
    fail = false;
    expect(await flushIcuLinks(ops, d, NOW)).toMatchObject({ sent: 1 });
    expect(got).toHaveLength(1); expect(got[0].data).toMatchObject({ rowId: 'L1', anesthesia: { op: 'sync', startAt: '2026-12-08T11:05:00.000Z' } });
    expect(await flushIcuLinks(ops, d, NOW)).toMatchObject({ sent: 0 }); expect(got).toHaveLength(1);
    // врач исправил время индукции → новая отправка
    const saved = (await d.cases.get(linked.id))!;
    await saveWithAudit(d.cases, 'Case', { ...saved, anesthesiaStartAt: '2026-12-08T11:10:00.000Z', anesthesiaEndAt: '2026-12-08T12:00:00.000Z' }, { caseId: saved.id, database: d });
    expect(await flushIcuLinks(ops, d, NOW)).toMatchObject({ sent: 1 });
    expect(got[1].data).toMatchObject({ anesthesia: { startAt: '2026-12-08T11:10:00.000Z', endAt: '2026-12-08T12:00:00.000Z' } });
    expect(got[1].id).not.toBe(got[0].id);
  });
  it('ссылка обратно в ОРИТ: есть связь, id карты, время и процедура', () => {
    const c = mk({ anesthesiaStartAt: '2026-12-08T11:05:00.000Z', anesthesiaEndAt: '2026-12-08T12:00:00.000Z' });
    const u = returnUrl(icuBaseOf('https://drkhomenko.github.io/anesthesia-chart/'), c, c.icuLink!);
    expect(u.startsWith('https://icu.152-234-212-35.sslip.io/icu-chart/#/anesthesia?')).toBe(true);
    expect(u).not.toContain('github.io');
    expect(Object.fromEntries(new URLSearchParams(u.split('?')[1]))).toEqual({ v: '1', link: 'L1', day: 'd1', case: c.id, num: c.number, start: '2026-12-08T11:05:00.000Z', end: '2026-12-08T12:00:00.000Z', proc: 'Кастрация' });
  });
});

describe('запросы «Анестезия» из ОРИТ', () => {
  const NOW = new Date('2026-12-08T12:00:00.000Z');
  const plan = (id: string, o: Record<string, unknown> = {}, at = '2026-12-08T11:40:00.000Z'): IcuServerRow => ({
    tbl: 'events', id: `e-${id}`, updated_at: at, device_id: 'icu', data: { id: `e-${id}`, kind: 'anesthesia', rowId: id, patientDayId: 'd1', time: at, authorInitials: 'АК', createdAt: at,
      anesthesia: { v: 1, op: 'plan', patientId: 'p1', dayDate: '2026-12-08', patient: { name: 'Мурка', species: 'кошка', weightKg: '4,2', age: '3 г.' }, ...o } },
  });
  it('разбор строки: plan → запрос; чужие виды, битые данные и не-plan игнорируются', () => {
    expect(planFromRow(plan('L1'))).toMatchObject({ linkId: 'L1', dayId: 'd1', patientId: 'p1', name: 'Мурка', speciesRaw: 'кошка', weightKg: '4.2', by: 'АК' });
    expect(planFromRow({ tbl: 'events', data: { kind: 'order', rowId: 'x' } })).toBeNull();
    expect(planFromRow({ tbl: 'days', data: plan('L1').data })).toBeNull();
    expect(planFromRow(plan('L1', { op: 'sync' }))).toBeNull();
    expect(planFromRow(plan('L1', { dayDate: 'вчера' }))).toBeNull();
    expect(planFromRow({ tbl: 'events', data: 'строка' })).toBeNull();
    expect(planToImport(planFromRow(plan('L1'))!).species).toBe('cat');
  });
  it('отменённые связи скрываются, возвращённые — снова видны', () => {
    const cx = (id: string, op: string, at: string): IcuServerRow => ({ tbl: 'events', id: `c${op}${at}`, updated_at: at, device_id: 'icu', data: { kind: 'anesthesia', rowId: id, createdAt: at, anesthesia: { v: 1, op } } });
    expect([...cancelledLinks([cx('A', 'cancel', '2026-12-08T10:00:00Z')])]).toEqual(['A']);
    expect([...cancelledLinks([cx('A', 'cancel', '2026-12-08T10:00:00Z'), cx('A', 'restore', '2026-12-08T10:05:00Z')])]).toEqual([]);
  });
  it('fetchIcuPlans: окно 36 ч, постранично, без уже созданных карт и без убранных; только чтение', async () => {
    const d = mkdb();
    await createCaseFromIcu(parseIcuHash(hash({ name: 'Старая', link: 'USED' }))!, d);
    const calls: { since: string; after: string | null }[] = [];
    const rows = [plan('L1'), plan('USED'), plan('GONE'), { ...plan('GONE'), id: 'cx', data: { kind: 'anesthesia', rowId: 'GONE', createdAt: '2026-12-08T11:50:00.000Z', anesthesia: { v: 1, op: 'cancel' } } }];
    const ops: BridgeOps = { async push() { throw new Error('запись запрещена'); }, async pull(since, after) { calls.push({ since, after }); return rows as IcuServerRow[]; } };
    const plans = await fetchIcuPlans(ops, d, NOW);
    expect(plans.map(p => p.linkId)).toEqual(['L1']);
    expect(calls[0]).toEqual({ since: new Date(NOW.getTime() - 36 * 3600 * 1000).toISOString(), after: null });
    // вторая страница по курсору сервера
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ tbl: 'days', id: `x${i}`, updated_at: NOW.toISOString(), device_id: 'i', data: {}, server_updated_at: `2026-12-08T11:${String(i % 60).padStart(2, '0')}:00.000Z` }));
    const seen: { since: string; after: string | null }[] = [];
    const paged: BridgeOps = { async push() { /* нет */ }, async pull(since, after) { seen.push({ since, after }); return seen.length === 1 ? page1 as IcuServerRow[] : [plan('L2')]; } };
    expect((await fetchIcuPlans(paged, d, NOW)).map(p => p.linkId)).toEqual(['L2']);
    expect(seen).toHaveLength(2); expect(seen[1].after).toBe('x999');
  });
});

describe('владелец из ОРИТ → поле «Владелец» наркозной карты', () => {
  it('ссылка с own: владелец в импорте, в карте и на экране подтверждения; без own — пусто, строки нет', () => {
    const i = parseIcuHash(hash({ name: 'Мурка', own: 'Иванова М.' }))!;
    expect(i.owner).toBe('Иванова М.');
    expect(caseFromImport(newCase(), i).ownerName).toBe('Иванова М.');
    expect(importRows(i).find(r => r.k === 'Владелец')!.v).toBe('Иванова М.');
    const bare = parseIcuHash(hash({ name: 'Мурка' }))!;
    expect(bare.owner).toBe('');
    expect(caseFromImport(newCase(), bare).ownerName).toBe('');
    expect(importRows(bare).some(r => r.k === 'Владелец')).toBe(false);
  });
  it('уже введённый в карте владелец не затирается', () => {
    const c = caseFromImport({ ...newCase(), ownerName: 'Свой' }, parseIcuHash(hash({ own: 'Из ОРИТ' }))!);
    expect(c.ownerName).toBe('Свой');
  });
  it('список «Из ОРИТ» (событие plan): patient.owner доходит до импорта', () => {
    const at = '2026-12-08T11:40:00.000Z';
    const row = { tbl: 'events' as const, id: 'e1', updated_at: at, device_id: 'icu', data: { id: 'e1', kind: 'anesthesia', rowId: 'L1', patientDayId: 'd1', time: at, authorInitials: 'АК', createdAt: at,
      anesthesia: { v: 1, op: 'plan', patientId: 'p1', dayDate: '2026-12-08', patient: { name: 'Мурка', owner: 'Иванова М.' } } } };
    const p = planFromRow(row)!;
    expect(p.owner).toBe('Иванова М.');
    expect(caseFromImport(newCase(), planToImport(p)).ownerName).toBe('Иванова М.');
  });
});

describe('адрес ОРИТ для ссылок из наркозной карты', () => {
  it('всегда рабочий сервер клиники, даже если карта открыта с github.io', () => {
    for (const base of ['https://drkhomenko.github.io/anesthesia-chart/', 'https://icu.152-234-212-35.sslip.io/anesthesia-chart/', 'http://localhost:4191/anesthesia-chart/', undefined]) {
      expect(icuBaseOf(base)).toBe('https://icu.152-234-212-35.sslip.io/icu-chart/');
    }
    expect(ICU_CHART_URL).toBe('https://icu.152-234-212-35.sslip.io/icu-chart/');
    expect(ANESTHESIA_CHART_URL).toBe('https://icu.152-234-212-35.sslip.io/anesthesia-chart/');
  });
  it('старый адрес github.io распознаётся', () => {
    expect(isGithubPagesHost('drkhomenko.github.io')).toBe(true);
    expect(isGithubPagesHost('icu.152-234-212-35.sslip.io')).toBe(false);
    expect(isGithubPagesHost('localhost')).toBe(false);
  });
});
