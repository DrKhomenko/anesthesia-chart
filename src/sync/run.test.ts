import { describe, it, expect } from 'vitest';
import { syncConfigured, syncSkipReason } from './run';
import type { LocalSettings } from '../db/db';

const signedIn: LocalSettings = {
  id: 'local',
  recognitionProvider: 'on-device',
  recognitionBaseUrl: '',
  recognitionModel: '',
  recognitionApiKey: '',
  recognitionFallbackModels: [],
  storePhotoThumbnail: false,
  activeMonitorId: null,
  activeMachineId: null,
  syncEnabled: true,
  syncProvider: 'icu',
  syncUrl: 'https://icu.example',
  syncAnonKey: '',
  syncEmail: 'clinic@example.com',
  syncRefreshToken: 'refresh-token',
};

describe('syncSkipReason', () => {
  it('ручная синхронизация называет причину, а не молчит', () => {
    expect(syncSkipReason(signedIn, false)).toBe('нет сети');
    expect(syncSkipReason({ ...signedIn, syncEnabled: false }, true)).toBe('синхронизация выключена');
    expect(syncSkipReason({ ...signedIn, syncUrl: '' }, true)).toBe('не указан адрес сервера');
    expect(syncSkipReason({ ...signedIn, syncProvider: 'supabase', syncAnonKey: '' }, true)).toBe('не указан адрес сервера');
    expect(syncSkipReason({ ...signedIn, syncRefreshToken: '' }, true)).toBe('нет входа — войдите почтой и паролем');
    expect(syncSkipReason({ ...signedIn, syncRefreshToken: '', syncNeedsLogin: true }, true)).toBe('нужно войти на новый сервер клиники');
    expect(syncSkipReason({ ...signedIn, syncRefreshToken: undefined }, true)).toBe('нет входа — войдите почтой и паролем');
    expect(syncSkipReason(signedIn, true)).toBeNull();
    expect(syncConfigured(signedIn)).toBe(true);
    expect(syncConfigured({ ...signedIn, syncRefreshToken: '' })).toBe(false);
  });
});
