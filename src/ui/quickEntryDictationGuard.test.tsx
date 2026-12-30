// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { MaintenanceScreen } from './MaintenanceScreen';
import { readQeDraft } from './qeDraft';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();
const fail = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  location.hash = '#/case/c-qe-dict/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-qe-dict', patientName: 'Тест', stage: 'maintenance', weightKg: '10', maintenanceGas: 'sevo' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  onSaved.mockClear();
});
afterEach(async () => {
  db.drugAdmins.hook('creating').unsubscribe(fail);
  await act(async () => root.unmount());
  el.remove();
  location.hash = '';
  vi.unstubAllGlobals();
});

const tick = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error('Не дождались ожидаемого состояния: ' + document.body.textContent);
}
async function click(text: string, scope: ParentNode = document.body) {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim() === text);
  if (!b) throw new Error('Нет кнопки: ' + text + ' / ' + document.body.textContent);
  await act(async () => b.click());
}
const form = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Новая запись"]');

it('основное «Сохранить» не закрывает форму и не удаляет черновик, если внутренняя диктовка не сохранена', async () => {
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-qe-dict', onSaved })));
  await waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '+ Запись'));
  await click('+ Запись');
  await waitFor(() => !!form());

  const voice = form()!.querySelector<HTMLTextAreaElement>('#qe-voice')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(voice, 'ввёл пропофол 2 мг/кг внутривенно, пульс 130');
    voice.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Разобрать', form()!);
  await waitFor(() => !!form()?.querySelector('.dc-save'));

  const rows = () => [...form()!.querySelectorAll('.vrow')];
  const route = [...rows()[0]?.querySelectorAll<HTMLButtonElement>('button') ?? []].find(b => b.textContent?.trim() === 'в/в');
  if (route) await act(async () => route.click());
  for (const b of [...form()!.querySelectorAll<HTMLButtonElement>('button')]) {
    if (b.textContent?.trim() === 'Принять поле') await act(async () => b.click());
  }

  db.drugAdmins.hook('creating', fail);
  await act(async () => form()!.querySelector<HTMLButtonElement>('.dc-save')!.click());
  await waitFor(() => (form()?.textContent ?? '').includes('Не сохранено'));
  expect(await db.drugAdmins.count()).toBe(0);
  db.drugAdmins.hook('creating').unsubscribe(fail);

  const beforeDraft = readQeDraft('qe|c-qe-dict');
  expect(beforeDraft).toBeTruthy();

  await click('Сохранить', form()!);
  await tick(); await tick();

  expect(form(), document.body.textContent ?? '').toBeTruthy();
  expect(readQeDraft('qe|c-qe-dict')).toBeTruthy();
  expect(form()?.textContent).toMatch(/пропофол/i);
  expect(form()?.textContent).toMatch(/Не сохранено/);
  expect(await db.drugAdmins.count()).toBe(0);
});
