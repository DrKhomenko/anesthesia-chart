// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase } from '../db/db';
import { App } from './App';
import { resetUnsavedForTests } from './unsaved';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let el: HTMLDivElement;
let failing = false;
const fail = () => { if (failing) throw new DOMException('quota', 'QuotaExceededError'); };

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  failing = false;
  location.hash = '#/case/c-ui/recovery';
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-ui', patientName: 'Тест', stage: 'recovery', weightKg: '10', maintenanceGas: 'sevo' });
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  db.cases.hook('updating', fail);
});
afterEach(async () => {
  failing = false;
  db.cases.hook('updating').unsubscribe(fail);
  await act(async () => root.unmount());
  el.remove();
});
const tick = (ms = 40) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 80; i++) { if (check()) return; await tick(); }
  throw new Error('Не дождались: ' + (document.body.textContent ?? ''));
}
async function input(i: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, value);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const temp = () => [...document.querySelectorAll('label, .field')].map(x => x).find(x => (x.textContent ?? '').includes('T при экстубации'))?.querySelector('input') as HTMLInputElement | undefined;

it('сбой автосохранения температуры не пропадает после перехода на другой этап', async () => {
  await act(async () => root.render(createElement(App)));
  await waitFor(() => !!temp());
  failing = true;
  await input(temp()!, '36,8');
  await tick(500);
  await act(async () => { location.hash = '#/case/c-ui/maintenance'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await tick(400);
  failing = false;
  await act(async () => { location.hash = '#/case/c-ui/recovery'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await tick(300);
  const c = (await db.cases.get('c-ui'))!;
  await db.cases.put({ ...c, patientName: 'Тест' });
  const { saveWithAudit } = await import('../db/db');
  await saveWithAudit(db.cases, 'Case', { ...c, stage: 'recovery' as const }, { caseId: 'c-ui' });
  await tick(200);
  console.log('STATE', el.querySelector('.pill')?.textContent, 'LS', JSON.stringify(Object.keys(localStorage)), 'DB', JSON.stringify((await db.cases.get('c-ui'))?.recovery), 'HASH', location.hash);
  expect(el.querySelector('.pill')?.textContent, JSON.stringify({ db: (await db.cases.get('c-ui'))?.recovery, ls: Object.keys(localStorage), hash: location.hash, text: el.textContent?.slice(0, 400) })).toContain('Не сохранено');
  expect(JSON.stringify((await db.cases.get('c-ui'))?.recovery ?? null)).not.toContain('36,8');
  expect(el.textContent).toContain('36,8');
});

it('pagehide до автосохранения оставляет значение правки', async () => {
  await act(async () => root.render(createElement(App)));
  await waitFor(() => !!temp());
  failing = true;
  await input(temp()!, '36,8');
  window.dispatchEvent(new Event('pagehide'));
  const stored = Object.keys(localStorage).filter(k => k.startsWith('anes.unsaved.')).map(k => localStorage.getItem(k)).join(' ');
  expect(stored).toContain('36,8');
});
