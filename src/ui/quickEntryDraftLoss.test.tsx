// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { MaintenanceScreen } from './MaintenanceScreen';
import { RecoveryScreen } from './RecoveryScreen';
import { readQeDraft, writeQeDraft } from './qeDraft';
import { resetUnsavedForTests, unsavedState } from './unsaved';
import { App } from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();
const phrase = 'ввёл пропофол 2 мг/кг внутривенно, пульс 130';

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  location.hash = '#/case/c-loss/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-loss', patientName: 'Тест', stage: 'maintenance', weightKg: '10', maintenanceGas: 'sevo' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  onSaved.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  location.hash = '';
  vi.unstubAllGlobals();
});
const tick = (ms = 40) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 80; i++) { if (check()) return; await tick(); }
  throw new Error('Не дождались: ' + (document.body.textContent ?? ''));
}
async function click(text: string, scope: ParentNode = document.body) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки: ' + text + ' / ' + document.body.textContent);
  await act(async () => b.click());
}
const form = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Новая запись"]');
async function typeVoice(text: string) {
  const voice = form()!.querySelector<HTMLTextAreaElement>('#qe-voice')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(voice, text);
    voice.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function openQuick() {
  await waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '+ Запись'));
  await click('+ Запись');
  await waitFor(() => !!form());
}
function seedDraft() {
  writeQeDraft('qe|c-loss', { draft: {}, voiceText: phrase, gas: 'sevo', dictPhase: 'maintenance' });
}

it('сохранение при нерешённом выборе черновика не удаляет старый черновик с препаратом', async () => {
  seedDraft();
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await waitFor(() => !!form()?.querySelector('.draftbar'));
  await click('Сохранить', form()!);
  await tick(); await tick();
  expect(form()).toBeTruthy();
  expect(readQeDraft('qe|c-loss')?.data.voiceText).toBe(phrase);
  expect(form()?.textContent).toMatch(/продолжите или удалите/);
  expect(await db.drugAdmins.count()).toBe(0);
});

it('черновик с «Поддержания» на «Пробуждении» не теряет препарат', async () => {
  seedDraft();
  location.hash = '#/case/c-loss/recovery';
  await db.cases.update('c-loss', { stage: 'recovery' });
  await act(async () => root.render(createElement(RecoveryScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await waitFor(() => !!form()?.querySelector('.draftbar'));
  await act(async () => form()!.querySelector<HTMLButtonElement>('.draftbar-open')!.click());
  await tick(900);
  await click('Сохранить', form()!);
  await tick(); await tick();
  expect(form()).toBeTruthy();
  expect(readQeDraft('qe|c-loss')?.data.voiceText).toBe(phrase);
  expect(await db.drugAdmins.count()).toBe(0);
  expect(form()?.textContent).toMatch(/пропофол/i);
});

it('«Сохранить» в первые 700 мс после ввода диктовки не теряет препарат', async () => {
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await typeVoice(phrase);
  await click('Сохранить', form()!);
  await tick();
  expect(form()).toBeTruthy();
  expect(readQeDraft('qe|c-loss')?.data.voiceText).toBe(phrase);
  expect(await db.drugAdmins.count()).toBe(0);
  expect(form()?.textContent).toMatch(/Не сохранено/);
});

it('«Сохранить» сразу после восстановления черновика не теряет препарат', async () => {
  seedDraft();
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await waitFor(() => !!form()?.querySelector('.draftbar-open'));
  await act(async () => form()!.querySelector<HTMLButtonElement>('.draftbar-open')!.click());
  await click('Сохранить', form()!);
  await tick();
  expect(form()).toBeTruthy();
  expect(readQeDraft('qe|c-loss')?.data.voiceText).toBe(phrase);
  expect(await db.drugAdmins.count()).toBe(0);
});

it('на «Пробуждении» препарат из поля «Голосом» не пропадает молча', async () => {
  location.hash = '#/case/c-loss/recovery';
  await db.cases.update('c-loss', { stage: 'recovery' });
  await act(async () => root.render(createElement(RecoveryScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await typeVoice(phrase);
  await tick(800);
  await click('Сохранить', form()!);
  await tick(); await tick();
  expect(form()).toBeTruthy();
  expect(readQeDraft('qe|c-loss')).toBeTruthy();
  expect(form()?.textContent).toMatch(/пропофол/i);
  expect(await db.drugAdmins.count()).toBe(0);
});

it('пока неподтверждённая диктовка блокирует сохранение, индикатор не «Сохранено»', async () => {
  location.hash = '#/case/c-loss/maintenance';
  await act(async () => root.render(createElement(App)));
  await openQuick();
  await typeVoice(phrase);
  await tick(800);
  await click('Сохранить', form()!);
  await waitFor(() => (form()?.textContent ?? '').includes('сначала сохраните'));
  expect(unsavedState()).toBe('failed');
  expect(el.querySelector('.pill')?.textContent).toContain('Не сохранено');
});

it('после успешного подтверждения диктовки старое предупреждение исчезает', async () => {
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-loss', onSaved })));
  await openQuick();
  await typeVoice(phrase);
  await tick(800);
  const rows = () => [...form()!.querySelectorAll('.vrow')];
  const route = [...rows()[0]?.querySelectorAll<HTMLButtonElement>('button') ?? []].find(b => b.textContent?.trim() === 'в/в');
  if (route) await act(async () => route.click());
  for (const b of [...form()!.querySelectorAll<HTMLButtonElement>('button')]) {
    if (b.textContent?.trim() === 'Принять поле') await act(async () => b.click());
  }
  await click('Сохранить', form()!);
  await waitFor(() => (form()?.textContent ?? '').includes('сначала сохраните'));
  await act(async () => form()!.querySelector<HTMLButtonElement>('.dc-save')!.click());
  await waitFor(() => !form()?.querySelector('.dc-save'));
  expect(form()?.textContent).not.toContain('сначала сохраните надиктованные');
  expect(await db.drugAdmins.count()).toBe(1);
});
