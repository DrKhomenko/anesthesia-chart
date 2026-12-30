import { trackWrite } from './unsaved';
import { db, upsertVitalTick, type CaseRec, type VitalTick } from '../db/db';
import { applyCommittedCase, caseForWrite, serializeCaseWrites, writeCaseChanges } from './useCase';
import { findTickAtMinute } from '../core/vision';

/** Показатели и изменения карты (запомненный газ, этап) сохраняются вместе. */
export function saveVitalWithCase(...args: Parameters<typeof saveVitalWithCaseNow>): Promise<VitalTick> {
  const key = 'vital:' + args[0].caseId + ':' + (args[0].draftId ?? String(args[0].at));
  return serializeCaseWrites(() => trackWrite(key, () => saveVitalWithCaseNow(...args)));
}

async function saveVitalWithCaseNow(
  opts: Parameters<typeof upsertVitalTick>[0],
  makePatch: (c: CaseRec) => Partial<CaseRec>,
): Promise<VitalTick> {
  let committed: { patch: Partial<CaseRec>; saved: CaseRec } | null = null;
  const result = await db.transaction('rw', db.cases, db.vitals, db.audit, async () => {
    const current = await caseForWrite(opts.caseId);
    if (opts.draftId) {
      const ticks = await db.vitals.where('caseId').equals(opts.caseId).toArray();
      const prev = ticks.find(t => t.draftId === opts.draftId);
      if (current?.savedDraftIds?.includes(opts.draftId) || prev) {
        const tick = prev ?? findTickAtMinute(ticks, opts.at);
        if (tick) return tick;
        throw new Error('Эта запись уже была сохранена.');
      }
    }
    const tick = await upsertVitalTick(opts);
    if (current) {
      const patch = { ...makePatch(current) };
      if (opts.draftId) patch.savedDraftIds = [...(current.savedDraftIds ?? []), opts.draftId];
      if (Object.keys(patch).length) {
        const saved = await writeCaseChanges(opts.caseId, current, patch, opts.reason ?? undefined);
        committed = { patch, saved };
      }
    }
    return tick;
  });
  const done = committed as { patch: Partial<CaseRec>; saved: CaseRec } | null;
  if (done) applyCommittedCase(opts.caseId, done.patch, done.saved);
  return result;
}
