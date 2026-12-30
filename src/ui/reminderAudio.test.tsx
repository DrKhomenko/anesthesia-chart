// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let el: HTMLDivElement;
let play: ReturnType<typeof vi.fn>;
let blocked: boolean;
let webBlocked: boolean;

class FakeAudioContext {
  state = 'suspended';
  currentTime = 0;
  sampleRate = 22050;
  destination = {};
  addEventListener() {}
  async resume() {
    if (webBlocked) throw new DOMException('Blocked', 'NotAllowedError');
    this.state = 'running';
  }
  createBuffer() { return {}; }
  createBufferSource() { return { connect() {}, start() {} }; }
  createOscillator() {
    return { frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
}

beforeEach(() => {
  vi.resetModules();
  blocked = true; webBlocked = true;
  play = vi.fn(() => blocked
    ? Promise.reject(new DOMException('Blocked', 'NotAllowedError'))
    : Promise.resolve());
  vi.stubGlobal('Audio', class {
    muted = false; volume = 1; currentTime = 0; preload = '';
    play = play;
    pause() {}
    setAttribute() {}
  });
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.spyOn(window, 'AudioContext', 'get').mockReturnValue(FakeAudioContext as unknown as typeof AudioContext);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:test') });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; el?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 10)); });
}

describe('звук напоминаний', () => {
  it('не считает звук включённым, если воспроизведение и разблокировка отклонены', async () => {
    const audio = await import('./reminderAudio');
    expect(await audio.unlockReminderAudioAsync()).toBe(false);
    expect(audio.reminderAudioReady()).toBe(false);
    audio.playReminderChime(0);
    await flush();
    expect(audio.reminderAudioReady()).toBe(false);

    blocked = false;
    expect(await audio.unlockReminderAudioAsync()).toBe(true);
    expect(audio.reminderAudioReady()).toBe(true);

    blocked = true;
    audio.playReminderChime(0);
    await flush();
    expect(audio.reminderAudioReady()).toBe(false);
  });

  it('оставляет звук включённым, если работает хотя бы один способ воспроизведения', async () => {
    const audio = await import('./reminderAudio');
    webBlocked = false;
    expect(await audio.unlockReminderAudioAsync()).toBe(true);
    audio.playReminderChime(0);
    await flush();
    expect(audio.reminderAudioReady()).toBe(true);
  });

  it('показывает кнопку включения звука и прежнее напоминание, пока звук заблокирован', async () => {
    const audio = await import('./reminderAudio');
    const { ReminderBar } = await import('./ReminderBar');
    const { newCase, db } = await import('../db/db');
    await db.open();
    const start = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    const c = { ...newCase(), stage: 'maintenance' as const, anesthesiaStartAt: start, anesthesiaEndAt: undefined, isLocked: false };

    el = document.createElement('div'); document.body.appendChild(el);
    root = createRoot(el);
    const button = () => el.querySelector<HTMLButtonElement>('button[aria-label="Включить звук напоминания"]');
    await act(async () => root!.render(createElement(ReminderBar, { c, ticks: [], onAddEntry() {} })));
    await flush();
    expect(el.querySelector('.remind-line.due')?.textContent).toContain('мин без записи · внести');
    expect(button()).not.toBeNull();

    await act(async () => { await audio.unlockReminderAudioAsync(); });
    await flush();
    expect(button()).not.toBeNull();
    await act(async () => button()!.click());
    await flush();
    expect(button()).not.toBeNull();
    expect(el.querySelector('.remind-line.due')?.textContent).toContain('мин без записи · внести');

    blocked = false;
    await act(async () => button()!.click());
    await flush();
    expect(button()).toBeNull();

    blocked = true;
    await act(async () => audio.playReminderChime(0));
    await flush();
    expect(button()).not.toBeNull();
    expect(el.querySelector('.remind-line.due')?.textContent).toContain('мин без записи · внести');
  });
});
