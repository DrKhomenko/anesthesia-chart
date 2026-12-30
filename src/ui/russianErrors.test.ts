import { afterEach, expect, it, vi } from 'vitest';
import { saveErrorText, userError } from './errorText';
import { cloudErrorText } from './visionClient';
import { describeSyncError, storedSyncError, SyncHttpError } from '../sync/core';

afterEach(() => vi.restoreAllMocks());

it('показывает ошибки по-русски и оставляет технические подробности в консоли', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const unknown = new Error('Unexpected internal failure');
  expect(saveErrorText(unknown)).toBe('Не сохранено: произошла непредвиденная ошибка. Попробуйте ещё раз.');
  expect(log).toHaveBeenCalledWith(unknown);
  const wrapped = Object.assign(new Error('Transaction aborted'), { inner: new DOMException('The quota has been exceeded.', 'QuotaExceededError') });
  expect(saveErrorText(wrapped)).toContain('недостаточно места');
  expect(userError(new Error('В эту минуту уже записано Sevo 2%. Заменить на «без газа»? Запись не сохранена.')))
    .toBe('В эту минуту уже записано Sevo 2%. Заменить на «без газа»?');
  expect(cloudErrorText('model: Unexpected server response')).not.toMatch(/[A-Za-z]/);
  expect(cloudErrorText('model: Failed to fetch')).toBe('нет связи');

  const sync = describeSyncError(new SyncHttpError(400, 'Invalid login credentials'));
  expect(sync).toContain('Неверная почта или пароль');
  expect(sync).not.toMatch(/[A-Za-z]/);
  expect(storedSyncError('Вход устарел — войдите заново. Invalid refresh token (HTTP 401)')).toBe('Вход устарел — войдите заново.');
  expect(storedSyncError('cases:123 QuotaExceededError')).not.toMatch(/[A-Za-z]/);
});
