// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, meta, updateLocalSettings, requestPersist } from '../db/db';
import { App } from './App';
import { SyncSection } from './SyncSection';
import { SYNC_TABLES, toRemote, type RemoteRow } from '../sync/core';
import type { SyncClient } from '../sync/client';
import { runSync, syncSignIn } from '../sync/run';
import { countPending, queueAllForSend, syncOnce } from '../sync/engine';
import { transport } from '../sync/transport';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const OFF = 'Синхронизация выключена · не отправлено:';
let root: Root | null = null;
let el: HTMLDivElement;
const storage = { persist: vi.fn(async () => true), persisted: vi.fn(async () => true) };
const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function until(pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await tick();
}
async function mount(node: React.ReactElement, hash = '#/') {
  location.hash = hash;
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root!.render(node); });
  await tick(80);
}
async function unmount() {
  if (root) await act(async () => { root!.unmount(); });
  root = null; el?.remove();
}
const header = () => el.querySelector('.top')?.textContent ?? '';
const list = () => el.querySelector('.main')?.textContent ?? '';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

beforeEach(async () => {
  storage.persist.mockClear(); storage.persist.mockResolvedValue(true);
  storage.persisted.mockResolvedValue(true);
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'test', storage });
  Element.prototype.scrollIntoView = vi.fn();
  await db.delete(); await db.open();
  sessionStorage.clear(); localStorage.clear();
  transport.refresh = async () => ({ accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 3_600_000 });
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  location.hash = '';
});

// Включённая синхронизация без отправки в сеть: имитируем отсутствие сети.
async function enableSync() {
  Object.assign(navigator, { onLine: false });
  await updateLocalSettings({ syncProvider: 'icu', syncEnabled: true, syncUrl: 'https://icu.example', syncRefreshToken: 'fake-refresh', syncLastOkAt: new Date().toISOString() });
}

describe('предупреждение о несинхронизированных картах', () => {
  it('при выключенной синхронизации видно в шапке (в списке без повтора) и ведёт в настройки синхронизации', async () => {
    await mount(createElement(App));
    await until(() => header().includes(OFF));
    expect(header()).toContain('Синхронизация выключена · не отправлено: 0');
    expect(header()).not.toContain('Сеть есть');
    expect(list()).not.toContain(OFF);
    expect(header()).toContain('Сохранено на планшете');
    const action = [...el.querySelectorAll('.top button, .top a')].find(b => b.textContent?.includes(OFF) || b.parentElement?.textContent?.includes(OFF) && b.closest('.sync-warning'));
    expect(action).toBeTruthy();
    await act(async () => { (action as HTMLElement).click(); });
    await until(() => !!el.querySelector('section[aria-label="Синхронизация"]'));
    expect(location.hash).toContain('settings');
    expect(el.querySelector('section[aria-label="Синхронизация"]')).toBeTruthy();
  });

  it('считает карты с неотправленными записями, а не сами записи и не справочники', async () => {
    await enableSync();
    const a = { ...newCase(), patientName: 'Тестовый Пёс' };
    const b = { ...newCase(), patientName: 'Тестовая Кошка', syncState: 'synced' as const };
    const c = { ...newCase(), patientName: 'Тестовый Отправленный', syncState: 'synced' as const };
    await db.cases.bulkPut([a, b, c]);
    await db.events.bulkPut([
      { ...meta(), caseId: a.id, number: 1, at: ago(1), text: 'Событие 1' },
      { ...meta(), caseId: a.id, number: 2, at: ago(1), text: 'Событие 2' },
      { ...meta(), caseId: b.id, number: 1, at: ago(1), text: 'Событие 3' },
      { ...meta(), caseId: c.id, number: 1, at: ago(1), text: 'Событие 4', syncState: 'synced' },
    ]);
    await db.breeds.put({ ...meta(), species: 'dog', name: 'Тестовая порода', isUserAdded: true, isActive: true, createdAt: ago(600), updatedAt: ago(600) });
    await mount(createElement(App));
    await until(() => header().includes('Не отправлено карт:'));
    expect(header()).toContain('Не отправлено карт: 2');
    expect(list()).not.toContain('Не отправлено карт: 2');
    expect(header()).not.toContain(OFF);
    const warnings = [...el.querySelectorAll('.sync-warning')];
    expect(warnings.length).toBe(1);
    for (const w of warnings) expect(w.classList.contains('stale')).toBe(false);

    await act(async () => {
      for (const t of SYNC_TABLES) await db.table(t).toCollection().modify({ syncState: 'synced' });
      await updateLocalSettings({ syncLastOkAt: new Date().toISOString() });
    });
    await until(() => !header().includes('Не отправлено карт:'));
    expect(el.textContent).not.toContain('Не отправлено карт:');
    expect(el.querySelector('.sync-warning')).toBeNull();
    expect(el.querySelector('.net')?.textContent).toContain('синхр. ✓');
  });

  it('самая старая неотправленная запись старше часа делает предупреждение янтарным', async () => {
    await enableSync();
    const c = newCase();
    await db.cases.put(c);
    await db.events.put({ ...meta(), createdAt: ago(61), updatedAt: ago(61), caseId: c.id, number: 1, at: ago(61), text: 'Старое событие' });
    await mount(createElement(App));
    await until(() => header().includes('Не отправлено карт: 1'));
    const warnings = [...el.querySelectorAll('.sync-warning')];
    expect(warnings.length).toBe(1);
    for (const w of warnings) {
      expect(w.textContent).toContain('Не отправлено карт: 1');
      expect(w.classList.contains('stale')).toBe(true);
    }
  });
});

