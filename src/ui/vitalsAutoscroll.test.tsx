// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, meta, newCase } from '../db/db';
import { MaintenanceScreen } from './MaintenanceScreen';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 40)); });
async function until(pred: () => boolean) { for (let i = 0; i < 80 && !pred(); i++) await tick(); expect(pred()).toBe(true); }
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('таблица показателей закреплена шапкой и прокручивается вниз только при новой записи', async () => {
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('vtable-wrap') ? this.querySelectorAll('tbody tr').length * 40 : 0;
  });
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'c-scroll', patientName: 'Тест', stage: 'maintenance', weightKg: '10' });
  const base = Date.now() - 60 * 60000;
  const vital = (i: number) => ({ ...meta(), id: 'v' + i, caseId: 'c-scroll', at: new Date(base + i * 60000).toISOString(), hr: 90 + i });
  await db.vitals.bulkPut([0, 1, 2, 3, 4, 5].map(vital));
  const el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
  await act(async () => root!.render(createElement(MaintenanceScreen, { id: 'c-scroll', onSaved() {} })));
  const rows = () => el.querySelectorAll('table.vtable tbody tr');
  const wrap = () => el.querySelector<HTMLElement>('.vtable-wrap')!;
  await until(() => rows().length === 6 && wrap().scrollTop === 240);

  wrap().scrollTop = 0;
  await act(async () => { (rows()[1] as HTMLElement).click(); await db.vitals.update('v1', { hr: 120 }); });
  await until(() => rows()[1]?.textContent?.includes('120') ?? false);
  expect(wrap().scrollTop).toBe(0);

  await act(async () => { await db.vitals.put(vital(6)); });
  await until(() => rows().length === 7);
  expect(wrap().scrollTop).toBe(280);

  const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');
  const portrait = css.slice(css.indexOf('(orientation:portrait)'));
  expect(css).toContain('(orientation:portrait)');
  expect(portrait).toMatch(/\.vtable-wrap\{[^}]*max-height:calc\(6 \* 33px \+ 36px\);overflow:auto/);
  expect(portrait).toMatch(/table\.vtable th\{[^}]*position:sticky;top:0;[^}]*background:var\(--card\)/);
  expect(css).toMatch(/\.main\.main-maint table\.vtable th\{[^}]*position:sticky;top:0;[^}]*background:var\(--card\)/);
});
