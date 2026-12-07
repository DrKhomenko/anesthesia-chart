/**
 * Общие правила экрана сверки голоса (подписи кнопок, янтарь, подсветка фразы).
 * Сверстано так, чтобы позже вынести в общее ядро с ОРИТ: те же названия функций и те же формулировки.
 * Разбор событий остаётся в dictation.ts / voiceParse.ts; дозы и пороги здесь не задаются.
 */
import { itemFlags, type DictItem } from './dictation';

/** Склонение «поле / поля / полей». */
export function fieldsWord(n: number): string {
  const n10 = n % 10, n100 = n % 100;
  return n10 === 1 && n100 !== 11 ? 'поле' : (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 'поля' : 'полей');
}
/** «Проверьте N поля/полей» — под неактивной «Подтвердить». Считает поля, не причины. */
export function checkFieldsLabel(n: number): string {
  return `Проверьте ${n} ${fieldsWord(n)}`;
}
/** «Подтвердить 5 полей», без скобок-счётчика. */
export function confirmFieldsLabel(n: number): string {
  return n > 0 ? `Подтвердить ${n} ${fieldsWord(n)}` : 'Подтвердить';
}

const FLAG_ORDER = (f: string): number => f === 'нет в справочнике' ? 0 : f.startsWith('доза') ? 1 : 2;

/** Причины янтаря у препарата в порядке «справочник · доза · путь», одной строкой. */
export function itemDoubtReasons(it: DictItem): string[] {
  if (it.kind !== 'drug') return [];
  return [...itemFlags(it)].sort((a, b) => FLAG_ORDER(a) - FLAG_ORDER(b));
}

/** Одна строка причин через « · », или undefined, если янтаря нет. */
export function itemDoubtLine(it: DictItem): string | undefined {
  const r = itemDoubtReasons(it);
  return r.length ? r.join(' · ') : undefined;
}

/** Сколько полей-препаратов ещё с непринятым янтарём (не число причин). */
export function doubtfulDrugCount(items: readonly DictItem[], removed?: Set<number>, accepted?: Set<number>): number {
  let n = 0;
  items.forEach((it, i) => {
    if (removed?.has(i) || accepted?.has(i)) return;
    if (itemDoubtLine(it)) n += 1;
  });
  return n;
}

/**
 * «Принять поле» для препарата: доза и путь нужно сначала указать, если их не было.
 * «нет в справочнике» само по себе готовность не блокирует — вручную произвольный препарат завести можно.
 */
export function drugAcceptReady(it: DictItem): boolean {
  if (it.kind !== 'drug') return true;
  if (!it.doseValue) return false;
  if (!it.route) return false;
  return true;
}

export interface PhraseMark { start: number; end: number; bad: boolean }

const fold = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Ищет кусок raw во фразе, не пересекая уже занятые интервалы. */
export function findPhraseSpan(phrase: string, raw: string, occupied: boolean[]): [number, number] | null {
  const needle = fold(raw).trim();
  if (!needle) return null;
  const hay = fold(phrase);
  let from = 0;
  while (from <= hay.length - needle.length) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    let taken = false;
    for (let k = i; k < i + needle.length; k++) if (occupied[k]) { taken = true; break; }
    if (!taken) return [i, i + needle.length];
    from = i + 1;
  }
  return null;
}

/** Собирает метки подсветки: разобранные куски (зелёные) и сомнительные (янтарь). */
export function phraseMarks(phrase: string, chunks: Array<{ raw: string; bad: boolean }>): PhraseMark[] {
  const occupied = new Array<boolean>(fold(phrase).length).fill(false);
  const marks: PhraseMark[] = [];
  for (const ch of chunks) {
    const span = findPhraseSpan(phrase, ch.raw, occupied);
    if (!span) continue;
    for (let k = span[0]; k < span[1]; k++) occupied[k] = true;
    marks.push({ start: span[0], end: span[1], bad: ch.bad });
  }
  return marks.sort((a, b) => a.start - b.start);
}

export function formatClock(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
