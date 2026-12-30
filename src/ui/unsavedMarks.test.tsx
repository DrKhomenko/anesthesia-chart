// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, meta, newCase, newNamedDrugAdmin, saveWithAudit } from '../db/db';
import { App } from './App';
import { MaintenanceScreen } from './MaintenanceScreen';
import { rememberCaseFields, resetUnsavedForTests, scanJournal, unsavedMarks, unsavedState } from './unsaved';
import { readQeDraft } from './qeDraft';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
const onSaved = vi.fn();
const fail = () => { throw new DOMException('quota', 'QuotaExceededError'); };

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  location.hash = '#/case/c-m/maintenance';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-m', patientName: 'Тест', stage: 'maintenance', weightKg: '10', maintenanceGas: 'sevo' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(async () => {
  db.cases.hook('updating').unsubscribe(fail);
  db.drugAdmins.hook('creating').unsubscribe(fail);
  await act(async () => root.unmount());
  el.remove();
  localStorage.clear();
});
const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 80; i++) { if (check()) return; await tick(); }
  throw new Error('Не дождались: ' + (document.body.textContent ?? ''));
}

it('успешная запись этапа не снимает несохранённую температуру', async () => {
  const c = (await db.cases.get('c-m'))!;
  rememberCaseFields('c-m', { tempC: '36,8' } as never);
  await saveWithAudit(db.cases, 'Case', { ...c, stage: 'recovery' as const }, { caseId: 'c-m' });
  expect(unsavedMarks().some(m => m.field === 'tempC' && String(m.value) === '36,8')).toBe(true);
  expect(unsavedState()).toBe('failed');
});

it('после перезагрузки видно поле и значение, а чужая правка не удаляет копию', async () => {
  rememberCaseFields('c-m', { tempC: '36,8' } as never);
  resetUnsavedForTests();
  scanJournal();
  expect(unsavedMarks().map(m => m.text).join(' ')).toContain('36,8');
  expect(unsavedMarks().map(m => m.text).join(' ')).toMatch(/температура/);
  const c = (await db.cases.get('c-m'))!;
  await saveWithAudit(db.cases, 'Case', { ...c, patientName: 'Другое' }, { caseId: 'c-m' });
  expect(unsavedMarks().some(m => m.field === 'tempC')).toBe(true);
});

it('сбой ручного добавления препарата переживает перезагрузку', async () => {
  const c = (await db.cases.get('c-m'))!;
  const row = newNamedDrugAdmin(c, 'Пропофол');
  db.drugAdmins.hook('creating', fail);
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', row, { caseId: c.id })).rejects.toBeTruthy();
  db.drugAdmins.hook('creating').unsubscribe(fail);
  resetUnsavedForTests();
  scanJournal();
  expect(unsavedState()).toBe('failed');
  expect(unsavedMarks().some(m => m.text.includes('Пропофол'))).toBe(true);
});

it('другая вкладка видит отметку и не стирает её чужим сохранением', async () => {
  rememberCaseFields('c-m', { tempC: '36,8' } as never);
  resetUnsavedForTests();
  window.dispatchEvent(new StorageEvent('storage', { key: 'anes.unsaved.case:c-m:tempC' }));
  // событие storage само по себе читает localStorage
  scanJournal();
  expect(unsavedMarks().some(m => m.field === 'tempC')).toBe(true);
  const c = (await db.cases.get('c-m'))!;
  await saveWithAudit(db.cases, 'Case', { ...c, patientName: 'Вкладка 2' }, { caseId: 'c-m' });
  expect(localStorage.getItem('anes.unsaved.case:c-m:tempC')).toBeTruthy();
});

it('надиктованные показатели сразу после ввода записываются, а не пустая строка', async () => {
  await act(async () => root.render(createElement(MaintenanceScreen, { id: 'c-m', onSaved })));
  await waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '+ Запись'));
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '+ Запись')!.click());
  const form = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Новая запись"]');
  await waitFor(() => !!form());
  const voice = form()!.querySelector<HTMLTextAreaElement>('#qe-voice')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(voice, 'пульс 125, сатурация 98');
    voice.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => [...form()!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === 'Сохранить')!.click());
  await tick(200); await tick(200);
  const ticks = await db.vitals.where('caseId').equals('c-m').toArray();
  expect(ticks.some(t => String(t.hr) === '125')).toBe(true);
  expect(readQeDraft('qe|c-m')).toBeFalsy();
});

it('перезагрузка до автосохранения сохраняет отметку правки карты', async () => {
  rememberCaseFields('c-m', { tempC: '36,8' } as never);
  expect(localStorage.getItem('anes.unsaved.case:c-m:tempC')).toBeTruthy();
  resetUnsavedForTests();
  scanJournal();
  expect(unsavedState()).toBe('failed');
});

it('повтор добавления препарата с новым id снимает ложное «Не сохранено»', async () => {
  const c = (await db.cases.get('c-m'))!;
  const first = newNamedDrugAdmin(c, 'Пропофол');
  db.drugAdmins.hook('creating', fail);
  await expect(saveWithAudit(db.drugAdmins, 'DrugAdmin', first, { caseId: c.id })).rejects.toBeTruthy();
  db.drugAdmins.hook('creating').unsubscribe(fail);
  const second = { ...newNamedDrugAdmin(c, 'Пропофол'), doseValue: first.doseValue, phase: first.phase, drugId: first.drugId };
  await saveWithAudit(db.drugAdmins, 'DrugAdmin', second, { caseId: c.id });
  expect(unsavedMarks().some(m => m.entityId === first.id)).toBe(false);
  expect(unsavedState()).toBe('saved');
});

it('врач видит кнопки повторить и отбросить', async () => {
  rememberCaseFields('c-m', { tempC: '36,8' } as never);
  location.hash = '#/case/c-m/maintenance';
  await act(async () => root.render(createElement(App)));
  await waitFor(() => (el.textContent ?? '').includes('36,8'));
  expect([...el.querySelectorAll('button')].some(b => b.textContent === 'Повторить')).toBe(true);
  expect([...el.querySelectorAll('button')].some(b => b.textContent === 'Отбросить')).toBe(true);
});
