import { useMemo } from 'react';
import { icuStaffFromRows } from '../core/icuStaff';
import { useIcuRows } from '../sync/icuRowsLoad';

/** Подсказки из справочника сотрудников ОРИТ под полем бригады или инициалов. Поле остаётся свободным текстом. */
export function IcuStaffPick({ value, onPick, mode = 'name' }: { value: string; onPick: (v: string) => void; mode?: 'name' | 'initials' }) {
  const st = useIcuRows(true);
  const staff = useMemo(() => icuStaffFromRows(st.rows), [st.rows]);
  if (!staff.length) return null;
  const val = (m: (typeof staff)[number]) => (mode === 'initials' ? m.initials : m.fullName || m.initials);
  const cur = staff.find(m => val(m) === value.trim());
  return (
    <select aria-label="Из справочника ОРИТ" value={cur ? val(cur) : ''} onChange={e => { if (e.target.value) onPick(e.target.value); }}
      style={{ marginTop: 6, minHeight: 44, width: '100%', maxWidth: '100%', fontSize: 16, color: 'var(--mut)' }}>
      <option value="">из справочника ОРИТ…</option>
      {staff.map(m => <option key={m.initials} value={val(m)}>{[m.fullName || m.initials, m.initials, m.role].filter(Boolean).join(' · ')}</option>)}
    </select>
  );
}
