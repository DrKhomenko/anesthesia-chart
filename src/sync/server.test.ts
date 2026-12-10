import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartDB, db as appDb, newCase, saveWithAudit, seed, getLocalSettings, updateLocalSettings, defaultLocalSettings, LOCAL_SETTINGS_ID, meta } from '../db/db';
import { DEFAULT_ICU_URL, NEVER_SENT, SyncHttpError, SyncStepError, UserInputError, describeSyncError, explainSyncError, fromRemote, hostOf, naturalKey, needsRelogin, serverKeyOf, toRemote, validServerUrl, type RemoteRow } from './core';
import { countPending, queueAllForSend, syncOnce } from './engine';
import { icuClient, icuRefresh, icuSignIn, type SyncClient } from './client';
import { migrateSyncSettings, runSync, syncSignIn, syncSignOut } from './run';
import { syncStatus } from '../ui/SyncSection';

/** Память сервера: те же правила, что в /anesthesia/sync (позже побеждает; время сервера строго растёт; kind делит cases и records). */
function memServer(opts: { rejectIf?: (r: RemoteRow) => boolean } = {}) {
  const rows = new Map<string, RemoteRow>(); let clock = 0; const calls: string[] = [];
  const client: SyncClient = {
    async push(batch) {
      calls.push(`push:${batch.length}`);
      if (opts.rejectIf && batch.some(opts.rejectIf)) throw new SyncHttpError(400, 'строка 0: неверная version', 'bad_row', '', 'push');
      const rejected: string[] = [];
      for (const r of batch) {
        const k = `${r.tbl}:${r.id}`; const prev = rows.get(k);
        const newer = !prev || r.updated_at > prev.updated_at || (r.updated_at === prev.updated_at && (r.version > prev.version || (r.version === prev.version && r.device_id > prev.device_id)));
        if (prev && !newer && !(r.updated_at === prev.updated_at && r.version === prev.version && r.device_id === prev.device_id)) rejected.push(k);
        if (newer) rows.set(k, { ...r, server_updated_at: new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString() });
      }
      return rejected;
    },
    async pull(table, since, limit) {
      return [...rows.values()].filter(r => (table === 'cases') === (r.tbl === 'cases') && (!since || r.server_updated_at! > since))
        .sort((a, b) => a.server_updated_at!.localeCompare(b.server_updated_at!)).slice(0, limit);
    },
  };
  return { rows, client, calls };
}

