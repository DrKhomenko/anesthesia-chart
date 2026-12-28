import { useMemo } from 'react';
import type { Drug } from '../db/db';
import { ICU_DRUGS_FALLBACK, icuDrugRefsFromRows, mergedDrugChoices } from '../core/icuDrugs';
import { useIcuRows } from '../sync/icuRowsLoad';

/** Справочник анестезии + справочник ОРИТ (с сервера клиники, иначе утверждённый v2), с поиском. */
export function useDrugChoices(anes: Drug[], q: string): Drug[] {
  const st = useIcuRows(true);
  return useMemo(() => mergedDrugChoices(anes, icuDrugRefsFromRows(st.rows) ?? ICU_DRUGS_FALLBACK, q), [anes, st.rows, q]);
}
