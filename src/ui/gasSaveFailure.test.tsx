// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, upsertVitalTick } from '../db/db';
import { MaintenanceScreen } from './MaintenanceScreen';
import { RecoveryScreen } from './RecoveryScreen';
import { DictationSheet } from './DictationSheet';
import { readQeDraft } from './qeDraft';

const control = vi.hoisted(() => ({ beforeWrite: null as null | (() => Promise<void>) }));
vi.mock('../db/db', async importOriginal => {
  const actual = await importOriginal<typeof import('../db/db')>();
  return {
    ...actual,
    upsertVitalTick: async (opts: Parameters<typeof actual.upsertVitalTick>[0]) => {
      if (control.beforeWrite) {
        const fn = control.beforeWrite;
        control.beforeWrite = null;
        await fn();
      }
      return actual.upsertVitalTick(opts);
    },
  };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  location.hash = '#/case/c-gas/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-gas', patientName: 'Тест', stage: 'maintenance', maintenanceGas: 'sevo' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  control.beforeWrite = null;
  onSaved.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
  location.hash = '';
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
async function waitFor(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await tick();
  }
  throw new Error('Не дождались ожидаемого состояния: ' + document.body.textContent);
}
async function click(text: string, scope: ParentNode = document.body) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки: ' + text);
  await act(async () => b.click());
}
const gasButton = (text: string) => click(text, document.querySelector('.qe-gas-seg')!);
const form = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Новая запись"]');
const confirmation = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const draft = () => readQeDraft('qe|c-gas')?.data;

async function renderScreen(screen: 'maintenance' | 'recovery') {
  await act(async () => root.render(createElement(screen === 'maintenance' ? MaintenanceScreen : RecoveryScreen, { id: 'c-gas', onSaved })));
  await waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '+ Запись'));
}
async function openEntry() {
  await click('+ Запись');
  await waitFor(() => !!form());
}

describe.each(['maintenance', 'recovery'] as const)('сохранение записи: %s', screen => {
  it('сохраняет черновик до успешной записи и оставляет его при отказе базы', async () => {
    const before = await upsertVitalTick({ caseId: 'c-gas', at: new Date(), patch: { sevoPct: 2.1 } });
    await renderScreen(screen);
    await openEntry();
    await click('1', document.querySelector('.qe-keys')!);
    await click('2', document.querySelector('.qe-keys')!);
    await click('0', document.querySelector('.qe-keys')!);
    await gasButton('Без газа');
    await tick();
    const entered = draft();
    expect(entered?.gas).toBe('none');

    await click('Сохранить', form()!);
    await waitFor(() => !!confirmation());

    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let started = false;
    control.beforeWrite = async () => {
      started = true;
      await gate;
      await db.vitals.update(before.id, { sevoPct: 3 });
    };
    await click('Заменить', confirmation()!);
    await waitFor(() => started);
    const during = draft();
    await act(async () => release());
    await waitFor(() => !!form()?.querySelector('[role="alert"]'));
    expect(during?.gas).toBe('none');
    expect(form()?.querySelector('[role="alert"]')?.textContent).toMatch(/[Нн]е сохран/);
    expect(form()?.querySelector('[role="alert"]')?.textContent).toContain('Sevo 3%');
    expect(draft()).toEqual(entered);
    expect((await db.vitals.get(before.id))?.sevoPct).toBe(3);
    expect((await db.cases.get('c-gas'))?.maintenanceGas).toBe('sevo');
    expect(onSaved.mock.calls[onSaved.mock.calls.length - 1]?.[0]).toBe('failed');

    await act(async () => root.unmount());
    root = createRoot(el);
    await renderScreen(screen);
    await openEntry();
    await act(async () => document.querySelector<HTMLButtonElement>('.qe-sheet .draftbar-open')!.click());
    expect(document.querySelector('.qe-gas-seg .on')?.textContent).toBe('Без газа');

    await click('Сохранить', form()!);
    await waitFor(() => !!confirmation());
    expect(confirmation()?.textContent).toContain('Sevo 3%');
    await click('Заменить', confirmation()!);
    await waitFor(() => !form());
    await waitFor(() => !draft());
    expect(await db.vitals.get(before.id)).toMatchObject({ gas: 'none' });
    expect((await db.vitals.get(before.id))?.hr).toBe(Number(entered?.draft.hr));
    await act(async () => { await new Promise(r => setTimeout(r, 450)); });
    expect((await db.cases.get('c-gas'))?.maintenanceGas).toBe('none');
  });

  it('запоминает выбранный газ только после сохранения записи', async () => {
    await upsertVitalTick({ caseId: 'c-gas', at: new Date(), patch: { sevoPct: 2.1 } });
    await renderScreen(screen);
    await openEntry();
    await gasButton('Без газа');
    await click('1', document.querySelector('.qe-keys')!);
    await click('Сохранить', form()!);
    await waitFor(() => !!confirmation());
    await click('Отмена', confirmation()!);
    await act(async () => { await new Promise(r => setTimeout(r, 450)); });
    expect(form()).not.toBeNull();
    expect((await db.cases.get('c-gas'))?.maintenanceGas).toBe('sevo');

    await click('Сохранить', form()!);
    await waitFor(() => !!confirmation());
    await click('Заменить', confirmation()!);
    await waitFor(() => !form());
    await waitFor(async () => (await db.cases.get('c-gas'))?.maintenanceGas === 'none');

    await openEntry();
    expect(document.querySelector('.qe-gas-seg .on')?.textContent).toBe('Без газа');
    await gasButton('Iso');
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Закрыть, черновик сохранится"]')!.click());
    await openEntry();
    // Сохранённый черновик восстанавливает свой выбор, но ещё не меняет газ карты.
    const restore = document.querySelector<HTMLButtonElement>('.qe-sheet .draftbar-open');
    if (restore) await act(async () => restore.click());
    expect((await db.cases.get('c-gas'))?.maintenanceGas).toBe('none');
  });
});

describe('диктовка при отказе базы', () => {
  it('оставляет продиктованный текст доступным после повторного открытия', async () => {
    const before = await upsertVitalTick({ caseId: 'c-gas', at: new Date(), patch: { gas: 'none' } });
    const c = (await db.cases.get('c-gas'))!;
    const close = vi.fn();
    const render = () => act(async () => root.render(createElement(DictationSheet, { c, onClose: close, onSaved })));
    await render();
    await tick(); await tick(); await tick();
    const input = document.querySelector<HTMLInputElement>('#dc-text')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'пульс 120 сево 2,1');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Разобрать');
    await act(async () => document.querySelector<HTMLButtonElement>('.dc-actions .btn.pri')!.click());
    await waitFor(() => !!confirmation());
    control.beforeWrite = async () => {
      // Меняем тип конфликта, чтобы подтверждение стало недействительным.
      await db.vitals.update(before.id, { sevoPct: 1.5 });
    };
    await click('Заменить', confirmation()!);
    await waitFor(() => !!document.querySelector('[role="alert"]'));
    expect(close).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/[Нн]е сохран/);
    await tick();

    await act(async () => root.unmount());
    root = createRoot(el);
    await render();
    await tick(); await tick(); await tick(); await tick();
    const restore = document.querySelector<HTMLButtonElement>('.draftbar-open');
    if (restore) { await act(async () => restore.click()); await tick(); }
    const restored = document.querySelector<HTMLInputElement>('#dc-text')?.value ?? document.body.textContent;
    expect(restored).toContain('пульс 120 сево 2,1');
  });
});
