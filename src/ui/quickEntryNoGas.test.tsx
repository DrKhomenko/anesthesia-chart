// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, upsertVitalTick, type VitalFields } from '../db/db';
import { entryFieldOrder } from '../core/quickEntry';
import { buildSeries } from '../core/report';
import { formatTickGas, gasColumnLabel, gasConflict, resolveCaseGas, type GasId } from '../core/gas';
import { fmt } from '../core/logic';
import { QuickEntrySheet, type QuickEntryState } from './QuickEntrySheet';
import { PrintView } from './PrintView';
import { draftScope } from './domDraft';
import { readQeDraft } from './qeDraft';
import { saveDictation } from './dictationSave';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let el: HTMLDivElement;
const at = '2026-12-30T12:00:00.000Z';

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-gas', patientName: 'Тест' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });

async function open(over: Partial<QuickEntryState> = {}) {
  const gas = over.gas === undefined ? 'sevo' : over.gas;
  const saved: Partial<VitalFields>[] = [];
  const change = vi.fn();
  let pending: Promise<unknown> = Promise.resolve();
  await act(async () => root.render(createElement(QuickEntrySheet, {
    state: { at, gas, fields: entryFieldOrder({ gas }), ...over },
    onCancel: vi.fn(),
    onGasChange: change,
    onConfirm: (p, t) => { saved.push(p); pending = upsertVitalTick({ caseId: 'c-gas', at: t, patch: p }); },
  })));
  return { saved, change, done: () => act(async () => { await pending; }) };
}

async function click(text: string, scope = document.body as ParentNode) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки: ' + text);
  await act(async () => b.click());
}
const gasButton = (text: string) => click(text, document.querySelector('.qe-gas-seg')!);
const save = () => click('Сохранить');
const storedDraft = () => readQeDraft('qe|' + draftScope());
const none = { gas: 'none' } as Partial<VitalFields>;

