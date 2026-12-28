import { describe, expect, it } from 'vitest';
import { ASA_GUIDE, asaReminderDue } from './asaGuide';
import { newCase } from '../db/db';

describe('памятка и напоминание ASA', () => {
  it('памятка содержит классы I–V и E', () => {
    expect(ASA_GUIDE.map(r => r.roman)).toEqual(['I', 'II', 'III', 'IV', 'V']);
    expect(ASA_GUIDE.map(r => r.cls)).toEqual([1, 2, 3, 4, 5]);
  });
  it('напоминание только у незавершённой карты без ASA', () => {
    const c = newCase();
    expect(asaReminderDue(c)).toBe(true);
    expect(asaReminderDue({ ...c, asaClass: 3 })).toBe(false);
    expect(asaReminderDue({ ...c, stage: 'closed' })).toBe(false);
    expect(asaReminderDue({ ...c, isLocked: true })).toBe(false);
  });
});

import { asaKnown } from './asaGuide';
describe('ASA указан в любом формате', () => {
  const c = newCase();
  it('число, строка и римская запись 1–5 скрывают напоминание', () => {
    for (const v of [1, 2, 3, 4, 5, '2', ' 4 ', 'III', 'II E', 'VE']) expect(asaReminderDue({ ...c, asaClass: v as never }), String(v)).toBe(false);
  });
  it('пустое или неверное значение — напоминание есть, у закрытой карты нет', () => {
    for (const v of [null, undefined, '', 0, 6, 'VI', 'abc']) expect(asaKnown(v), String(v)).toBe(false);
    expect(asaReminderDue({ ...c, asaClass: null })).toBe(true);
    expect(asaReminderDue({ ...c, asaClass: null, stage: 'closed' })).toBe(false);
    expect(asaReminderDue({ ...c, asaClass: null, isLocked: true })).toBe(false);
  });
});
