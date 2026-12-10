// Препарат, добавленный в справочник вручную: обязательные инициалы того, кто добавил, и подпись «добавил АБ · 10.12.2026».
// Старым и встроенным записям ничего не дописывается: без addedBy подписи нет.

export const INITIALS_REQUIRED = 'Укажите инициалы — кто добавляет препарат';

/** Инициалы для записи: без крайних пробелов. Пустая строка (в т.ч. одни пробелы) — нельзя сохранять. */
export function cleanInitials(s: string | null | undefined): string {
  return (s ?? '').trim();
}

export function initialsOk(s: string | null | undefined): boolean {
  return cleanInitials(s) !== '';
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** «добавил АБ · 10.12.2026»; пусто, если запись не помечена (старая или встроенная). */
export function addedByCaption(d: { addedBy?: string | null; addedAt?: string | null }): string {
  const by = cleanInitials(d.addedBy);
  if (!by) return '';
  const date = d.addedAt ? fmtDate(d.addedAt) : '';
  return date ? `добавил ${by} · ${date}` : `добавил ${by}`;
}
