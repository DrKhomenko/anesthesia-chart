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