describe('владелец карт синхронизируется между устройствами (решение Александра 10.12.2026)', () => {
  it('toRemote отправляет ownerName у карты; NEVER_SENT пуст', () => {
    const c = { ...newCase(), patientName: 'Бакс', ownerName: 'Иванов И. И.', allergiesNotes: 'нет' };
    const r = toRemote('cases', c as never);
    expect(r.data.ownerName).toBe('Иванов И. И.');
    expect(r.data.patientName).toBe('Бакс'); expect(r.data.allergiesNotes).toBe('нет');
    expect(NEVER_SENT.cases ?? []).toEqual([]);
  });
  it('новый клиент + новый сервер: владелец с устройства A появляется на B; правка владельца на B доходит до A', async () => {
    const A = new ChartDB('own2-a'), B = new ChartDB('own2-b'); const srv = memServer();
    const c = newCase();
    await saveWithAudit(A.cases, 'Case', { ...c, patientName: 'Бакс', ownerName: 'Петров' }, { database: A });
    await syncOnce(srv.client, null, A);
    await syncOnce(srv.client, null, B);
    expect((await B.cases.get(c.id))!.ownerName).toBe('Петров');
    const b = (await B.cases.get(c.id))!;
    await saveWithAudit(B.cases, 'Case', { ...b, ownerName: 'Сидоров' }, { database: B });
    await syncOnce(srv.client, null, B);
    await syncOnce(srv.client, null, A);
    expect((await A.cases.get(c.id))!.ownerName).toBe('Сидоров');
  });
  it('явное ownerName: \'\' с другого устройства очищает владельца', async () => {
    const A = new ChartDB('own3-a'), B = new ChartDB('own3-b'); const srv = memServer();
    const c = newCase();
    await saveWithAudit(A.cases, 'Case', { ...c, ownerName: 'Петров' }, { database: A });
    await syncOnce(srv.client, null, A); await syncOnce(srv.client, null, B);
    const b = (await B.cases.get(c.id))!;
    await saveWithAudit(B.cases, 'Case', { ...b, ownerName: '' }, { database: B });
    await syncOnce(srv.client, null, B); await syncOnce(srv.client, null, A);
    expect((await A.cases.get(c.id))!.ownerName).toBe('');
  });
  it('новый клиент + старый сервер (вырезает ownerName): свой владелец не пропадает, когда с сервера приходит более новая версия без ключа', async () => {
    const A = new ChartDB('own4-a'); const srv = memServer();
    const c = newCase();
    await saveWithAudit(A.cases, 'Case', { ...c, patientName: 'Бакс', ownerName: 'Петров' }, { database: A });
    await syncOnce(srv.client, null, A);
    // «старый сервер 1.1.0» хранит карту без ключа ownerName; другое устройство поправило диагноз позже
    const k = `cases:${c.id}`; const row = srv.rows.get(k)!; const { ownerName: _o, ...rest } = row.data as Record<string, unknown>;
    srv.rows.set(k, { ...row, data: { ...rest, diagnosis: 'D' }, updated_at: '2031-01-01T00:00:00.000Z', server_updated_at: '2031-01-01T00:00:01.000Z' });
    await syncOnce(srv.client, null, A);
    const a = (await A.cases.get(c.id))!;
    expect(a.diagnosis).toBe('D'); expect(a.ownerName).toBe('Петров');
  });
  it('старая запись без поля владельца приходит с сервера — поле пустая строка, без ошибок', async () => {
    const B = new ChartDB('own5-b'); const srv = memServer();
    const c = newCase();
    const r = toRemote('cases', { ...c, patientName: 'Мурка' } as never);
    const { ownerName: _o, ...data } = r.data as Record<string, unknown>;
    await srv.client.push([{ ...r, data }]);
    const res = await syncOnce(srv.client, null, B);
    expect(res.failed).toEqual([]);
    const b = (await B.cases.get(c.id))!;
    expect(b.patientName).toBe('Мурка'); expect(b.ownerName).toBe('');
  });
});

describe('очередь и устойчивость', () => {
  it('queueAllForSend ставит в очередь все локальные записи, не меняя время и версию', async () => {
    const d = new ChartDB('queue1'); await seed(d);
    const c = newCase(); await saveWithAudit(d.cases, 'Case', c, { database: d });
    const srv = memServer(); await syncOnce(srv.client, null, d);
    expect(await countPending(d)).toBe(0);
    const before = await d.cases.get(c.id);
    const n = await queueAllForSend(d);
    expect(n).toBeGreaterThan(30); expect(await countPending(d)).toBe(n);
    const after = await d.cases.get(c.id);
    expect(after!.updatedAt).toBe(before!.updatedAt); expect(after!.version).toBe(before!.version); expect(after!.syncState).toBe('pending');
    const r = await syncOnce(srv.client, null, d);
    expect(r.pushed).toBe(n); expect(await countPending(d)).toBe(0);
  });
  it('одна плохая запись не блокирует остальные: сервер отклоняет пачку (400) — делим, хорошие уходят, плохая остаётся в очереди', async () => {
    const d = new ChartDB('bad1'); await seed(d);
    const bad = (await d.breeds.toArray())[3];
    const srv = memServer({ rejectIf: r => r.id === bad.id });
    const r = await syncOnce(srv.client, null, d);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ key: `breeds:${bad.id}`, step: 'push' });
    expect((await d.breeds.get(bad.id))!.syncState).toBe('pending');
    expect(srv.rows.size).toBe(r.pushed); expect(r.pushed).toBeGreaterThan(30);
    expect((await d.thresholds.toArray()).every(t => t.syncState === 'synced')).toBe(true);
  });
  it('запись, которую нельзя сериализовать (циклическая ссылка), попадает в failed, остальные уходят', async () => {
    const d = new ChartDB('bad2'); const c = newCase(); await saveWithAudit(d.cases, 'Case', c, { database: d });
    const circ: Record<string, unknown> = {}; circ.self = circ;
    await d.breeds.add({ ...meta(), species: 'dog', name: 'Круг', isUserAdded: true, isActive: true, junk: circ } as never);
    const srv = memServer(); const r = await syncOnce(srv.client, null, d);
    expect(r.failed.map(f => f.key.startsWith('breeds:'))).toEqual([true]);
    expect(srv.rows.size).toBe(1);
  });
  it('сетевая ошибка и 401/500 не режутся на части и не прячутся: прерывают проход', async () => {
    const d = new ChartDB('bad3'); await seed(d);
    const client: SyncClient = { push: async () => { throw new SyncHttpError(500, 'boom', '', '', 'push'); }, pull: async () => [] };
    await expect(syncOnce(client, null, d)).rejects.toMatchObject({ status: 500 });
    expect(await countPending(d)).toBeGreaterThan(30);
  });
});

