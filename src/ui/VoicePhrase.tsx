import type { ReactNode } from 'react';
import type { PhraseMark } from '../core/voiceReview';

/** Распознанная фраза целиком, без обрезки: разобранное — зелёным, сомнительное — янтарём. */
export function VoicePhrase({ phrase, marks }: { phrase: string; marks: PhraseMark[] }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start < pos) continue;
    if (m.start > pos) parts.push(phrase.slice(pos, m.start));
    parts.push(<mark key={m.start} className={m.bad ? 'vmark bad' : 'vmark'}>{phrase.slice(m.start, m.end)}</mark>);
    pos = m.end;
  }
  if (pos < phrase.length) parts.push(phrase.slice(pos));
  return <div className="vphrase">{parts}</div>;
}
