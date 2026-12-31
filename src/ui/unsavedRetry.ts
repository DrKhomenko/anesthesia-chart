import { db, recalcAdmin, workingWeight, saveWithAudit, type CaseRec, type DrugAdmin } from '../db/db';
import { isVolumeConflict, parseVolumeDraft, rawVolumeDraft, VolumeConflictError } from '../db/volumeBase';
import { clearWriteFailures, dropMark, readPath, unsavedMarks, writePath, type UnsavedMark } from './unsaved';
import { applyCommittedCase, serializeCaseWrites } from './useCase';

export function canRetryMark(mark: UnsavedMark): boolean {
  if (mark.legacy) return false;
  return mark.entityType === 'Case' || mark.entityType === 'DrugAdmin';
}

export async function retryUnsavedMark(mark: UnsavedMark): Promise<void> {
  if (!canRetryMark(mark)) return;
  if (mark.entityType === 'Case' && mark.caseId && (mark.path || mark.field)) {
    const path = mark.path || mark.field!;
    await serializeCaseWrites(async () => {
      const current = await db.cases.get(mark.caseId!);
      if (!current) return;
      const next = writePath(current, path, mark.value);
      const saved = await saveWithAudit(db.cases, 'Case', next as CaseRec, { caseId: mark.caseId });
      applyCommittedCase(mark.caseId!, withRemaining(saved, mark.caseId!), saved);
    });
    return;
  }
  if (mark.entityType === 'DrugAdmin' && mark.payload) {
    const stored = mark.entityId ? await db.drugAdmins.get(mark.entityId) : undefined;
    if (stored && isVolumeConflict(stored, parseVolumeDraft(rawVolumeDraft(stored.id)))) throw new VolumeConflictError();
    const path = mark.path || mark.field;
    let row = stored && path ? writePath(stored, path, mark.value) : mark.payload as DrugAdmin;
    // Доза, единицы, концентрация и вес связаны: мг и мл пересчитываем, как при обычной правке.
    const c = await db.cases.get(row.caseId);
    row = recalcAdmin(row, !c ? row.weightKgUsed : workingWeight(c) === null ? '' : workingWeight(c) || row.weightKgUsed);
    await saveWithAudit(db.drugAdmins, 'DrugAdmin', row, { caseId: row.caseId });
  }
}

export async function discardUnsavedMark(mark: UnsavedMark): Promise<void> {
  dropMark(mark.key);
  if (mark.legacy) {
    for (const m of unsavedMarks()) {
      if (!m.legacy || (m.caseId || '') !== (mark.caseId || '')) continue;
      dropMark(m.key);
      try { localStorage.removeItem('anes.unsaved.' + m.key.replace(/^legacy:/, '')); } catch { /* ignore */ }
    }
    try { if (mark.caseId) localStorage.removeItem('anes.casepending.' + mark.caseId); } catch { /* ignore */ }
    return;
  }
  if (mark.caseId && !unsavedMarks().some(m => !m.legacy && m.caseId === mark.caseId)) {
    clearWriteFailures('case-flush:' + mark.caseId);
    if (mark.entityId) clearWriteFailures((mark.entityType || 'Case') + ':' + mark.entityId);
  }
  if (mark.entityType === 'Case' && mark.caseId) {
    const saved = await db.cases.get(mark.caseId);
    if (saved) applyCommittedCase(mark.caseId, withRemaining(saved, mark.caseId), saved);
  }
}

export function dbValue(mark: UnsavedMark, row: unknown) {
  return readPath(row, mark.path || mark.field || '');
}

function withRemaining(saved: CaseRec, caseId: string): CaseRec {
  let next = saved;
  for (const m of unsavedMarks()) {
    if (m.legacy || m.entityType !== 'Case' || m.caseId !== caseId) continue;
    const path = m.path || m.field;
    if (path) next = writePath(next, path, m.value);
  }
  return next;
}