describe('справочники с разных устройств сливаются, а не удваиваются', () => {
  it('два устройства заводят одинаковые справочники — после обмена на обоих одинаково, дублей нет, рамка веса по виду не падает', async () => {
    const A = new ChartDB('ded-a'), B = new ChartDB('ded-b'); await seed(A); await seed(B);
    const srv = memServer();
    let ca: string | null = null, cb: string | null = null;
    for (let i = 0; i < 2; i++) {
      ca = JSON.stringify((await syncOnce(srv.client, ca, A)).cursor);
      cb = JSON.stringify((await syncOnce(srv.client, cb, B)).cursor);
    }
    for (const d of [A, B]) {
      expect((await d.weightRules.toArray()).length).toBe(2);
      const th = await d.thresholds.toArray(); expect(new Set(th.map(t => naturalKey('thresholds', t))).size).toBe(th.length);
      const br = await d.breeds.toArray(); expect(new Set(br.map(t => naturalKey('breeds', t))).size).toBe(br.length);
    }
    const ids = async (d: ChartDB) => (await d.breeds.toArray()).map(b => b.id).sort();
    expect(await ids(A)).toEqual(await ids(B));
    expect((await A.weightRules.toArray()).map(w => w.id).sort()).toEqual((await B.weightRules.toArray()).map(w => w.id).sort());
    expect(await countPending(A)).toBe(0); expect(await countPending(B)).toBe(0);
  });
  it('правка справочника на одном устройстве доходит до другого', async () => {
    const A = new ChartDB('ded2-a'), B = new ChartDB('ded2-b'); await seed(A); await seed(B);
    const srv = memServer(); let ca: string | null = null, cb: string | null = null;
    const round = async () => { ca = JSON.stringify((await syncOnce(srv.client, ca, A)).cursor); cb = JSON.stringify((await syncOnce(srv.client, cb, B)).cursor); };
    await round(); await round();
    const wr = (await A.weightRules.toArray()).find(w => w.species === 'dog')!;
    await saveWithAudit(A.weightRules, 'WeightSanityRule', { ...wr, maxKg: 80 }, { database: A });
    await round(); await round();
    expect((await B.weightRules.toArray()).find(w => w.species === 'dog')!.maxKg).toBe(80);
  });
});

