// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { parseDictation } from '../core/dictation';
import { DictationSheet } from './DictationSheet';
import { saveDictation } from './dictationSave';
import { upsertVitalTick } from '../db/db';
import { saveVitalWithCase } from './vitalWithCase';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const close = vi.fn();
const phrase = 'ввёл пропофол 2 мг/кг, ввёл цефтриаксон 500 мг внутривенно, пульс 130, сатурация 99';
const fail = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  location.hash = '#/case/c-dict/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-dict', patientName: 'Тест', stage: 'maintenance', weightKg: '10' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  close.mockClear();
});
afterEach(async () => {
  db.vitals.hook('creating').unsubscribe(fail);
  await act(async () => root.unmount());
  el.remove();
  location.hash = '';
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('Не дождались ожидаемого состояния: ' + document.body.textContent);
}
async function prepare() {
  const c = (await db.cases.get('c-dict'))!;
  await act(async () => root.render(createElement(DictationSheet, { c, onClose: close, onSaved: vi.fn() })));
  await tick(); await tick(); await tick();
  const input = document.querySelector<HTMLInputElement>('#dc-text')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, phrase);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = (scope: ParentNode, text: string) => {
    const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
    if (!b) throw new Error('Нет кнопки: ' + text + ' / ' + document.body.textContent);
    return b;
  };
  await act(async () => button(document, 'Разобрать').click());
  const rows = () => document.querySelectorAll('.dc-sheet .vrow');
  await act(async () => button(rows()[0], 'в/в').click());
  await act(async () => button(rows()[1], 'Не записывать').click());
  for (const b of [...document.querySelectorAll<HTMLButtonElement>('.dc-sheet button')]) {
    if (b.textContent?.trim() === 'Принять поле') await act(async () => b.click());
  }
  const save = document.querySelector<HTMLButtonElement>('.dc-actions .btn.pri')!;
  expect(save.disabled, document.body.textContent ?? '').toBe(false);
  return save;
}
async function expectComplete() {
  const drugs = await db.drugAdmins.toArray();
  expect(drugs).toHaveLength(1);
  expect(drugs[0].drugNameSnapshot.toLowerCase()).toContain('пропофол');
  expect(drugs[0].doseValue.replace(',', '.')).toBe('2');
  const vitals = await db.vitals.toArray();
  expect(vitals).toHaveLength(1);
  expect(vitals[0]).toMatchObject({ hr: 130, spo2: 99 });
  expect(drugs[0].draftId).toBeTruthy();
  expect(vitals[0].draftId).toBe(drugs[0].draftId);
}

describe('атомарное сохранение диктовки', () => {
  it('при отказе обновления существующих показателей не оставляет частичных записей', async () => {
    const c = (await db.cases.get('c-dict'))!;
    const at = '2026-12-30T12:00:00.000Z';
    await upsertVitalTick({ caseId: c.id, at, patch: { hr: 100 } });
    const before = {
      cases: await db.cases.toArray(), drugs: await db.drugAdmins.toArray(),
      vitals: await db.vitals.toArray(), events: await db.events.toArray(), audit: await db.audit.toArray(),
    };
    const items = parseDictation('ввёл пропофол 2 мг/кг внутривенно, поставил катетер').items;
    const p = { c, items, at, phase: 'maintenance' as const, vitals: { values: { hr: '130', spo2: '99' }, mapManual: false }, draftId: 'draft-existing' };
    db.vitals.hook('updating', fail);
    try {
      await expect(saveDictation(p)).rejects.toThrow();
    } finally {
      db.vitals.hook('updating').unsubscribe(fail);
    }
    expect({
      cases: await db.cases.toArray(), drugs: await db.drugAdmins.toArray(),
      vitals: await db.vitals.toArray(), events: await db.events.toArray(), audit: await db.audit.toArray(),
    }).toEqual(before);

    await saveDictation(p);
    await expectComplete();
    expect((await db.cases.get(c.id))?.induction?.notes).toContain('катетер установлен');
  });

  it('быстрая запись сохраняет показатели и карту вместе и не повторяет сохранённый черновик', async () => {
    const opts = { caseId: 'c-dict', at: '2026-12-30T12:00:00.000Z', patch: { hr: 130 }, draftId: 'quick-1' };
    const failCase = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
    db.cases.hook('updating', failCase);
    try {
      await expect(saveVitalWithCase(opts, () => ({ maintenanceGas: 'sevo' }))).rejects.toThrow();
    } finally {
      db.cases.hook('updating').unsubscribe(failCase);
    }
    expect(await db.vitals.count()).toBe(0);
    expect((await db.cases.get('c-dict'))?.maintenanceGas).not.toBe('sevo');

    await saveVitalWithCase(opts, () => ({ maintenanceGas: 'sevo' }));
    expect(await db.vitals.toArray()).toEqual([expect.objectContaining({ hr: 130, draftId: 'quick-1' })]);
    expect((await db.cases.get('c-dict'))?.maintenanceGas).toBe('sevo');

    const auditCount = await db.audit.count();
    await saveVitalWithCase({ ...opts, at: '2026-12-30T12:05:00.000Z' }, () => ({ maintenanceGas: 'iso' }));
    expect(await db.vitals.count()).toBe(1);
    expect(await db.audit.count()).toBe(auditCount);
    expect((await db.cases.get('c-dict'))?.maintenanceGas).toBe('sevo');
  });

  it('при отказе записи показателей ничего не записывает; повтор сохраняет один препарат и все данные', async () => {
    const save = await prepare();
    const beforeCase = await db.cases.get('c-dict');
    const beforeAudit = await db.audit.toArray();
    db.vitals.hook('creating', fail);

    await act(async () => save.click());
    await waitFor(() => !!document.querySelector('[role="alert"]'));
    expect(await db.drugAdmins.count()).toBe(0);
    expect(await db.vitals.count()).toBe(0);
    expect(await db.cases.get('c-dict')).toEqual(beforeCase);
    expect(await db.audit.toArray()).toEqual(beforeAudit);
    expect(close).not.toHaveBeenCalled();

    db.vitals.hook('creating').unsubscribe(fail);
    await act(async () => save.click());
    await waitFor(() => close.mock.calls.length === 1);
    await expectComplete();
  });

  it('двойное нажатие сохранения создаёт одну запись препарата', async () => {
    const save = await prepare();
    await act(async () => { save.click(); save.click(); });
    await waitFor(() => close.mock.calls.length === 1);
    await expectComplete();
  });

  it('повтор с тем же id черновика не дублирует препараты и события карты', async () => {
    const c = (await db.cases.get('c-dict'))!;
    const items = parseDictation('ввёл пропофол 2 мг/кг внутривенно, поставил катетер').items;
    expect(items.some(i => i.kind === 'time' && i.event === 'catheter')).toBe(true);
    const p = {
      c, items, at: '2026-12-30T12:00:00.000Z', phase: 'maintenance' as const,
      vitals: { values: { hr: '130', spo2: '99' }, mapManual: false }, draftId: 'draft-1',
    };
    db.vitals.hook('creating', fail);
    await expect(saveDictation(p)).rejects.toThrow();
    expect(await db.drugAdmins.count()).toBe(0);
    expect(await db.cases.get('c-dict')).toEqual(c);

    db.vitals.hook('creating').unsubscribe(fail);
    await Promise.all([saveDictation(p), saveDictation(p)]);
    const savedCase = await db.cases.get('c-dict');
    await saveDictation(p);
    expect((await db.cases.get('c-dict'))?.induction).toEqual(savedCase?.induction);
    expect(savedCase?.induction?.notes).toContain('катетер установлен');
    await expectComplete();
  });
});
