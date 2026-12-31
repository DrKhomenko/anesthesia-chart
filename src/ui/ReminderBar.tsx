import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getLocalSettings, updateLocalSettings, type CaseRec, type LocalSettings } from '../db/db';
import {
  formatCountdown, isReminderDue, lastVitalsAt, msUntilDue, normalizeReminderInterval,
  reminderActive, snoozeUntil,
} from '../core/reminder';
import { holdWakeLock, playReminderChime, reminderAudioReady, subscribeReminderAudio, unlockReminderAudio } from './reminderAudio';

export function ReminderBar({ c, ticks, onAddEntry }: {
  c: CaseRec;
  ticks: { at: string; deletedAt?: string | null }[];
  onAddEntry: () => void;
}) {
  const [loc, setLoc] = useState<LocalSettings | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [snooze, setSnooze] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const soundOn = useSyncExternalStore(subscribeReminderAudio, reminderAudioReady);
  const openedAt = useRef(new Date().toISOString());
  const wasDue = useRef(false);

  useEffect(() => { void getLocalSettings().then(s => { setLoc(s); }); }, []);
  useEffect(() => {
    const i = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(i);
  }, []);

  const enabled = loc ? loc.reminderEnabled !== false : true;
  const interval = normalizeReminderInterval(loc?.reminderIntervalMin);
  const active = reminderActive({
    enabled, stage: c.stage, anesthesiaStartAt: c.anesthesiaStartAt,
    anesthesiaEndAt: c.anesthesiaEndAt, isLocked: c.isLocked,
  });
  const last = lastVitalsAt(ticks);
  const due = active && isReminderDue({
    now, lastVitalsAt: last, anesthesiaStartAt: c.anesthesiaStartAt,
    fallbackAt: openedAt.current, intervalMin: interval, snoozeUntil: snooze,
  });
  const left = msUntilDue({
    now, lastVitalsAt: last, anesthesiaStartAt: c.anesthesiaStartAt,
    fallbackAt: openedAt.current, intervalMin: interval, snoozeUntil: snooze,
  });

  useEffect(() => { setSnooze(null); }, [last]);

  useEffect(() => {
    if (!active) return;
    return holdWakeLock();
  }, [active]);

  useEffect(() => {
    if (due && !wasDue.current) {
      setFlash(true);
      playReminderChime(0);
      wasDue.current = true;
    }
    if (!due) { wasDue.current = false; setFlash(false); }
  }, [due]);
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(false), 900);
    return () => window.clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    if (!due || !active) return;
    const i = window.setInterval(() => playReminderChime(), 30_000);
    return () => window.clearInterval(i);
  }, [due, active]);

  const persist = async (patch: Partial<LocalSettings>, unlock = false) => {
    if (unlock) {
      unlockReminderAudio();
    }
    const next = await updateLocalSettings(patch);
    setLoc(next);
  };

  const toggle = () => {
    void persist({ reminderEnabled: !enabled }, true);
  };
  const later = () => {
    unlockReminderAudio();
    setSnooze(snoozeUntil(new Date(), interval));
    setFlash(false);
  };
  const add = () => {
    unlockReminderAudio();
    onAddEntry();
  };

  // Одна строка. Когда пора — тёмно-синяя, нажатие открывает «Новую запись» (своей кнопки «+ Запись» нет).
  const anchor = last ?? c.anesthesiaStartAt ?? openedAt.current;
  const sinceMin = Math.max(0, Math.floor((now.getTime() - new Date(anchor).getTime()) / 60_000));
  const ended = !active && enabled && (c.anesthesiaEndAt || c.stage === 'closed');
  const text = due ? '⏱ ' + sinceMin + ' мин без записи · внести'
    : !enabled ? '⏱ Напоминание выключено ·'
    : ended ? '⏱ Напоминания выключены: анестезия окончена'
    : active ? '⏱ Следующая запись через ' + formatCountdown(left)
    : '⏱ Напоминания каждые ' + interval + ' мин';
  return <>
    {flash && <div className="remind-flash" aria-hidden="true" />}
    <div className={'remind-line' + (due ? ' due' : '') + (!enabled ? ' off' : '')}>
      {due
        ? <button type="button" className="remind-line-main" onClick={add}><span className="remind-wide">{text}</span><span className="remind-narrow">{'⏱ ' + sinceMin + ' мин без записи'}</span></button>
        : <span className="remind-line-main">{text}</span>}
      {active && due && !soundOn && <button type="button" className="remind-line-act" onClick={() => { unlockReminderAudio(); playReminderChime(0); }} aria-label="Включить звук напоминания" title="Включить звук">🔔̸</button>}
      {due && <button type="button" className="remind-line-act" onClick={later}>Позже</button>}
      <button type="button" className="remind-line-act" onClick={toggle} aria-pressed={enabled} aria-label={enabled ? 'Выключить напоминания' : 'Включить напоминания'}>{enabled ? <><span className="remind-wide">Выключить напоминание</span><span className="remind-narrow">Выключить</span></> : 'включить'}</button>
    </div>
  </>;
}
