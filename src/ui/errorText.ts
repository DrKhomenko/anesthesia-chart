/** Текст ошибки из любого thrown-значения: Error, DOMException, строка, событие воркера. */
export function errorText(e: unknown): string {
  if (e == null) return 'неизвестная ошибка';
  if (typeof e === 'string') {
    const s = e.trim();
    return s || 'неизвестная ошибка';
  }
  if (e instanceof Error) {
    const msg = (e.message || '').trim();
    return msg || e.name || 'неизвестная ошибка';
  }
  if (typeof e === 'object') {
    const o = e as { message?: unknown; name?: unknown; type?: unknown };
    if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
    if (typeof o.name === 'string' && o.name.trim()) return o.name.trim();
    if (typeof o.type === 'string' && o.type.trim()) return o.type.trim();
  }
  try {
    const s = String(e).trim();
    return s && s !== '[object Object]' ? s : 'неизвестная ошибка';
  } catch {
    return 'неизвестная ошибка';
  }
}

/** Понятное объяснение для врача; исходная ошибка нужна только для диагностики. */
export function userError(e: unknown, fallback = 'произошла непредвиденная ошибка'): string {
  console.error(e);
  const text = errorText(e);
  const o = (e && typeof e === 'object' ? e : {}) as { name?: unknown; inner?: unknown };
  const inner = o.inner ? errorText(o.inner) + ' ' + String((o.inner as { name?: unknown }).name ?? '') : '';
  const all = [String(o.name ?? ''), text, inner].join(' ');
  if (/quota|disk.*full|no space/i.test(all)) return 'на устройстве недостаточно места для хранения данных';
  if (/failed to fetch|networkerror|load failed|network request failed|offline/i.test(all)) return 'нет связи с сервером';
  if (/timeout|timed out|AbortError/i.test(all)) return 'действие не завершилось вовремя';
  if (/Нет canvas/.test(text)) return 'не удалось обработать изображение';

  let t = text.replace(/\s*Запись не сохранена\.?$/, '')
    .replace(/OpenRouter/g, 'сервиса распознавания')
    .replace(/PaddleOCR|Paddle rec/g, 'распознавание')
    .replace(/\s*\(CORS\)/g, '')
    .replace(/\bJSON\b/g, 'в нужном формате')
    .replace(/Ключ API/, 'Ключ доступа')
    .trim();
  t = t.replace(/модель ответила не в нужном формате/i, 'сервис распознавания прислал непонятный ответ')
       .replace(/Модель вернула не в нужном формате/i, 'Сервис распознавания прислал непонятный ответ');
  const latin = t.match(/[A-Za-z]+/g) ?? [];
  if (/[А-Яа-яЁё]/.test(t) && latin.every(w => ['Sevo', 'Iso'].includes(w))) return t.replace(/\.$/, '');
  if (/IndexedDB|Database|Transaction|DataError|ConstraintError|InvalidStateError|UnknownError|VersionError|ReadOnly/i.test(all))
    return 'не удалось обратиться к хранилищу устройства';
  return fallback;
}

export function saveErrorText(e: unknown): string {
  return 'Не сохранено: ' + userError(e) + '. Попробуйте ещё раз.';
}

export function stepError(step: string, e: unknown): Error {
  const text = errorText(e);
  const err = new Error(text.startsWith(`${step}:`) ? text : `${step}: ${text}`);
  return err;
}

export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      v => { clearTimeout(t); resolve(v); },
      e => { clearTimeout(t); reject(e); },
    );
  });
}

export function releaseCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}
