// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, recalcAdmin, type VitalTick } from '../db/db';
import { App } from './App';
import { MaintenanceScreen } from './MaintenanceScreen';
import { resetUnsavedForTests } from './unsaved';

const ctl = vi.hoisted(() => ({ hold: false, update: (() => {}) as () => void, time: '' }));
vi.mock('dexie-react-hooks', async orig => {
  const real = await orig<typeof import('dexie-react-hooks')>();
  const React = await import('react');
  return { ...real, useLiveQuery: (...args: Parameters<typeof real.useLiveQuery>) => {
    const value = real.useLiveQuery(...args);
    const [, set] = React.useState(0);
    const rows = Array.isArray(value) ? value as VitalTick[] : null;
    const isVitals = !!rows?.length && rows[0]?.caseId === 'reg' && 'at' in rows[0];
    const ref = React.useRef<unknown>(undefined);
    if (isVitals && !ctl.hold) ref.current = value;
    if (isVitals) ctl.update = () => set((x: number) => x + 1);
    return isVitals && ctl.hold ? ref.current : value;
  } };
});
vi.mock('./QuickEntrySheet', async () => {
  const React = await import('react');
  return { QuickEntrySheet: ({ onConfirm, state }: { onConfirm: (p: object, at: string) => void; state: { at: string } }) =>
    React.createElement('button', { className: 'test-save-vital', onClick: () => onConfirm({ hr: 125 }, ctl.time || state.at) }, 'Сохранить тест') };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let el: HTMLDivElement;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
async function until(pred: () => boolean) { for (let i = 0; i < 80 && !pred(); i++) await tick(); expect(pred()).toBe(true); }
let assign: ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>; 
let failWrite = false;
const fault = () => { if (failWrite) throw new Error('QuotaExceededError'); };
const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  ctl.hold = false; ctl.time = ''; failWrite = false;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  await db.delete(); await db.open();
  const c = { ...newCase(), id: 'reg', patientName: 'Тестовый пациент', stage: 'maintenance' as const, weightKg: '10' };
  await db.cases.put(c);
  const base = Date.now() - 60 * 60000;
  await db.vitals.bulkPut(Array.from({ length: 32 }, (_, i) => ({ ...meta(), id: 'v' + i, caseId: 'reg', at: new Date(base + i * 60000).toISOString(), hr: 90 + (i % 10) })));
  await db.drugAdmins.put({ ...recalcAdmin({ ...newNamedDrugAdmin(c, 'Тестовый препарат'), phase: 'premed', doseValue: '2', concentration: 10, concentrationUnit: 'mg/ml', manualOverride: true, volumeMl: 5, overrideReason: '' }, '10'), id: 'drug' });
  el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = '';
  db.drugAdmins.hook('updating').unsubscribe(fault);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (originalLocation) Object.defineProperty(window, 'location', originalLocation);
  location.hash = '';
});

it.each([false, true])('новая запись сразу выбрана и показана в «Минуте» (раннее время: %s)', async early => {
  await act(async () => root!.render(createElement(MaintenanceScreen, { id: 'reg', onSaved() {} })));
  await until(() => el.querySelectorAll('table.vtable tbody tr').length === 32 && !!el.querySelector('table.vtable tr.on'));
  ctl.time = early ? new Date(Date.now() - 90 * 60000).toISOString() : new Date().toISOString();
  ctl.hold = true;
  await act(async () => { el.querySelector<HTMLButtonElement>('.bar-main')!.click(); });
  await until(() => !!document.querySelector('.test-save-vital'));
  await act(async () => { document.querySelector<HTMLButtonElement>('.test-save-vital')!.click(); });
  await until(() => !document.querySelector('.test-save-vital'));
  expect(el.querySelector('.minute-card .mins')?.textContent).toBe('125');
  await act(async () => { ctl.hold = false; ctl.update(); });
  await until(() => el.querySelectorAll('table.vtable tbody tr').length === 33);
  await tick();
  expect(el.querySelector('.minute-card .mins')?.textContent).toBe('125');
  const selected = el.querySelector('table.vtable tbody tr.on');
  expect(selected?.querySelectorAll('td')[1]?.textContent).toBe('125');
  const old = [...el.querySelectorAll<HTMLElement>('table.vtable tbody tr')].find(r => r !== selected)!;
  await act(async () => { old.click(); });
  expect(el.querySelector('.minute-card .mins')?.textContent).toBe(old.querySelectorAll('td')[1]?.textContent);
});

