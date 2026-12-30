// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QuickEntrySheet } from './QuickEntrySheet';
import type { EntryField } from '../core/quickEntry';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
});

const fields: EntryField[] = [
  { key: 'hr', label: 'ЧСС', unit: 'уд/мин', kind: 'number', allowDecimal: false, source: 'monitor' },
];

describe('«Новая запись» без выбранного газа', () => {
  it('не закрывается и не сохраняет запись, пока врач не выберет газ', async () => {
    const onCancel = vi.fn(), onConfirm = vi.fn(), onGasChange = vi.fn();
    await act(async () => {
      root.render(createElement(QuickEntrySheet, {
        state: { at: '2026-12-30T12:00:00.000Z', fields, gas: null, initialDraft: { hr: '123' } },
        onCancel, onConfirm, onGasChange,
      }));
    });
    const dialog = () => document.querySelector('[role="dialog"]');
    const save = document.querySelector<HTMLButtonElement>('.qe-done')!;
    await act(async () => save.click());

    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onGasChange).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector('.qe-gas')?.textContent).toContain('Не сохранено');
    expect(document.querySelector('.qe-gas')?.textContent).toContain('выберите газ');
    expect(document.querySelector('.qe-gas-seg .on')).toBeNull();

    const sevo = [...document.querySelectorAll<HTMLButtonElement>('.qe-gas-seg button')].find(b => b.textContent === 'Sevo')!;
    await act(async () => sevo.click());
    expect(document.querySelector('.qe-gas')?.textContent).not.toContain('Не сохранено');
    await act(async () => document.querySelector<HTMLButtonElement>('.qe-done')!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ hr: 123 });
  });
});