describe('«Без газа» в новой записи', () => {
  it('сохраняет явный gas: none и остальные показатели', async () => {
    const f = await open({
      gas: null,
      initialDraft: { hr: '123', spo2: '98', nibpSys: '110', nibpDia: '70', etco2: '35', rr: '16', tempC: '37,8' },
      previous: { sevoPct: 2, isoPct: 1 },
    });
    await save();
    expect(f.saved).toHaveLength(0);
    expect(document.querySelector('.qe-gas')?.textContent).toContain('Не сохранено: выберите газ');

    await gasButton('Без газа');
    expect(f.change).toHaveBeenCalledWith('none');
    await save(); await f.done();

    const rows = await db.vitals.where('caseId').equals('c-gas').toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gas: 'none', hr: 123, spo2: 98, sys: 110, dia: 70, etco2: 35, rr: 16, tempC: 37.8 });
    expect(rows[0].sevoPct).toBeUndefined();
    expect(rows[0].isoPct).toBeUndefined();
    expect(buildSeries(rows).find(s => s.key === 'hr')?.points[0].v).toBe(123);
    expect(resolveCaseGas({ maintenanceGas: 'none', inductionGas: 'sevo', defaultGas: 'iso' })).toBe('none');
    expect(formatTickGas(rows[0], fmt)).toBe('без газа');
  });

  it('скрывает газовые поля, когда следующая запись открывается без газа', async () => {
    await open({ gas: 'none' as GasId, previous: { hr: 100, sevoPct: 2, isoPct: 1, fio2: 80 } });
    expect(document.querySelector('.qe-gas-seg .on')?.textContent).toBe('Без газа');
    const labels: string[] = [];
    const total = Number(document.querySelector('.qe-step')?.textContent?.match(/из\s*(\d+)/)?.[1] ?? 0);
    for (let i = 0; i < total; i++) {
      labels.push(document.querySelector('.qe-body .qe-fl')?.textContent ?? '');
      const next = [...document.querySelectorAll<HTMLButtonElement>('.qe-nav button')].find(b => b.textContent?.includes('Далее'));
      if (i < total - 1 && next) await act(async () => next.click());
    }
    expect(labels.some(l => l.includes('ЧСС'))).toBe(true);
    expect(labels.some(l => l.includes('FiO₂'))).toBe(true);
    expect(labels.some(l => /Sevo|Iso|MAC|МАК/.test(l))).toBe(false);
  });

  it('при переходе с Sevo на «Без газа» удаляет введённый газ из черновика и сохранения', async () => {
    const f = await open({
      gas: 'sevo', startKey: 'sevoPct',
      initialDraft: { hr: '120', sevoPct: '2,2', isoPct: '1,1' },
      previous: { sevoPct: 2.5 },
    });
    expect(document.querySelector('.qe-body .qe-fl')?.textContent).toContain('Sevo');
    await click('1', document.querySelector('.qe-keys')!);
    await tick();
    expect(storedDraft()?.data.draft.sevoPct).toBeTruthy();

    await gasButton('Без газа');
    await tick();
    expect(document.querySelector('.qe-body .qe-fl')?.textContent ?? '').not.toMatch(/Sevo|Iso/);
    const d = storedDraft()?.data;
    expect(d?.gas).toBe('none');
    expect(d?.draft.sevoPct ?? '').toBe('');
    expect(d?.draft.isoPct ?? '').toBe('');

    await save(); await f.done();
    const row = (await db.vitals.where('caseId').equals('c-gas').toArray())[0];
    expect(row).toMatchObject({ gas: 'none', hr: 120 });
    expect(row.sevoPct).toBeUndefined();
    expect(row.isoPct).toBeUndefined();
  });

  it('восстанавливает черновик без газа', async () => {
    await open({ gas: 'sevo', initialDraft: { hr: '111' } });
    await gasButton('Без газа');
    await act(async () => root.unmount());
    root = createRoot(el);
    const f = await open({ gas: 'sevo' });
    await act(async () => document.querySelector<HTMLButtonElement>('.draftbar-open')!.click());
    expect(document.querySelector('.qe-gas-seg .on')?.textContent).toBe('Без газа');
    await save(); await f.done();
    expect((await db.vitals.toArray())[0]).toMatchObject({ gas: 'none', hr: 111 });
  });

  it('при дополнении той же минуты не оставляет одновременно «без газа» и концентрацию газа', async () => {
    await upsertVitalTick({ caseId: 'c-gas', at, patch: { sevoPct: 2, hr: 90 } });
    const nonePatch = { ...none, spo2: 99 };
    const first = (await db.vitals.where('caseId').equals('c-gas').toArray())[0];
    const n = await upsertVitalTick({ caseId: 'c-gas', at, patch: nonePatch, gasReplacement: gasConflict(first, nonePatch)!.key });
    expect(n).toMatchObject({ gas: 'none', hr: 90, spo2: 99 });
    expect(n.sevoPct ?? null).toBeNull();

    const c = (await db.cases.get('c-gas'))!;
    await expect(saveDictation({ c, items: [], at, phase: 'maintenance', vitals: { values: { sevoPct: '2' }, mapManual: false } })).rejects.toThrow('В эту минуту уже записано «без газа»');
    expect(await db.vitals.get(n.id)).toEqual(n);

    const sevoPatch = { gas: 'sevo', sevoPct: 1.8 } as Partial<VitalFields>;
    const sevo = await upsertVitalTick({ caseId: 'c-gas', at, patch: sevoPatch, gasReplacement: gasConflict(n, sevoPatch)!.key });
    expect(sevo).toMatchObject({ gas: 'sevo', sevoPct: 1.8 });
  });

  it('печать показывает «без газа» и сохраняет прежние записи Sevo и Iso', async () => {
    const oldSevo = await upsertVitalTick({ caseId: 'c-gas', at: '2026-12-30T11:50:00.000Z', patch: { hr: 100, sevoPct: 2.2 } });
    const oldIso = await upsertVitalTick({ caseId: 'c-gas', at: '2026-12-30T11:51:00.000Z', patch: { hr: 101, isoPct: 1.2 } });
    const n = await upsertVitalTick({ caseId: 'c-gas', at, patch: { hr: 102, ...none } });

    await act(async () => root.render(createElement(PrintView, { id: 'c-gas' })));
    for (let i = 0; i < 50 && !el.textContent?.includes('102'); i++) await tick();

    const rows = [...el.querySelectorAll('tbody tr')];
    const cell = (hr: string) => rows.find(r => [...r.querySelectorAll('td')].some(td => td.textContent === hr))?.lastElementChild?.textContent;
    expect(cell('100')).toBe('Sevo 2,2');
    expect(cell('101')).toBe('Iso 1,2');
    expect(cell('102')).toBe('без газа');
    expect(await db.vitals.get(oldSevo.id)).toEqual(oldSevo);
    expect(await db.vitals.get(oldIso.id)).toEqual(oldIso);
    expect(gasColumnLabel([oldSevo], 'sevo')).toBe('Sevo');
    expect(gasColumnLabel([oldSevo, n], 'sevo')).toBe('Газ');
  });
});