describe('постоянное хранилище', () => {
  it.each([true, false])('вызывает persist и показывает результат %s в настройках', async granted => {
    storage.persist.mockResolvedValue(granted);
    await expect(requestPersist()).resolves.toBe(granted);
    expect(storage.persist).toHaveBeenCalledTimes(1);
    await mount(createElement(SyncSection), '#/settings');
    const expected = `Хранилище защищено от автоочистки: ${granted ? 'да' : 'нет'}`;
    await until(() => !!el.textContent?.includes(expected));
    expect(el.textContent).toContain(expected);
  });

  it('не падает без API и показывает, что хранилище не защищено', async () => {
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'test' });
    await expect(requestPersist()).resolves.toBeNull();
    await mount(createElement(SyncSection), '#/settings');
    await until(() => !!el.textContent?.includes('Хранилище защищено от автоочистки: нет'));
    expect(el.textContent).toContain('Хранилище защищено от автоочистки: нет');
  });

  it('отказ persist не вызывает ошибку', async () => {
    storage.persist.mockRejectedValueOnce(new Error('denied'));
    await expect(requestPersist()).resolves.toBeNull();
  });
});

describe('экспорт всех карт', () => {
  it('скачивает все карты и связанные записи без токенов и настроек входа', async () => {
    await updateLocalSettings({
      syncProvider: 'icu', syncEnabled: false, syncUrl: 'https://private-login.example',
      syncEmail: 'fake-login@example.com', syncRefreshToken: 'FAKE_REFRESH_SECRET',
      syncAnonKey: 'FAKE_ANON_SECRET', recognitionApiKey: 'FAKE_API_SECRET',
    });
    const a = { ...newCase(), patientName: 'Вымышленный Первый' };
    const b = { ...newCase(), patientName: 'Вымышленная Вторая', species: 'cat' as const, syncState: 'synced' as const };
    const deleted = { ...newCase(), patientName: 'Вымышленный Удалённый', deletedAt: new Date().toISOString() };
    await db.cases.bulkPut([a, b, deleted]);
    await db.events.put({ ...meta(), caseId: a.id, number: 1, at: new Date().toISOString(), text: 'Вымышленное событие' });
    await db.vitals.put({ ...meta(), caseId: b.id, at: new Date().toISOString(), hr: 123 });
    await db.cases.put({ ...a, id: 'legacy-secret-case', syncRefreshToken: 'FAKE_NESTED_SECRET', password: 'FAKE_PASSWORD' } as never);

    let blob: Blob | null = null;
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => { blob = b as Blob; return 'blob:fake'; });
    URL.revokeObjectURL = vi.fn();
    let downloaded = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.download; });

    await mount(createElement(SyncSection), '#/settings');
    const button = () => [...el.querySelectorAll('button')].find(b => b.textContent === 'Сохранить все карты в файл');
    expect(button()).toBeTruthy();
    await act(async () => { button()!.click(); });
    await until(() => !!downloaded);
    expect(downloaded).toMatch(/\.json$/);
    expect(blob).not.toBeNull();
    const json = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob!);
    });
    const data = JSON.parse(json);
    const tables = data.tables ?? data;
    expect(tables.cases.map((c: { id: string }) => c.id).sort()).toEqual([a.id, b.id, deleted.id, 'legacy-secret-case'].sort());
    expect(tables.events[0].text).toBe('Вымышленное событие');
    expect(tables.vitals[0].hr).toBe(123);
    for (const secret of ['syncRefreshToken', 'syncAnonKey', 'recognitionApiKey', 'localSettings', 'FAKE_REFRESH_SECRET', 'FAKE_ANON_SECRET', 'FAKE_API_SECRET', 'FAKE_NESTED_SECRET', 'FAKE_PASSWORD', 'fake-login@example.com', 'private-login.example'])
      expect(json).not.toContain(secret);
    expect(await db.cases.count()).toBe(4);
    expect((await db.cases.get(a.id))!.syncState).toBe('pending');
  });
});

