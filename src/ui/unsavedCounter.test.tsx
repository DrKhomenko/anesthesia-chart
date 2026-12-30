// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, saveWithAudit } from '../db/db';
import { App } from './App';
import { SettingsScreen } from './SettingsScreen';
import { writeQeDraft, clearQeDraft } from './qeDraft';
import { writeDraft } from './domDraft';
import {
  beginWrite, endWrite, resetUnsavedForTests, scanStoredDrafts, setDraftUnsaved, trackWrite, unsavedState, writeLimitDraft,
} from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  resetUnsavedForTests();
  location.hash = '#/';
  await db.delete(); await db.open();
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  onSaved.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await tick(); await tick(); await tick();
  await act(async () => root.unmount());
  await tick(); await tick();
  el.remove();
  resetUnsavedForTests();
  localStorage.clear();
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 60; i++) { if (check()) return; await tick(); }
  throw new Error('Не дождались: ' + (document.body.textContent ?? ''));
}
const pill = () => el.querySelector('.pill')?.textContent ?? '';
async function input(i: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, value);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const limitField = () => [...document.querySelectorAll('table')].find(t => t.previousElementSibling?.textContent === 'Физикальные показатели')?.querySelector<HTMLInputElement>('tbody tr td input') ?? null;

it('успех одной записи не снимает сбой другой, а новая запись не прячет «Не сохранено» насовсем', async () => {
  const a = beginWrite('Case:a');
  endWrite(a, false);
  expect(unsavedState()).toBe('failed');
  const b = beginWrite('VitalTick:b');
  expect(unsavedState()).toBe('saving');
  endWrite(b, true);
  expect(unsavedState()).toBe('failed');
  const again = beginWrite('Case:a');
  endWrite(again, true);
  expect(unsavedState()).toBe('saved');
});

it('сбой записи не оставляет индикатор на «Сохраняю…»', async () => {
  await expect(trackWrite('x', async () => { throw new Error('нет'); })).rejects.toThrow('нет');
  expect(unsavedState()).toBe('failed');
});

it('после перезагрузки черновик диктовки снова считается несохранённым', async () => {
  localStorage.setItem('anes.dictation.c1', JSON.stringify({ t: Date.now(), text: 'пульс 130' }));
  resetUnsavedForTests();
  scanStoredDrafts();
  expect(unsavedState()).toBe('failed');
  location.hash = '#/';
  await act(async () => root.render(createElement(App)));
  await waitFor(() => pill().includes('Не сохранено'));
  expect(pill()).toContain('Не сохранено');
});

it('удаление одного черновика «+ Запись» не делает индикатор «Сохранено», если осталась диктовка', async () => {
  localStorage.setItem('anes.dictation.c1', JSON.stringify({ t: Date.now(), text: 'пропофол' }));
  scanStoredDrafts();
  writeQeDraft('qe|c1', { draft: { hr: '100' }, touch: { hr: 'edited' } });
  expect(unsavedState()).toBe('failed');
  clearQeDraft('qe|c1');
  expect(unsavedState()).toBe('failed');
});

it('ошибка записи черновика в localStorage даёт «Не сохранено» с понятным текстом', async () => {
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError'); });
  writeQeDraft('qe|c1', { draft: { hr: '90' }, touch: { hr: 'edited' } });
  writeDraft('form|c1', { t: Date.now(), fields: {}, checks: {}, chips: [] } as never);
  spy.mockRestore();
  expect(unsavedState()).toBe('failed');
  location.hash = '#/';
  await act(async () => root.render(createElement(App)));
  await waitFor(() => (el.textContent ?? '').includes('Черновик не записался'));
  expect(el.textContent).toContain('Черновик не записался в память браузера');
});

it('несохранённый предел переживает уход из настроек и блокирует утверждение', async () => {
  await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
  await db.clinicSettings.put({ ...meta(), id: 'clinic', examLabLimitsApprovedBy: 'Иванов', examLabLimitsApprovedAt: null } as never);
  await act(async () => root.render(createElement(SettingsScreen, { onSaved })));
  await waitFor(() => !!limitField());
  const f = limitField()!;
  await tick(); await tick(); await tick();
  await input(f, '7');
  await tick();
  await waitFor(() => unsavedState() !== 'saving');
  expect(unsavedState()).toBe('failed');
  const approve = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Утвердить сегодня')!;
  expect(approve.disabled).toBe(true);
  await act(async () => root.unmount());
  root = createRoot(el);
  await act(async () => root.render(createElement(SettingsScreen, { onSaved })));
  await waitFor(() => !!limitField());
  expect(limitField()!.value).toBe('7');
  expect(unsavedState()).toBe('failed');
});

