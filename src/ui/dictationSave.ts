import { trackWrite } from './unsaved';
import { db, assertGasCompatible, newDrugAdmin, newNamedDrugAdmin, recalcAdmin, workingWeight, saveWithAudit, uuid, upsertVitalTick, type CaseRec, type Drug, type DrugPhase } from '../db/db';
import type { DictItem } from '../core/dictation';
import { casePatchFor, drugAdminNote, voiceValuesToTickPatch } from '../core/dictationApply';
import { displayDrugName, isOffFormulary } from '../core/formulary';
import { applyCommittedCase, caseForWrite, serializeCaseWrites, writeCaseChanges } from './useCase';
import { findTickAtMinute } from '../core/vision';

export interface DictationSave {
  c: CaseRec;
  items: DictItem[];
  at: string;
  phase: DrugPhase;
  /** Показатели из той же фразы (только если вызывающий экран сам их не пишет). */
  vitals?: { values: Record<string, string>; mapManual: boolean };
  gasReplacement?: string;
  draftId?: string;
}

/** Препараты, события карты и показатели записываются одной транзакцией: всё или ничего.
 *  Справочник db.drugs при этом не пополняется. */
export function saveDictation(p: DictationSave): Promise<void> {
  return serializeCaseWrites(() => trackWrite('dictation:' + (p.draftId ?? p.c.id), () => saveDictationNow(p)));
}

async function saveDictationNow(p: DictationSave): Promise<void> {
  const { c, items, at, phase } = p;
  const draftId = p.draftId ?? uuid();
  let committed: { patch: Partial<CaseRec>; saved: CaseRec } | null = null;
  await db.transaction('rw', [db.cases, db.drugs, db.drugAdmins, db.vitals, db.events, db.audit], async () => {
    const current = await caseForWrite(c.id);
    if (current?.savedDraftIds?.includes(draftId)) return;
    if (await db.drugAdmins.where('caseId').equals(c.id).filter(a => a.draftId === draftId).first()) return;
    if (await db.vitals.where('caseId').equals(c.id).filter(t => t.draftId === draftId).first()) return;

    const vitals = p.vitals ? voiceValuesToTickPatch(p.vitals.values, p.vitals.mapManual) : undefined;
    if (vitals) {
      const ticks = await db.vitals.where('caseId').equals(c.id).toArray();
      assertGasCompatible(findTickAtMinute(ticks, at), vitals, p.gasReplacement);
    }
    if (current) {
      const patch: Partial<CaseRec> = {
        ...casePatchFor(current, items, at).patch,
        savedDraftIds: [...(current.savedDraftIds ?? []), draftId],
      };
      const saved = await writeCaseChanges(c.id, current, patch, 'голосом');
      committed = { patch, saved };
    }
    for (let index = 0; index < items.length; index++) {
      const it = items[index];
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
        id: draftId + ':drug:' + index,
        draftId,
        doseValue: it.doseValue ?? '',
        doseUnit: it.doseUnit ?? base.doseUnit,
        route: it.route ?? base.route,
        note: drugAdminNote(it),
        ...(it.volumeMl ? { manualOverride: true, overrideReason: 'назван голосом', volumeMl: Number(it.volumeMl.replace(',', '.')) } : {}),
      };
      await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin(row, workingWeight(c) ?? ''), { caseId: c.id, reason: 'голосом' });
    }
    if (vitals && Object.keys(vitals).length) {
      await upsertVitalTick({ caseId: c.id, at, patch: vitals, reason: 'голосом', gasReplacement: p.gasReplacement, draftId });
    }
  });
  // Присваивание происходит внутри транзакции.
  const done = committed as { patch: Partial<CaseRec>; saved: CaseRec } | null;
  if (done) applyCommittedCase(c.id, done.patch, done.saved);
}
