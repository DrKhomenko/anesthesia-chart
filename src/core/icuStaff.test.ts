import { describe, expect, it } from 'vitest';
import { icuStaffFromRows } from './icuStaff';

const set = (version: number, items: unknown[], kind = 'staff') => ({ tbl: 'refSets', data: { kind, version, createdAt: `2026-12-2${version}T10:00:00Z`, items } });

describe('сотрудники ОРИТ в наркозной карте', () => {
  it('берёт последнюю версию списка и не показывает архивных', () => {
    const rows = [
      set(1, [{ fullName: 'Старый', initials: 'СТ', role: '' }]),
      set(2, [
        { fullName: 'Тест Один', initials: 'то', role: 'Врач ОРИТ', accessRole: 'doctor' },
        { fullName: 'Тест Два', initials: 'ТД', role: '', archived: true },
        { fullName: 'Без инициалов', initials: '' },
      ]),
      set(3, [{ name: 'Препарат' }], 'drugs'),
      { tbl: 'patients', data: {} },
    ];
    expect(icuStaffFromRows(rows)).toEqual([{ fullName: 'Тест Один', initials: 'ТО', role: 'Врач ОРИТ' }]);
  });
  it('нет списка или нет связи — пусто, свободный ввод не мешает', () => {
    expect(icuStaffFromRows(null)).toEqual([]);
    expect(icuStaffFromRows([set(1, [], 'drugs')])).toEqual([]);
  });
});
