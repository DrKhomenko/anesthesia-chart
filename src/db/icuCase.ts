import { db as defaultDb, newCase, saveWithAudit, type CaseRec, type ChartDB } from './db';
import { caseFromImport, type IcuImport } from '../core/icuLink';

export async function caseByLink(linkId: string, database: ChartDB = defaultDb): Promise<CaseRec | undefined> {
  return (await database.cases.filter(c => !c.deletedAt && c.icuLink?.linkId === linkId).toArray())[0];
}
/** Создать карту из данных ОРИТ — только после подтверждения врача. Если карта по этой связи уже есть, вторая не создаётся. */
export async function createCaseFromIcu(imp: IcuImport, database: ChartDB = defaultDb): Promise<{ id: string; existed: boolean }> {
  const ex = await caseByLink(imp.linkId, database);
  if (ex) return { id: ex.id, existed: true };
  const c = caseFromImport(newCase(), imp);
  await saveWithAudit(database.cases, 'Case', c, { caseId: c.id, database });
  return { id: c.id, existed: false };
}