it('неверное значение предела «abc» считается несохранённым', async () => {
  await db.examLabLimits.put({ ...meta(), id: 'lim', species: 'dog', parameter: 'hr', low: null, high: null });
  await act(async () => root.render(createElement(SettingsScreen, { onSaved })));
  await waitFor(() => !!limitField());
  await input(limitField()!, 'abc');
  await waitFor(() => unsavedState() !== 'saving');
  expect(unsavedState()).toBe('failed');
});

it('отклонённое повторное добавление препарата не показывает «Сохранено», если предел не сохранён', async () => {
  await db.drugs.put({ ...meta(), id: 'd1', name: 'Пропофол', genericName: '', defaultConcentration: null, concentrationUnit: 'mg/ml', doseUnit: 'mg/kg', minDose: null, maxDose: null, defaultRoutes: ['в/в'], isControlled: false, isUserAdded: true, isActive: true } as never);
  writeLimitDraft('lim', 'low', '7');
  await act(async () => root.render(createElement(SettingsScreen, { onSaved })));
  await waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '+ Добавить препарат'));
  const name = [...document.querySelectorAll<HTMLInputElement>('input')].find(i => i.placeholder === 'напр. Медитин')!;
  await input(name, 'Пропофол');
  const by = [...document.querySelectorAll<HTMLInputElement>('input')].find(i => (i.placeholder ?? '').toLowerCase().includes('инициал') || (i.closest('label')?.textContent ?? '').includes('нициал'));
  const initials = [...document.querySelectorAll<HTMLInputElement>('input')].find(i => (i.closest('label')?.textContent ?? '').includes('Инициалы'))!;
  await input(initials, 'АБ');
  const add = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '+ Добавить препарат')!;
  expect(add.disabled).toBe(false);
  await act(async () => add.click());
  await waitFor(() => (document.body.textContent ?? '').includes('уже есть'));
  expect(unsavedState()).toBe('failed');
  expect(onSaved.mock.calls.at(-1)?.[0]).not.toBe('saved');
});

it('сбой автосохранения карты не прячется следующей успешной записью', async () => {
  const c = { ...newCase(), id: 'c-auto', patientName: 'Тест' };
  await db.cases.put(c);
  const fail = () => { throw new DOMException('quota', 'QuotaExceededError'); };
  db.cases.hook('updating', fail);
  await expect(saveWithAudit(db.cases, 'Case', { ...c, patientName: 'Другое' }, { caseId: c.id })).rejects.toBeTruthy();
  db.cases.hook('updating').unsubscribe(fail);
  expect(unsavedState()).toBe('failed');
  await saveWithAudit(db.vitals, 'VitalTick', { ...meta(), caseId: c.id, at: new Date().toISOString() } as never, { caseId: c.id });
  expect(unsavedState()).toBe('failed');
});

it('отклонённое повторное добавление породы не сбрасывает «Не сохранено»', async () => {
  await db.breeds.put({ ...meta(), id: 'b1', species: 'dog', name: 'Лабрадор', isUserAdded: true, isActive: true });
  writeLimitDraft('lim', 'low', '7');
  await act(async () => root.render(createElement(SettingsScreen, { onSaved })));
  await waitFor(() => [...document.querySelectorAll('input')].some(i => i.placeholder === 'название'));
  const breed = [...document.querySelectorAll<HTMLInputElement>('input')].find(i => i.placeholder === 'название')!;
  await input(breed, 'Лабрадор');
  const plus = breed.closest('label')?.parentElement?.querySelector<HTMLButtonElement>('button.pri');
  expect(plus).toBeTruthy();
  await act(async () => plus!.click());
  await tick(); await tick();
  await waitFor(() => unsavedState() !== 'saving');
  expect(unsavedState()).toBe('failed');
});