describe('первая синхронизация и большая очередь', () => {
  function clinicServer() {
    const rows = new Map<string, RemoteRow>();
    const batches: RemoteRow[][] = [];
    let clock = 0;
    const cmp = (a: RemoteRow, b: RemoteRow) => {
      if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at ? 1 : -1;
      if (a.version !== b.version) return a.version > b.version ? 1 : -1;
      return a.device_id === b.device_id ? 0 : a.device_id > b.device_id ? 1 : -1;
    };
    const client: SyncClient = {
      async push(batch) {
        batches.push(structuredClone(batch));
        const rejected: string[] = [];
        for (const r of batch) {
          const k = `${r.tbl}:${r.id}`;
          const prev = rows.get(k);
          const c = prev ? cmp(r, prev) : 1;
          if (c < 0) rejected.push(k);
          if (c > 0) rows.set(k, { ...r, server_updated_at: new Date(Date.UTC(2026, 11, 1) + ++clock * 1000).toISOString() });
        }
        return rejected;
      },
      async pull(table, since, limit) {
        return [...rows.values()]
          .filter(r => (table === 'cases') === (r.tbl === 'cases') && (!since || r.server_updated_at! > since))
          .sort((a, b) => a.server_updated_at!.localeCompare(b.server_updated_at!)).slice(0, limit);
      },
    };
    transport.signIn = async () => ({ accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: Date.now() + 3_600_000 });
    transport.client = () => client;
    return { rows, batches, client };
  }

  it('при первом входе старая локальная карта не затирает свежую с другого устройства; локальная более свежая сохраняется', async () => {
    const srv = clinicServer();
    const make = (id: string, patientName: string, time: string, version: number, deviceId: string) =>
      ({ ...newCase(), id, patientName, createdAt: time, updatedAt: time, version, deviceId });
    const old = '2026-12-01T10:00:00.000Z', fresh = '2026-12-20T10:00:00.000Z';

    // Локальная старая карта может иметь больший номер версии: первым сравнивается время.
    const localOld = make('remote-wins', 'Вымышленная старая карта', old, 9, 'z-device');
    const remoteNew = make('remote-wins', 'Вымышленная свежая карта', fresh, 2, 'a-device');
    const localNew = make('local-wins', 'Вымышленная локальная свежая', fresh, 2, 'a-device');
    const remoteOld = make('local-wins', 'Вымышленная серверная старая', old, 9, 'z-device');
    const localVersion = make('version-wins', 'Вымышленная версия 1', old, 1, 'z-device');
    const remoteVersion = make('version-wins', 'Вымышленная версия 2', old, 2, 'a-device');
    const localDevice = make('device-wins', 'Вымышленное устройство a', old, 2, 'a-device');
    const remoteDevice = make('device-wins', 'Вымышленное устройство z', old, 2, 'z-device');

    await db.cases.bulkPut([localOld, localNew, localVersion, localDevice]);
    await srv.client.push([remoteNew, remoteOld, remoteVersion, remoteDevice].map(c => toRemote('cases', c as never)));
    srv.batches.length = 0;

    expect(await runSync()).toBeNull();
    expect(srv.batches).toHaveLength(0);
    await syncSignIn('fake@example.com', 'fake-password', { url: 'https://icu.example' });
    expect((await db.cases.get(localOld.id))!.updatedAt).toBe(old);
    const result = await runSync({ manual: true });
    expect(result?.failed).toEqual([]);

    const expected: Record<string, string> = {
      'remote-wins': remoteNew.patientName,
      'local-wins': localNew.patientName,
      'version-wins': remoteVersion.patientName,
      'device-wins': remoteDevice.patientName,
    };
    for (const [id, name] of Object.entries(expected)) {
      expect(srv.rows.get(`cases:${id}`)!.data.patientName).toBe(name);
      expect((await db.cases.get(id))!.patientName).toBe(name);
      expect((await db.cases.get(id))!.syncState).toBe('synced');
    }
    expect((await db.audit.toArray()).some(a => a.entityId === 'remote-wins' && a.oldValue?.includes(localOld.patientName))).toBe(true);
    expect(await countPending()).toBe(0);

    // Устаревшая запись, пришедшая позже с сервера, тоже не затирает свежую локальную.
    await syncOnce({
      push: async () => [],
      pull: async table => table === 'cases' ? [{ ...toRemote('cases', localOld as never), server_updated_at: '2026-12-29T00:00:00.000Z' }] : [],
    }, null);
    expect((await db.cases.get('remote-wins'))!.patientName).toBe(remoteNew.patientName);
    expect(await db.cases.count()).toBe(4);
  });

  it('очередь из 450 карт уходит пачками по 200 и не задваивает список карт', async () => {
    const srv = clinicServer();
    const cases = Array.from({ length: 450 }, (_, i) => ({
      ...newCase(), id: `fake-case-${String(i).padStart(3, '0')}`, patientName: `Вымышленный пациент ${i}`,
    }));
    await db.cases.bulkPut(cases);
    await syncSignIn('fake@example.com', 'fake-password', { url: 'https://icu.example' });
    const first = await runSync({ manual: true });
    expect(first?.failed).toEqual([]);
    const caseBatches = srv.batches.filter(b => b[0]?.tbl === 'cases');
    expect(caseBatches.map(b => b.length)).toEqual([200, 200, 50]);
    expect(new Set(caseBatches.flat().map(r => r.id)).size).toBe(450);
    expect([...srv.rows.values()].filter(r => r.tbl === 'cases')).toHaveLength(450);
    expect(await countPending()).toBe(0);

    // Повторная полная отправка тех же карт.
    await queueAllForSend();
    srv.batches.length = 0;
    const second = await runSync({ manual: true });
    expect(second?.failed).toEqual([]);
    expect(srv.batches.filter(b => b[0]?.tbl === 'cases').map(b => b.length)).toEqual([200, 200, 50]);
    expect(await countPending()).toBe(0);
    expect((await db.cases.toArray()).every(c => c.syncState === 'synced')).toBe(true);
    expect(await db.cases.count()).toBe(450);

    await mount(createElement(App));
    await until(() => el.querySelectorAll('.casecard').length === 450);
    const names = [...el.querySelectorAll('.casecard b')].map(b => b.textContent);
    expect(names).toHaveLength(450);
    expect(new Set(names).size).toBe(450);
  }, 20_000);
});
