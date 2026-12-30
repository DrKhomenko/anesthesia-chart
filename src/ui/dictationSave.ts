import { db, assertGasCompatible, newDrugAdmin, newNamedDrugAdmin, recalcAdmin, saveWithAudit, upsertVitalTick, type CaseRec, type Drug, type DrugPhase } from '../db/db';
import type { DictItem } from '../core/dictation';
import { casePatchFor, drugAdminNote, voiceValuesToTickPatch } from '../core/dictationApply';
import { displayDrugName, isOffFormulary } from '../core/formulary';
import { patchOpenCase } from './useCase';
import { findTickAtMinute } from '../core/vision';

export interface DictationSave {
  c: CaseRec;
  items: DictItem[];
  at: string;
  phase: DrugPhase;
  /** Показатели из той же фразы (только если вызывающий экран сам их не пишет). */
  vitals?: { values: Record<string, string>; mapManual: boolean };
  gasReplacement?: string;
}

/** Записывает выбранное: поля карты — через черновик открытой карты, препараты — строками введений, показатели — минутой.
 *  Справочник db.drugs при этом не пополняется. */
export async function saveDictation(p: DictationSave): Promise<void> {
  const { c, items, at, phase } = p;
  // Проверяем конфликт газа до записи препаратов и других данных диктовки.
  if (p.vitals) {
    const ticks = await db.vitals.where('caseId').equals(c.id).toArray();
    assertGasCompatible(findTickAtMinute(ticks, at), voiceValuesToTickPatch(p.vitals.values, p.vitals.mapManual), p.gasReplacement);
  }
  const { patch } = casePatchFor(c, items, at);
  if (Object.keys(patch).length) {
    if (!patchOpenCase(cur => casePatchFor(cur, items, at).patch)) {
      const fresh = await db.cases.get(c.id);
      if (fresh) await saveWithAudit(db.cases, 'Case', { ...fresh, ...casePatchFor(fresh, items, at).patch }, { caseId: c.id });
    }
  }
  for (const it of items) {
    if (it.kind !== 'drug') continue;
    let drug: Drug | undefined = it.drugId ? await db.drugs.get(it.drugId) : undefined;
    if (drug?.deletedAt) drug = undefined;
    const name = displayDrugName(it.name);
    const off = it.isNew || isOffFormulary(it.name);
    const base = drug
      ? { ...newDrugAdmin(c, drug, { phase, givenAt: at }), drugNameSnapshot: name, ...(off ? { offFormulary: true as const } : {}) }
      : newNamedDrugAdmin(c, it.name, { phase, givenAt: at, offFormulary: off });
    const row = {
      ...base,
      doseValue: it.doseValue ?? '',
      doseUnit: it.doseUnit ?? base.doseUnit,
      route: it.route ?? base.route,
      note: drugAdminNote(it),
      ...(it.volumeMl ? { manualOverride: true, overrideReason: 'назван голосом', volumeMl: Number(it.volumeMl.replace(',', '.')) } : {}),
    };
    await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin(row, c.weightKg), { caseId: c.id, reason: 'голосом' });
  }
  if (p.vitals && Object.keys(p.vitals.values).length) {
    await upsertVitalTick({ caseId: c.id, at, patch: voiceValuesToTickPatch(p.vitals.values, p.vitals.mapManual), reason: 'голосом', gasReplacement: p.gasReplacement });
  }
}
