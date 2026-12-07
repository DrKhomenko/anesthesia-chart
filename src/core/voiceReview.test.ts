import { describe, it, expect } from 'vitest';
import { parseDictation, type DictItem } from './dictation';
import { checkFieldsLabel, confirmFieldsLabel, doubtfulDrugCount, drugAcceptReady, fieldsWord, itemDoubtLine, phraseMarks } from './voiceReview';

const drugs = (items: DictItem[]) => items.filter((i): i is Extract<DictItem, { kind: 'drug' }> => i.kind === 'drug');

describe('склонение подписей сверки', () => {
  it('поле / поля / полей', () => {
    expect(fieldsWord(1)).toBe('поле');
    expect(fieldsWord(2)).toBe('поля');
    expect(fieldsWord(3)).toBe('поля');
    expect(fieldsWord(4)).toBe('поля');
    expect(fieldsWord(5)).toBe('полей');
    expect(fieldsWord(11)).toBe('полей');
    expect(fieldsWord(21)).toBe('поле');
    expect(fieldsWord(22)).toBe('поля');
  });
  it('«Проверьте N полей» и «Подтвердить N полей»', () => {
    expect(checkFieldsLabel(1)).toBe('Проверьте 1 поле');
    expect(checkFieldsLabel(2)).toBe('Проверьте 2 поля');
    expect(checkFieldsLabel(5)).toBe('Проверьте 5 полей');
    expect(confirmFieldsLabel(0)).toBe('Подтвердить');
    expect(confirmFieldsLabel(1)).toBe('Подтвердить 1 поле');
    expect(confirmFieldsLabel(2)).toBe('Подтвердить 2 поля');
    expect(confirmFieldsLabel(5)).toBe('Подтвердить 5 полей');
    expect(confirmFieldsLabel(11)).toBe('Подтвердить 11 полей');
    expect(confirmFieldsLabel(21)).toBe('Подтвердить 21 поле');
  });
});

describe('янтарь у препаратов: одна строка, счётчик полей', () => {
  it('два препарата с несколькими причинами считаются как 2 поля, причины — одной строкой', () => {
    const formulary = [{ id: 'd1', name: 'Золетил', genericName: '' }];
    const ds = drugs(parseDictation('ввёл цефтриаксон, дал золетил', { drugs: formulary }).items);
    expect(ds.map(d => d.name)).toEqual(['Цефтриаксон', 'Тилетамин + золазепам (Золетил)']);
    expect(itemDoubtLine(ds[0])).toBe('нет в справочнике · доза не указана · путь не указан');
    expect(itemDoubtLine(ds[1])).toBe('доза не указана · путь не указан');
    expect(doubtfulDrugCount(ds)).toBe(2);
    expect(checkFieldsLabel(doubtfulDrugCount(ds))).toBe('Проверьте 2 поля');
    expect(confirmFieldsLabel(ds.length)).toBe('Подтвердить 2 поля');
    expect(drugAcceptReady(ds[0])).toBe(false);
    expect(drugAcceptReady({ ...ds[0], doseValue: '20', doseUnit: 'mg/kg', route: 'в/в' })).toBe(true);
  });
  it('принятое или убранное поле не входит в «Проверьте N»', () => {
    const ds = drugs(parseDictation('ввёл цефтриаксон, дал золетил').items);
    expect(doubtfulDrugCount(ds, new Set([1]))).toBe(1);
    expect(doubtfulDrugCount(ds, undefined, new Set([0]))).toBe(1);
    expect(doubtfulDrugCount(ds, new Set([0]), new Set([1]))).toBe(0);
  });
  it('подсветка фразы помечает сомнительный кусок янтарём', () => {
    const phrase = 'ввёл цефтриаксон, дал золетил';
    const marks = phraseMarks(phrase, [
      { raw: 'цефтриаксон', bad: true },
      { raw: 'золетил', bad: true },
    ]);
    expect(marks).toEqual([
      { start: phrase.indexOf('цефтриаксон'), end: phrase.indexOf('цефтриаксон') + 'цефтриаксон'.length, bad: true },
      { start: phrase.indexOf('золетил'), end: phrase.indexOf('золетил') + 'золетил'.length, bad: true },
    ]);
  });
});
