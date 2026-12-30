// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, type ClinicSettings, type DeviceRec } from '../db/db';
import { MaintenanceScreen } from './MaintenanceScreen';
import { TimerBar } from './TimerBar';
import { SettingsScreen } from './SettingsScreen';
import { requestTimerStart } from './timerStart';
import { DictationSheet } from './DictationSheet';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();
const close = vi.fn();
let failing = false;
const fail = () => { if (failing) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  location.hash = '#/case/c-err/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-err', patientName: 'Тест', stage: 'induction', weightKg: '10' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('Audio', class { play() { return Promise.resolve(); } pause() {} addEventListener() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onSaved.mockClear(); close.mockClear();
  failing = false;
  db.cases.hook('updating', fail);
  db.clinicSettings.hook('updating', fail);
  db.caseTimers.hook('creating', fail);
  db.vitals.hook('creating', fail);
});

afterEach(async () => {
  failing = false;
  db.cases.hook('updating').unsubscribe(fail);
  db.clinicSettings.hook('updating').unsubscribe(fail);
  db.caseTimers.hook('creating').unsubscribe(fail);
  db.vitals.hook('creating').unsubscribe(fail);
  await act(async () => root.unmount());
  el.remove();
  location.hash = '';
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('Не дождались ожидаемого состояния: ' + document.body.textContent);
}
async function render(node: ReactElement) {
  await act(async () => root.render(node));
  await tick(); await tick();
}
const button = (text: string, scope: ParentNode = document) => {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки: ' + text + ' / ' + document.body.textContent);
  return b;
};
async function input(i: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, value);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const alertText = () => [...document.querySelectorAll('[role="alert"]')].map(x => x.textContent ?? '').join(' ');

describe('сообщения об ошибках сохранения', () => {
  it('подтверждение снимка показывает ошибку, сохраняет ввод и повторяет запись', async () => {
    const device: DeviceRec = { ...meta(), type: 'monitor', name: 'Монитор', fieldKeys: ['hr'], regions: {}, isPreset: false, isUserAdded: true, isActive: true };
    sessionStorage.setItem('demoConfirm', JSON.stringify({ type: 'monitor', device, values: { hr: 100 }, at: new Date().toISOString() }));
    await render(createElement(MaintenanceScreen, { id: 'c-err', onSaved }));
    const sheet = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(x => x.textContent?.includes('Подтвердить'));
    await waitFor(() => !!sheet());
    const hr = [...sheet()!.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')][0];
    expect(hr.value).toBe('100');
    await input(hr, '123');

    failing = true;
    await act(async () => button('Подтвердить', sheet()!).click());
    await waitFor(() => alertText().includes('Не сохранено'));
    expect(sheet()?.textContent).toContain('Не сохранено');
    expect(alertText()).not.toMatch(/quota|Error|The /i);
    expect(hr.value).toBe('123');
    expect(await db.vitals.count()).toBe(0);
    expect((await db.cases.get('c-err'))?.stage).toBe('induction');
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('failed');
    expect(console.error).toHaveBeenCalled();

    failing = false;
    await act(async () => button('Подтвердить', sheet()!).click());
    await waitFor(() => !sheet());
    expect(await db.vitals.toArray()).toEqual([expect.objectContaining({ hr: 123 })]);
  });

  it('замена таймера показывает ошибку, оставляет окно и введённый интервал', async () => {
    const c = (await db.cases.get('c-err'))!;
    const admin = newNamedDrugAdmin(c, 'Тестовый препарат');
    await db.drugAdmins.put(admin);
    const iso = new Date().toISOString();
    await db.caseTimers.put({
      ...meta(), id: 'timer-old', caseId: c.id, kind: 'repeat', title: admin.drugNameSnapshot,
      drugId: admin.drugId, drugAdminId: admin.id, intervalMin: 15,
      dueAt: new Date(Date.now() + 900000).toISOString(), startedAt: iso, status: 'running',
    });
    await render(createElement(TimerBar, { c, onSaved }));
    await act(async () => requestTimerStart({ type: 'repeat', admin, intervalMin: 15, offer: true }));
    const sheet = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Таймер"]');
    await waitFor(() => !!sheet());
    const custom = sheet()!.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    await input(custom, '30');

    failing = true;
    await act(async () => button('Запустить', sheet()!).click());
    await waitFor(() => alertText().includes('Не сохранено'));
    expect(sheet()?.textContent).toContain('Не сохранено');
    expect(alertText()).not.toMatch(/quota|Error|The /i);
    expect(custom.value).toBe('30');
    expect((await db.caseTimers.toArray()).map(t => [t.id, t.status])).toEqual([['timer-old', 'running']]);
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('failed');

    failing = false;
    await act(async () => button('Запустить', sheet()!).click());
    await waitFor(() => !sheet());
    expect((await db.caseTimers.toArray()).filter(t => t.status === 'running').map(t => t.intervalMin)).toEqual([30]);
  });

  it('изменение предела анализа показывает ошибку и не стирает введённое значение', async () => {
    await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
    await db.clinicSettings.put({ ...meta(), id: 'clinic', examLabLimitsApprovedAt: new Date().toISOString() } as ClinicSettings);
    await render(createElement(SettingsScreen, { onSaved }));
    const field = () => {
      const table = [...document.querySelectorAll('table')].find(t => t.previousElementSibling?.textContent === 'Физикальные показатели');
      return table?.querySelector<HTMLInputElement>('tbody tr td input') ?? null;
    };
    await waitFor(() => !!field());
    const f = field()!;
    await input(f, '7');
    failing = true;
    await act(async () => { f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => alertText().includes('Не сохранено'));
    expect(alertText()).not.toMatch(/quota|Error|The /i);
    expect(f.value).toBe('7');
    expect((await db.examLabLimits.get('lim'))?.low).toBeNull();
    expect((await db.clinicSettings.get('clinic'))?.examLabLimitsApprovedAt).toBeTruthy();
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('failed');

    failing = false;
    await act(async () => { f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => !alertText().includes('Не сохранено'));
    expect((await db.examLabLimits.get('lim'))?.low).toBe(7);
  });

  it('индикатор остаётся «Не сохранено», пока не сохранён хотя бы один предел', async () => {
    await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
    await db.clinicSettings.put({ ...meta(), id: 'clinic', examLabLimitsApprovedAt: new Date().toISOString() } as ClinicSettings);
    await render(createElement(SettingsScreen, { onSaved }));
    const cells = () => [...([...document.querySelectorAll('table')].find(t => t.previousElementSibling?.textContent === 'Физикальные показатели')?.querySelectorAll<HTMLInputElement>('tbody tr td input') ?? [])];
    await waitFor(() => cells().length >= 2);
    const [lo, hi] = cells();
    failing = true;
    await input(lo, '7'); await act(async () => { lo.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => alertText().includes('минимум'));
    await input(hi, '9'); await act(async () => { hi.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => alertText().includes('максимум'));
    failing = false;
    await act(async () => { lo.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => !alertText().includes('минимум'));
    await tick();
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('failed');
    await input(hi, '');
    await tick();
    expect(alertText()).not.toContain('Не сохранено');
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('saved');
  });

  it('правка поля после сбоя не прячет ошибку, а повтор сохраняет текущее значение', async () => {
    await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
    await db.clinicSettings.put({ ...meta(), id: 'clinic', examLabLimitsApprovedAt: new Date().toISOString() } as ClinicSettings);
    await render(createElement(SettingsScreen, { onSaved }));
    const field = () => [...document.querySelectorAll('table')].find(t => t.previousElementSibling?.textContent === 'Физикальные показатели')?.querySelector<HTMLInputElement>('tbody tr td input') ?? null;
    await waitFor(() => !!field());
    const f = field()!;
    await input(f, '7');
    failing = true;
    await act(async () => { f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => alertText().includes('Не сохранено'));
    failing = false;
    await input(f, '8');
    await tick();
    expect(alertText()).toContain('Не сохранено');
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('failed');
    await act(async () => { button('Повторить сохранение').click(); });
    await waitFor(() => !alertText().includes('Не сохранено'));
    expect((await db.examLabLimits.get('lim'))?.low).toBe(8);
    expect(onSaved.mock.calls.at(-1)?.[0]).toBe('saved');
  });

  it('после очистки поля старый повтор предела не записывает прежнее значение', async () => {
    await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
    await db.clinicSettings.put({ ...meta(), id: 'clinic', examLabLimitsApprovedAt: new Date().toISOString() } as ClinicSettings);
    await render(createElement(SettingsScreen, { onSaved }));
    const field = () => [...document.querySelectorAll('table')].find(t => t.previousElementSibling?.textContent === 'Физикальные показатели')?.querySelector<HTMLInputElement>('tbody tr td input') ?? null;
    await waitFor(() => !!field());
    const f = field()!;
    await input(f, '7');
    failing = true;
    await act(async () => { f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await waitFor(() => alertText().includes('Не сохранено'));
    failing = false;
    await input(f, '');
    expect(alertText()).not.toContain('Не сохранено');
    expect([...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Повторить сохранение')).toBe(false);
    await act(async () => { f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    await tick();
    expect((await db.examLabLimits.get('lim'))?.low).toBeNull();
  });

  it('ошибка сохранения диктовки показывается по-русски, подробности остаются в консоли', async () => {
    const c = (await db.cases.get('c-err'))!;
    await render(createElement(DictationSheet, { c, onClose: close, onSaved }));
    await input(document.querySelector<HTMLInputElement>('#dc-text')!, 'пульс 130, сатурация 99');
    await act(async () => button('Разобрать').click());
    for (const b of [...document.querySelectorAll<HTMLButtonElement>('.dc-sheet button')]) {
      if (b.textContent?.trim() === 'Принять поле') await act(async () => b.click());
    }
    failing = true;
    await act(async () => document.querySelector<HTMLButtonElement>('.dc-actions .btn.pri')!.click());
    await waitFor(() => alertText().includes('Не сохранено'));
    expect(alertText()).toContain('недостаточно места');
    expect(alertText()).not.toMatch(/quota|Error|The /i);
    expect(close).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });
});
