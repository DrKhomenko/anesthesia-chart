import { describe, it, expect } from 'vitest';
import approved from '../reference/approved-2026-11-26-b.json';
import {
  APPROVED_DRUG_NAMES, TRADE_SYNONYMS, OFF_FORMULARY_LABEL,
  officialDrugName, isApprovedDrug, isOffFormulary, labeledDrugName, displayDrugName,
} from './formulary';

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

describe('утверждённый справочник формата «б»', () => {
  it('ровно 57 названий, состав как в файле ОРИТ, дозы из файла не экспортируются', () => {
    expect(APPROVED_DRUG_NAMES).toHaveLength(57);
    expect(APPROVED_DRUG_NAMES).toEqual((approved as { drugs: { name: string }[] }).drugs.map(d => d.name));
    expect(APPROVED_DRUG_NAMES).toContain('Тилетамин + золазепам (Золетил)');
    expect(APPROVED_DRUG_NAMES).toContain('Дексмедетомидин');
    expect(APPROVED_DRUG_NAMES).toContain('Атипамезол');
    expect(APPROVED_DRUG_NAMES).toContain('Маропитант');
    expect(APPROVED_DRUG_NAMES).not.toContain('Цефтриаксон');
    expect(APPROVED_DRUG_NAMES).not.toContain('Золетил');
    expect(APPROVED_DRUG_NAMES).not.toContain('Дексдомитор');
  });
  it('копия файла совпадает с утверждённым источником ОРИТ побайтно', async () => {
    const raw = await import('../reference/approved-2026-11-26-b.json?raw');
    expect(await sha256(raw.default)).toBe('0ae7d55fb881f9aeaef79d002de49fe8e7b7ff8ef5680c5144dd2e2dae772903');
  });
});

describe('торговые синонимы распознавания', () => {
  it('сводят торговые названия к позициям формата «б»', () => {
    expect(officialDrugName('Золетил')).toBe(TRADE_SYNONYMS['Золетил']);
    expect(officialDrugName('Золетил 100')).toBe('Тилетамин + золазепам (Золетил)');
    expect(officialDrugName('Дексдомитор')).toBe('Дексмедетомидин');
    expect(officialDrugName('дексдомитор')).toBe('Дексмедетомидин');
    expect(officialDrugName('Дексмедетомидин')).toBe('Дексмедетомидин');
    expect(officialDrugName('Антиседан')).toBe('Атипамезол');
    expect(officialDrugName('Церения')).toBe('Маропитант');
    expect(officialDrugName('маропитант')).toBe('Маропитант');
  });
  it('цефтриаксон узнаваем как имя, но не в справочнике', () => {
    expect(officialDrugName('Цефтриаксон')).toBeNull();
    expect(isApprovedDrug('Цефтриаксон')).toBe(false);
    expect(isOffFormulary('Цефтриаксон')).toBe(true);
    expect(displayDrugName('Цефтриаксон')).toBe('Цефтриаксон');
  });
});

describe('метка «вне справочника»', () => {
  it('ставится только при флаге; старое событие без флага открывается как обычное имя', () => {
    expect(labeledDrugName('Цефтриаксон', true)).toBe(`Цефтриаксон (${OFF_FORMULARY_LABEL})`);
    expect(labeledDrugName('Цефтриаксон', false)).toBe('Цефтриаксон');
    expect(labeledDrugName('Цефтриаксон', undefined)).toBe('Цефтриаксон');
    expect(labeledDrugName('Пропофол', null)).toBe('Пропофол');
    expect(OFF_FORMULARY_LABEL).toBe('вне справочника');
  });
});
