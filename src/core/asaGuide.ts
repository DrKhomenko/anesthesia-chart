/** Ветеринарная шкала физического статуса ASA (собаки и кошки): краткая памятка. */
export interface AsaGuideRow { cls: 1 | 2 | 3 | 4 | 5; roman: string; text: string; examples: string }

export const ASA_GUIDE: AsaGuideRow[] = [
  { cls: 1, roman: 'I', text: 'Здоровое животное', examples: 'плановая кастрация или стерилизация' },
  { cls: 2, roman: 'II', text: 'Лёгкое системное заболевание без ограничения функций', examples: 'компенсированный шум в сердце, лёгкое обезвоживание, пожилой возраст без органной недостаточности' },
  { cls: 3, roman: 'III', text: 'Тяжёлое системное заболевание', examples: 'анемия, умеренное обезвоживание, стабильная ХБП или сердечная недостаточность, лихорадка' },
  { cls: 4, roman: 'IV', text: 'Угрожающее жизни заболевание', examples: 'шок, декомпенсированная сердечная недостаточность, сепсис, заворот желудка, тяжёлая уремия' },
  { cls: 5, roman: 'V', text: 'Умирающий пациент: без операции не выживет 24 ч', examples: 'терминальный шок, тяжёлая политравма' },
];
export const ASA_E_TEXT = 'Экстренное вмешательство — добавляется к любому классу (например, III E)';

const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5 };

/** ASA указан: число 1–5, строка «1»–«5» или римское «I»–«V» (можно с «E»). */
export function asaKnown(v: unknown): boolean {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 && v <= 5;
  if (typeof v !== 'string') return false;
  const t = v.trim().toUpperCase().replace(/\s*E$/, '');
  if (/^[1-5]$/.test(t)) return true;
  return t in ROMAN;
}

/** Напоминание об ASA: только у незавершённой карты без указанного класса. Ничего не блокирует. */
export function asaReminderDue(c: { asaClass: unknown; stage: string; isLocked: boolean }): boolean {
  return !asaKnown(c.asaClass) && c.stage !== 'closed' && !c.isLocked;
}
