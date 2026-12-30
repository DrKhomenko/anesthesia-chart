import { db, saveWithAudit, type CaseRec, type DrugAdmin } from '../db/db';
import { dropMark, type UnsavedMark } from './unsaved';

export async function retryUnsavedMark(mark: UnsavedMark): Promise<void> {
  if (mark.entityType === 'Case' && mark.caseId && mark.field) {
    const current = await db.cases.get(mark.caseId);
    if (!current) return;
    await saveWithAudit(db.cases, 'Case', { ...current, [mark.field]: mark.value } as CaseRec, { caseId: mark.caseId });
    return;
  }
  if (mark.entityType === 'DrugAdmin' && mark.payload) {
    const row = mark.payload as DrugAdmin;
    await saveWithAudit(db.drugAdmins, 'DrugAdmin', row, { caseId: row.caseId });
    return;
  }
  if (mark.payload && mark.entityType && mark.entityId) {
    dropMark(mark.key);
  }
}
