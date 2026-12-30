import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, 'QuickEntrySheet.tsx'), 'utf8');
const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');
const tail = css.slice(css.indexOf('/* ---- «Новая запись»: клавиатура не перекрывается кнопками'));

describe('«Новая запись»: клавиатура на iPhone и правки экрана ввода', () => {
  it('внизу одна строка «не измерялось · Далее →», «Отмена» и нижнее «Готово» убраны', () => {
    expect(src).not.toContain('Отмена');
    expect(src).not.toContain('qe-foot');
    expect(src).toContain('>не измерялось</button>');
    expect(src).toContain('onClick={next}>Далее →</button>');
    expect(src).not.toContain("last ? 'Готово' : 'Далее →'");
  });

  it('«Сохранить» — в шапке справа и сохраняет введённое', () => {
    const head = src.slice(src.indexOf('<div className="shtitle">'), src.indexOf('{state.mergeNote'));
    expect(head).toContain('className="qe-done"');
    expect(head).toContain('>Сохранить</button>');
    expect(head).toContain('if (needGas) setGasMissing(true); else commit();');
    // единственная зелёная главная кнопка — «Далее»
    expect(src.slice(src.indexOf('<div className="qe-nav">')).match(/btn pri/g)?.length).toBe(1);
  });

  it('касание фона не закрывает лист и не теряет введённое', () => {
    expect(src).toContain('<Overlay className="ov center qe-ov" onBack={onCancel}>');
    expect(src).not.toContain('qe-ov" onClick={onCancel}');
  });

  it('«не понял» — куски через « · »', () => {
    expect(src).toContain("voiceParsed.unknown.join(' · ')");
  });

  it('«не понял» на этом экране — обычный размер и вес, янтарный', () => {
    expect(tail).toMatch(/\.qe-sheet \.qe-voice-unk\{[^}]*font-weight:400/);
    expect(tail).toMatch(/\.qe-sheet \.qe-voice-unk\{[^}]*font-size:14px/);
    expect(tail).toMatch(/\.qe-sheet \.qe-voice-unk\{[^}]*color:var\(--amber-text\)/);
  });

  it('голосовая фраза — многострочное поле, переносится целиком', () => {
    expect(src).toContain('<textarea id="qe-voice"');
    expect(src).not.toContain('<input id="qe-voice"');
    expect(tail).toMatch(/\.qe-voice-row textarea\{[^}]*white-space:pre-wrap/);
    expect(tail).toMatch(/\.qe-voice-row textarea\{[^}]*overflow-wrap:anywhere/);
  });

  it('клавиатура не сжимается и не прячется под кнопками, лист прокручивается', () => {
    expect(tail).toMatch(/\.sheet\.wide\.qe-sheet\{overflow-y:auto/);
    expect(tail).toMatch(/\.qe-keys\{flex:0 0 auto;min-height:auto/);
    expect(tail).toMatch(/\.qe-nav\{position:static/);
    // у клавиш есть нижняя граница высоты — ниже не становятся и не исчезают
    expect(tail).toMatch(/\.qe-key\{min-height:44px/);
    expect(tail).toMatch(/@media \(max-height:700px\)\{\s*\.qe-key\{height:40px;min-height:40px/);
  });

  it('«Все как прошлый» не тронут', () => {
    expect(src).toContain('>Все как прошлый</button>');
  });

  it('черновик «Новой записи» пишется на каждое изменение и удаляется после сохранения', () => {
    expect(src).toContain('writeQeDraft(draftKey, snap())');
    expect(src).toContain('savedRef.current = true; clearQeDraft(draftKey);');
  });

  it('нижняя строка вне прокрутки, чипы «Режим» переносятся', () => {
    expect(src).toContain('</div>\n      {!needGas && field && <div className="qe-pad">');
    expect(src.indexOf('className="qe-pad"')).toBeLessThan(src.indexOf('className="qe-nav"'));
    expect(css).toMatch(/\.qe-mode-chips,\.qe-mode \.chipbar\{flex-wrap:wrap/);
  });
});