function input(label: string): HTMLInputElement {
  const l = [...el.querySelectorAll('label.field')].find(x => {
    const t = x.querySelector('.fl')?.textContent ?? '';
    return label === 'Концентрация' ? t.startsWith('Концентрация,') : t === label;
  });
  expect(l, label).toBeTruthy();
  return l!.querySelector('input')!;
}
async function enter(label: string, value: string, blur = true) {
  const f = input(label);
  await act(async () => {
    f.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(f, value);
    f.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (blur) await act(async () => { f.blur(); });
}

async function openDrug() {
  location.hash = '#/case/reg/premed';
  const loc = window.location;
  const fake = {
    get hash() { return loc.hash; },
    set hash(v: string) { loc.hash = v; },
    get hostname() { return loc.hostname; },
    get href() { return loc.href; },
    get origin() { return loc.origin; },
    get pathname() { return loc.pathname; },
    get search() { return loc.search; },
    get protocol() { return loc.protocol; },
    assign: (...args: unknown[]) => assign(...args),
    toString: () => loc.toString(),
  };
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: fake });
  vi.stubGlobal('location', fake);
  await act(async () => root!.render(createElement(App)));
  await until(() => [...el.querySelectorAll('button.prow')].some(b => b.textContent?.includes('Тестовый препарат')));
  await act(async () => { [...el.querySelectorAll<HTMLButtonElement>('button.prow')].find(b => b.textContent?.includes('Тестовый препарат'))!.click(); });
  await until(() => [...el.querySelectorAll('label.field .fl')].some(x => x.textContent === 'Причина правки'));
}

async function navigate() {
  const b = [...el.querySelectorAll<HTMLButtonElement>('.hdr button')].find(x => x.textContent === 'Стационар/ОРИТ')!;
  await act(async () => { b.click(); });
}

it('переход в ОРИТ ждёт сохранения объёма, причины и концентрации', async () => {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const snapshots: Promise<unknown>[] = [];
  assign = vi.fn(() => { snapshots.push(db.drugAdmins.get('drug')); });
  await openDrug();
  const original = db.drugAdmins.get.bind(db.drugAdmins);
  let delay = true;
  vi.spyOn(db.drugAdmins, 'get').mockImplementation(((id: string) => {
    if (id === 'drug' && delay && !Dexie.currentTransaction) {
      return Dexie.Promise.resolve(gate).then(() => original(id));
    }
    return original(id);
  }) as typeof db.drugAdmins.get);

  try {
    await enter('Объём, мл', '8');
    await enter('Причина правки', 'тестовая причина');
    await enter('Концентрация', '12,5', false);
    await navigate();
    await tick(); await tick();
    expect(assign).not.toHaveBeenCalled();
  } finally {
    delay = false;
    await act(async () => { release(); });
  }
  await until(() => assign.mock.calls.length > 0);
  expect(await snapshots[0]).toMatchObject({ volumeMl: 8, overrideReason: 'тестовая причина', concentration: 12.5 });
});

it('ошибка записи препарата запрещает переход в ОРИТ и показывает предупреждение', async () => {
  assign = vi.fn();
  await openDrug();
  failWrite = true;
  db.drugAdmins.hook('updating', fault);
  await enter('Объём, мл', '9');
  await navigate();
  for (let i = 0; i < 6; i++) await tick();
  expect(assign).not.toHaveBeenCalled();
  expect(el.textContent).toContain('Не сохранено');
  expect((await db.drugAdmins.get('drug'))?.volumeMl).toBe(5);

  await navigate();
  for (let i = 0; i < 4; i++) await tick();
  expect(assign).not.toHaveBeenCalled();
});