describe('сервер клиники: клиент и вход', () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  let handler: (url: string, init?: RequestInit) => Response | Promise<Response>;
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, init }); return handler(url, init); }));
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('адреса и заголовки: /auth/login, /auth/refresh, /anesthesia/sync/push|pull с kind', async () => {
    handler = (url) => url.endsWith('/auth/login') || url.endsWith('/auth/refresh') ? reply(200, { access_token: 'A', refresh_token: 'R', expires_in: 3600 })
      : url.includes('/anesthesia/sync/push') ? reply(200, { accepted: 1, rejected: ['cases:x'] }) : reply(200, { rows: [{ tbl: 'cases', id: 'c' }] });
    const s = await icuSignIn('https://icu.example/', 'a@b.ru', 'pw');
    expect(s).toMatchObject({ accessToken: 'A', refreshToken: 'R' });
    expect(calls[0].url).toBe('https://icu.example/auth/login');
    await icuRefresh('https://icu.example', 'R'); expect(calls[1].url).toBe('https://icu.example/auth/refresh');
    const c = icuClient('https://icu.example', 'A');
    expect(await c.push([{ tbl: 'cases', id: 'x' } as never])).toEqual(['cases:x']);
    expect(calls[2].url).toBe('https://icu.example/anesthesia/sync/push');
    expect((calls[2].init!.headers as Record<string, string>).Authorization).toBe('Bearer A');
    await c.pull('records', '2026-01-01T00:00:00.000Z', 500);
    expect(calls[3].url).toBe('https://icu.example/anesthesia/sync/pull?kind=records&limit=500&since=2026-01-01T00%3A00%3A00.000Z');
    expect(await c.push([])).toEqual([]); expect(calls).toHaveLength(4);
  });

  it('ошибки называют шаг и HTTP: 401 при входе, 404 (сервис не обновлён), 500, сетевой сбой, неожиданный ответ', async () => {
    handler = () => reply(401, { error: 'invalid_credentials', error_code: 'invalid_credentials', message: 'Неверная почта или пароль' });
    const e1 = await icuSignIn('https://icu.example', 'a@b.ru', 'x').catch(e => e);
    const x1 = explainSyncError(e1, { provider: 'icu', online: true });
    expect(x1.message).toMatch(/Неверная почта или пароль на шаге «вход»/); expect(x1.tech).toMatch(/шаг: вход · HTTP 401 · код invalid_credentials/);
    handler = () => reply(404, 'Not found');
    const e2 = await icuClient('https://icu.example', 'A').pull('cases', null, 10).catch(e => e);
    expect(e2).toBeInstanceOf(SyncHttpError); expect((e2 as SyncHttpError).step).toBe('pull');
    expect(explainSyncError(e2, { provider: 'icu' }).message).toMatch(/Сервер клиники не нашёл нужный адрес на шаге «получение».*обновление сервиса/);
    handler = () => reply(500, 'oops');
    expect(explainSyncError(await icuClient('https://icu.example', 'A').push([{} as never]).catch(e => e), { provider: 'icu' }).message).toMatch(/Сервер временно не отвечает на шаге «отправка»/);
    handler = () => { throw new TypeError('Load failed'); };
    const e4 = await icuClient('https://icu.example', 'A').push([{} as never]).catch(e => e);
    expect(e4).toBeInstanceOf(SyncStepError);
    const x4 = explainSyncError(e4, { provider: 'icu', online: true });
    expect(x4.network).toBe(true); expect(x4.message).toMatch(/Не удалось обратиться к серверу на шаге «отправка»/); expect(x4.tech).toMatch(/TypeError: Load failed/);
    expect(explainSyncError(e4, { online: false }).message).toMatch(/^Нет связи с сервером/);
    handler = () => reply(200, { nope: true });
    expect(await icuClient('https://icu.example', 'A').pull('cases', null, 10).catch(e => e)).toMatchObject({ step: 'pull', status: 200 });
    // обычный TypeError программы — не «Нет связи»
    const prog = explainSyncError(new TypeError("Cannot read properties of undefined (reading 'x')"), { step: 'apply', online: true });
    expect(prog.network).toBe(false); expect(prog.message).toMatch(/^Сбой в программе на шаге «применение»/);
    expect(describeSyncError(new UserInputError('Адрес сервера должен начинаться с https://'))).toBe('Адрес сервера должен начинаться с https://');
    expect(needsRelogin(new SyncHttpError(401, 'Invalid Refresh Token: session expired', 'refresh_token_not_found'))).toBe(true);
  });

  it('первый вход: все локальные записи встают в очередь и уходят; пароль не сохраняется; смена сервера снова ставит всё в очередь', async () => {
    const srvMem = memServer(); let logins = 0;
    handler = async (url, init) => {
      const u = new URL(url);
      if (u.pathname === '/auth/login') { logins++; const b = JSON.parse(String(init!.body)); return b.password === 'good' ? reply(200, { access_token: 'A', refresh_token: 'R' + logins, expires_in: 3600 }) : reply(401, { error_code: 'invalid_credentials', message: 'Неверная почта или пароль' }); }
      if (u.pathname === '/auth/refresh') return reply(200, { access_token: 'A2', refresh_token: 'R-new', expires_in: 3600 });
      if (u.pathname === '/anesthesia/sync/push') return reply(200, { accepted: 0, rejected: await srvMem.client.push(JSON.parse(String(init!.body)).rows) });
      if (u.pathname === '/anesthesia/sync/pull') return reply(200, { rows: await srvMem.client.pull(u.searchParams.get('kind') as never, u.searchParams.get('since'), Number(u.searchParams.get('limit'))) });
      return reply(404, 'nf');
    };
    await appDb.delete(); await appDb.open(); await seed(appDb);
    const c = newCase(); await saveWithAudit(appDb.cases, 'Case', { ...c, ownerName: 'Секрет' }, { database: appDb });
    // «уже синхронизированное когда-то» состояние: всё synced, но на этот сервер ещё не отправлялось
    await syncOnce(memServer().client, null, appDb);
    expect(await countPending(appDb)).toBe(0);
    await expect(syncSignIn('a@b.ru', 'bad', { url: DEFAULT_ICU_URL })).rejects.toBeInstanceOf(SyncHttpError);
    expect((await getLocalSettings()).syncRefreshToken ?? '').toBe('');
    await expect(syncSignIn('a@b.ru', 'good', { url: 'http://insecure.example' })).rejects.toBeInstanceOf(UserInputError);
    await syncSignIn('a@b.ru', 'good', { url: 'https://icu.example' });
    let st = await getLocalSettings();
    expect(st).toMatchObject({ syncProvider: 'icu', syncUrl: 'https://icu.example', syncEmail: 'a@b.ru', syncEnabled: true, syncServerKey: serverKeyOf('icu', 'https://icu.example') });
    expect(JSON.stringify(st)).not.toContain('good');
    const pend = await countPending(appDb); expect(pend).toBeGreaterThan(30);
    const r = await runSync({ manual: true });
    expect(r).not.toBeNull(); expect(r!.pushed).toBe(pend); expect(r!.failed).toEqual([]);
    expect(await countPending(appDb)).toBe(0);
    expect(srvMem.rows.has(`cases:${c.id}`)).toBe(true);
    expect(JSON.stringify([...srvMem.rows.values()])).toContain('Секрет');   // владелец теперь синхронизируется
    st = await getLocalSettings();
    expect(st.syncLastOkAt).toBeTruthy(); expect(st.syncLastError).toBeNull(); expect(st.syncLastPushed).toBe(pend);
    // повторный вход на тот же сервер очередь не раздувает
    await syncSignOut(); await syncSignIn('a@b.ru', 'good', { url: 'https://icu.example' });
    expect(await countPending(appDb)).toBe(0);
    // другой сервер — всё снова в очередь, курсор сброшен
    await syncSignOut(); await syncSignIn('a@b.ru', 'good', { url: 'https://other.example' });
    expect(await countPending(appDb)).toBe(pend); expect((await getLocalSettings()).syncLastPulledAt).toBeNull();
  });

  it('ошибка синхронизации записывается с шагом и HTTP; ручной запуск без входа называет причину', async () => {
    await appDb.delete(); await appDb.open(); await seed(appDb);
    await syncSignOut(); // сбросить вход, оставшийся в памяти от прошлого теста
    await updateLocalSettings({ syncProvider: 'icu', syncUrl: 'https://icu.example', syncEnabled: true, syncRefreshToken: 'R', syncServerKey: 'x' });
    handler = (url) => url.endsWith('/auth/refresh') ? reply(200, { access_token: 'A', refresh_token: 'R2', expires_in: 3600 }) : reply(503, { message: 'upstream down' });
    expect(await runSync({ manual: true })).toBeNull();
    const st = await getLocalSettings();
    expect(st.syncLastError).toMatch(/Сервер временно не отвечает на шаге «отправка».*HTTP 503/);
    expect(st.syncLastErrorTech).toMatch(/шаг: отправка · HTTP 503/);
    expect(st.syncRefreshToken).toBe('R2');
    await syncSignOut();
    await runSync({ manual: true });
    expect((await getLocalSettings()).syncLastError).toMatch(/Не выполнено: синхронизация выключена/);
  });
});

