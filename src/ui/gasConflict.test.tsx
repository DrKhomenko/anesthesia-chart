// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, upsertVitalTick, type VitalFields } from '../db/db';
import { entryFieldOrder } from '../core/quickEntry';
import type { GasChoice } from '../core/gas';
import { QuickEntrySheet, type QuickEntryState } from './QuickEntrySheet';
import { DictationSheet } from './DictationSheet';
import { draftScope } from './domDraft';
import { readQeDraft } from './qeDraft';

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
    caseId: 'c-gas',
    onGasChange: change,
    onConfirm: (p: Partial<VitalFields>, t: string, gasReplacement?: string) => { saved.push(p); pending = upsertVitalTick({ caseId: 'c-gas', at: t, patch: p, gasReplacement }); },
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

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('Не дождались ожидаемого состояния: ' + document.body.textContent);
}
const confirmation = () => document.querySelector<HTMLElement>('[role="alertdialog"]');

describe('подтверждение замены газа в той же минуте', () => {
  it.each([
    { initial: { sevoPct: 2.1, hr: 90 } as Partial<VitalFields>, gas: 'none' as GasChoice, values: { hr: '123' } as Record<string, string>,
      message: 'В эту минуту уже записан Sevo 2,1%. Заменить на «без газа»?' },
    { initial: { isoPct: 1.2, hr: 90 } as Partial<VitalFields>, gas: 'none' as GasChoice, values: { hr: '123' } as Record<string, string>,
      message: 'В эту минуту уже записан Iso 1,2%. Заменить на «без газа»?' },
    { initial: { gas: 'none', hr: 90 } as Partial<VitalFields>, gas: 'sevo' as GasChoice, values: { hr: '123', sevoPct: '1,8' } as Record<string, string>,
      message: 'В эту минуту уже записано «без газа». Заменить на Sevo 1,8%?' },
    { initial: { gas: 'none', hr: 90 } as Partial<VitalFields>, gas: 'iso' as GasChoice, values: { hr: '123', isoPct: '1,1' } as Record<string, string>,
      message: 'В эту минуту уже записано «без газа». Заменить на Iso 1,1%?' },
  ])('$message', async ({ initial, gas, values, message }) => {
    const before = await upsertVitalTick({ caseId: 'c-gas', at, patch: initial });
    const audit = await db.audit.toArray();
    const f = await open({ gas, initialDraft: values });
    await click('1', document.querySelector('.qe-keys')!);
    await tick();
    const shown = document.querySelector('.qe-val')?.textContent;
    const draft = storedDraft()?.data;

    await save();
    await waitFor(() => !!confirmation());
    expect(confirmation()?.textContent).toContain(message);
    expect(await db.vitals.get(before.id)).toEqual(before);

    await click('Отмена', confirmation()!);
    await tick();
    expect(confirmation()).toBeNull();
    expect(document.querySelector('[role="dialog"][aria-label="Новая запись"]')).not.toBeNull();
    expect(document.querySelector('.qe-val')?.textContent).toBe(shown);
    expect(document.querySelector('.qe-gas-seg .on')?.textContent).toBe(gas === 'none' ? 'Без газа' : gas === 'sevo' ? 'Sevo' : 'Iso');
    expect(storedDraft()?.data).toEqual(draft);
    expect(f.saved).toHaveLength(0);
    expect(await db.vitals.get(before.id)).toEqual(before);
    expect(await db.audit.toArray()).toEqual(audit);

    await save();
    await waitFor(() => !!confirmation());
    await click('Заменить', confirmation()!);
    await waitFor(() => f.saved.length === 1);
    await f.done();
    const after = (await db.vitals.get(before.id))!;
    expect(after.gas).toBe(gas);
    if (gas === 'none') {
      expect(after.sevoPct ?? null).toBeNull();
      expect(after.isoPct ?? null).toBeNull();
    } else {
      expect(after[gas === 'sevo' ? 'sevoPct' : 'isoPct']).toBe(gas === 'sevo' ? 1.8 : 1.1);
    }
  });

  it('совместимые записи и другая минута сохраняются без подтверждения', async () => {
    await upsertVitalTick({ caseId: 'c-gas', at, patch: { sevoPct: 2.1 } });
    const f = await open({ gas: 'none', at: '2026-12-30T12:01:00.000Z', initialDraft: { hr: '100' } });
    await save();
    await waitFor(() => f.saved.length === 1);
    await f.done();
    expect(confirmation()).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(el);
    const g = await open({ gas: 'sevo', initialDraft: { sevoPct: '2,2' } });
    await save();
    await waitFor(() => g.saved.length === 1);
    await g.done();
    expect(confirmation()).toBeNull();
    expect(await db.vitals.count()).toBe(2);
  });

  it('база не заменяет противоречащие данные без подтверждения', async () => {
    const before = await upsertVitalTick({ caseId: 'c-gas', at, patch: { sevoPct: 2.1 } });
    await expect(upsertVitalTick({ caseId: 'c-gas', at, patch: none })).rejects.toThrow('В эту минуту уже записан Sevo 2,1%');
    expect(await db.vitals.get(before.id)).toEqual(before);
  });

  it('диктовка спрашивает перед заменой и при отмене сохраняет введённое', async () => {
    const before = await upsertVitalTick({ caseId: 'c-gas', at: new Date(), patch: none });
    const c = (await db.cases.get('c-gas'))!;
    const close = vi.fn();
    await act(async () => root.render(createElement(DictationSheet, { c, onClose: close, onSaved: vi.fn() })));
    const input = document.querySelector<HTMLInputElement>('#dc-text')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'пульс 120 сево 2,1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Разобрать');
    const confirm = () => document.querySelector<HTMLButtonElement>('.dc-actions .btn.pri')!;
    await act(async () => confirm().click());
    await waitFor(() => !!confirmation());
    expect(confirmation()?.textContent).toContain('В эту минуту уже записано «без газа». Заменить на Sevo 2,1%?');

    await click('Отмена', confirmation()!);
    await tick();
    expect(confirmation()).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('сево 2,1');
    expect(await db.vitals.get(before.id)).toEqual(before);

    await act(async () => confirm().click());
    await waitFor(() => !!confirmation());
    await click('Заменить', confirmation()!);
    await waitFor(() => close.mock.calls.length === 1);
    expect(await db.vitals.get(before.id)).toMatchObject({ gas: 'sevo', sevoPct: 2.1, hr: 120 });
  });

  it('явно показывает запомненный вариант «Без газа» и позволяет выбрать газ', async () => {
    await open({ gas: 'none' });
    expect(document.querySelector('.qe-gas')?.textContent).toContain('Выбрано «Без газа»');
    expect(document.querySelector('.qe-gas')?.textContent).toContain('запомнено');
    expect(document.querySelector('.qe-gas-seg .on')?.getAttribute('aria-pressed')).toBe('true');
    await gasButton('Sevo');
    expect(document.querySelector('.qe-gas')?.textContent).not.toContain('Выбрано «Без газа»');
  });
});
