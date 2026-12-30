// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db, newCase, saveWithAudit, type CaseRec } from '../db/db';
import { applyCommittedCase, useCaseDraft } from './useCase';
import { saveDictation } from './dictationSave';
import { readPath, resetUnsavedForTests, scanJournal, unsavedMarks, writePath } from './unsaved';
import { syncOnce } from '../sync/engine';
import { toRemote } from '../sync/core';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let el: HTMLDivElement;
let draft: ReturnType<typeof useCaseDraft>;
let failing = false;
const fail = () => { if (failing) throw new DOMException('quota', 'QuotaExceededError'); };
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });

function Harness() { draft = useCaseDraft('fake-case', () => {}); return <div>{draft.c ? 'готово' : 'загрузка'}</div>; }
async function mount() {
  el = document.createElement('div'); document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => root!.render(createElement(Harness)));
  for (let i = 0; i < 100 && !draft.c; i++) await tick();
  expect(draft.c).toBeTruthy();
}
beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear(); resetUnsavedForTests();
  failing = false;
  await db.delete(); await db.open();
  await db.cases.put({ ...newCase(), id: 'fake-case', patientName: 'Вымышленный пёс', ageText: '6 лет', weightKg: '28', recovery: { tempAtExtubation: '37' } });
  db.cases.hook('updating', fail);
});
afterEach(async () => {
  failing = false;
  db.cases.hook('updating').unsubscribe(fail);
  if (root) await act(async () => root!.unmount());
  root = null; el?.remove();
});

const fields = [
  { name: 'возраст', path: 'ageText', failed: '7 лет', later: '9 лет' },
  { name: 'вес', path: 'weightKg', failed: '29', later: '14' },
  { name: 'температура', path: 'recovery.tempAtExtubation', failed: '36,8', later: '38,1' },
];
type Source = 'диктовка' | 'другая вкладка' | 'синхронизация';
const cases = fields.flatMap(f => (['диктовка', 'другая вкладка', 'синхронизация'] as Source[]).map(source => ({ ...f, source })));

function patchField(c: CaseRec, path: string, value: string): Partial<CaseRec> {
  const next = writePath(c, path, value) as unknown as Record<string, unknown>;
  const top = path.split('.')[0];
  return { [top]: next[top] } as Partial<CaseRec>;
}

it.each(cases)('$name: поздняя запись ($source) не затирается старой несохранённой правкой', async f => {
  await mount();
  failing = true;
  await act(async () => {
    draft.update(patchField(draft.c!, f.path, f.failed));
    await draft.flush().catch(() => {});
  });
  // Для проверки внешнего изменения берём фактические данные из базы ниже.
  failing = false;
  expect(unsavedMarks().some(m => m.path === f.path && m.value === f.failed)).toBe(true);

  await act(async () => {
    const stored = (await db.cases.get('fake-case'))!;
    if (f.source === 'диктовка' && f.path === 'ageText') {
      await saveDictation({ c: stored, items: [{ kind: 'patient', field: 'ageText', value: f.later, raw: 'возраст 9 лет' }], at: new Date().toISOString(), phase: 'premed' });
    } else if (f.source === 'диктовка') {
      const patch = patchField(stored, f.path, f.later);
      const saved = await saveWithAudit(db.cases, 'Case', { ...stored, ...patch }, { caseId: stored.id, reason: 'голосом' });
      applyCommittedCase(stored.id, patch, saved);
    } else if (f.source === 'другая вкладка') {
      await saveWithAudit(db.cases, 'Case', writePath(stored, f.path, f.later), { caseId: stored.id });
    } else {
      const remote = { ...writePath(stored, f.path, f.later), updatedAt: new Date(Date.now() + 1000).toISOString(), version: stored.version + 1, deviceId: 'fake-other-device' };
      const row = { ...toRemote('cases', remote as never), server_updated_at: new Date().toISOString() };
      await syncOnce({ push: async () => [], pull: async table => table === 'cases' ? [row] : [] }, null);
    }
  });
  if (f.source === 'синхронизация') {
    // Новое правило: pull с сервера не снимает несохранённую правку, даже если запись «позже» (часы другого устройства могут спешить).
    // В базе серверное значение, правка врача остаётся на экране и в отметке до выбора врача.
    expect(readPath(await db.cases.get('fake-case'), f.path)).toBe(f.later);
    const mark = unsavedMarks().find(m => m.path === f.path);
    expect(mark).toMatchObject({ value: f.failed, serverConflict: true, serverValue: f.later });
    expect(readPath(draft.c, f.path)).toBe(f.failed);
    await act(async () => { draft.update({ breed: 'Тестовая порода' }); await draft.flush(); });
    expect(await db.cases.get('fake-case')).toMatchObject({ breed: 'Тестовая порода' });
    expect(readPath(await db.cases.get('fake-case'), f.path)).toBe(f.later);
    expect(unsavedMarks().some(m => m.path === f.path && m.value === f.failed)).toBe(true);
    return;
  }
  // Если диктовка записала поверх открытой несохранённой копии то же поле, новое значение должно быть в базе.
  expect(readPath(await db.cases.get('fake-case'), f.path)).toBe(f.later);

  await act(async () => {
    draft.update({ breed: 'Тестовая порода' });
    await draft.flush();
  });
  const saved = (await db.cases.get('fake-case'))!;
  expect(readPath(saved, f.path)).toBe(f.later);
  expect(saved.breed).toBe('Тестовая порода');
  expect(readPath(draft.c, f.path)).toBe(f.later);
  expect(unsavedMarks().some(m => m.path === f.path)).toBe(false);

  await act(async () => root!.unmount()); root = null; el.remove();
  resetUnsavedForTests(); scanJournal();
  await mount();
  expect(readPath(draft.c, f.path)).toBe(f.later);
  expect(unsavedMarks().some(m => m.path === f.path)).toBe(false);
});

it('неудачная правка, которую никто не заменил, сохраняется при следующем сохранении', async () => {
  await mount();
  failing = true;
  await act(async () => { draft.update({ weightKg: '29' }); await draft.flush().catch(() => {}); });
  failing = false;
  await act(async () => {
    const stored = (await db.cases.get('fake-case'))!;
    await saveWithAudit(db.cases, 'Case', { ...stored, operation: 'Тестовая операция' }, { caseId: stored.id });
    draft.update({ breed: 'Тестовая порода' });
    await draft.flush();
  });
  expect(await db.cases.get('fake-case')).toMatchObject({ weightKg: '29', operation: 'Тестовая операция', breed: 'Тестовая порода' });
});