describe('переезд с Supabase и статус', () => {
  it('устройство со старым входом в Supabase получает сервер клиники и просьбу войти; данные не трогаются', async () => {
    const d = new ChartDB('mig1');
    await d.localSettings.put({ ...defaultLocalSettings(), syncEnabled: true, syncUrl: 'https://zaunkcdfafctqmyqmnhv.supabase.co', syncAnonKey: 'eyJ-anon', syncEmail: 'a@b.ru', syncRefreshToken: 'old', syncLastPulledAt: '{"cases":"x","records":"y"}' });
    vi.stubGlobal('navigator', { onLine: true });
    // migrateSyncSettings работает на общей базе приложения — повторяем состояние в ней
    await appDb.delete(); await appDb.open();
    await appDb.localSettings.put({ ...defaultLocalSettings(), id: LOCAL_SETTINGS_ID, syncEnabled: true, syncUrl: 'https://zaunkcdfafctqmyqmnhv.supabase.co', syncAnonKey: 'eyJ-anon', syncEmail: 'a@b.ru', syncRefreshToken: 'old', syncLastPulledAt: '{"cases":"x"}' });
    const s = await migrateSyncSettings();
    expect(s).toMatchObject({ syncProvider: 'icu', syncUrl: DEFAULT_ICU_URL, syncRefreshToken: '', syncNeedsLogin: true, syncMigratedFrom: 'supabase', syncLastPulledAt: null, syncEmail: 'a@b.ru' });
    expect(syncStatus(s, false, true, 12)).toMatchObject({ level: 'login', tone: 'amber' });
    expect(syncStatus(s, false, true, 12).text).toBe('Войдите на новый сервер клиники · ждёт отправки 12 записей');
    expect(await migrateSyncSettings()).toEqual(s); // повторно ничего не меняет
    vi.unstubAllGlobals();
  });
  it('явный выбор запасного сервера тоже переводится на сервер клиники', async () => {
    await appDb.delete(); await appDb.open();
    await appDb.localSettings.put({ ...defaultLocalSettings(), id: LOCAL_SETTINGS_ID, syncProvider: 'supabase', syncEnabled: true, syncUrl: 'https://zaunkcdfafctqmyqmnhv.supabase.co', syncAnonKey: 'eyJ-anon', syncEmail: 'a@b.ru', syncRefreshToken: 'old', syncServerKey: 'supabase|https://zaunkcdfafctqmyqmnhv.supabase.co', syncLastPulledAt: '{"cases":"x"}' });
    const s = await migrateSyncSettings();
    expect(s).toMatchObject({ syncProvider: 'icu', syncUrl: DEFAULT_ICU_URL, syncRefreshToken: '', syncNeedsLogin: true, syncMigratedFrom: 'supabase', syncLastPulledAt: null, syncEmail: 'a@b.ru', syncServerKey: '' });
  });
  it('syncStatus: одна строка, цвета и причины', () => {
    const base = { ...defaultLocalSettings(), syncProvider: 'icu' as const, syncEnabled: true, syncRefreshToken: 'R', syncUrl: 'https://x' };
    expect(syncStatus({ ...base, syncRefreshToken: '' }, false, true).level).toBe('off');
    expect(syncStatus(base, true, true).text).toBe('Идёт синхронизация…');
    expect(syncStatus({ ...base, syncLastError: 'Сервер временно не отвечает…' }, false, true, 3)).toMatchObject({ level: 'error', tone: 'amber', reason: 'Сервер временно не отвечает…' });
    expect(syncStatus(base, false, false).text).toMatch(/^Нет сети/);
    expect(syncStatus({ ...base, syncLastOkAt: '2026-11-27T10:00:00.000Z', syncLastReceived: 5 }, false, true, 0)).toMatchObject({ level: 'ok', tone: 'green', text: 'Синхронизировано · получено с сервера: 5' });
    expect(hostOf('https://icu.example/')).toBe('icu.example'); expect(validServerUrl('http://localhost:4195')).toBe(true); expect(validServerUrl('http://evil.example')).toBe(false);
  });
});
