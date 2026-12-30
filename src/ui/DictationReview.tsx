import { workingWeight } from '../db/db';
import { ChooseWeight } from './ServerConflictChoice';
import type { DrugPhase, CaseRec } from '../db/db';
import { itemTitle, type DictItem, type DictRoute } from '../core/dictation';
import { casePatchFor } from '../core/dictationApply';
import { drugAcceptReady, findPhraseSpan, itemDoubtLine } from '../core/voiceReview';
import { dictDrugTitle, dictDrugVolume, type CatalogConc } from '../core/drugVolume';

const PHASES: { key: DrugPhase; ru: string }[] = [
  { key: 'premed', ru: 'Премед' }, { key: 'induction', ru: 'Индукция' }, { key: 'maintenance', ru: 'Поддерж.' }, { key: 'recovery', ru: 'Пробужд.' }];
const ROUTES: DictRoute[] = ['в/в', 'в/м', 'п/к', 'внутрь'];

export type DrugDraft = Partial<{ doseValue: string; doseUnit: 'mg/kg' | 'mcg/kg'; route: DictRoute }>;

export function mergeDictItem(it: DictItem, draft?: DrugDraft): DictItem {
  if (it.kind !== 'drug' || !draft) return it;
  const next = { ...it };
  if (draft.doseValue !== undefined) {
    next.doseValue = draft.doseValue;
    if (!draft.doseValue) delete next.doseValue;
  }
  if (draft.doseUnit !== undefined) next.doseUnit = draft.doseUnit;
  if (draft.route !== undefined) next.route = draft.route;
  return next;
}

export interface VitalHit { key: string; label: string; value: string; unit?: string; source: string }

/** Предпросмотр распознанного: янтарная рамка и одна строка причин, без отдельных меток. Ничего не сохраняет. */
export function DictationReview({ c, items, removed, onToggle, phase, onPhase, at, drafts, onPatch, accepted, onAccept, bindDoubt, vitals, phrase, showPhase = true, catalog }: {
  c: CaseRec; items: DictItem[]; removed: Set<number>; onToggle: (idx: number) => void;
  phase: DrugPhase; onPhase: (p: DrugPhase) => void; at: string;
  drafts: Record<number, DrugDraft>;
  onPatch: (idx: number, patch: DrugDraft) => void;
  accepted: Set<number>;
  onAccept: (idx: number) => void;
  bindDoubt?: (el: HTMLDivElement | null, doubt: boolean) => void;
  vitals?: VitalHit[];
  phrase?: string;
  showPhase?: boolean;
  /** Справочник клиники: концентрация для объёма в мл. */
  catalog?: CatalogConc[];
}) {
  const merged = items.map((it, k) => mergeDictItem(it, drafts[k]));
  const allReplaces = casePatchFor(c, merged, at).replaces;
  const hasDrug = merged.some((i, k) => i.kind === 'drug' && !removed.has(k));
  const src = (raw: string) => {
    if (!phrase || !raw) return raw;
    const span = findPhraseSpan(phrase, raw, new Array(phrase.length).fill(false));
    return span ? phrase.slice(span[0], span[1]) : raw;
  };
  return <div className="dc-review">
    <div className="vrows">
      {merged.map((it, k) => {
        const off = removed.has(k);
        const line = off ? undefined : itemDoubtLine(it);
        const doubt = !!line && !accepted.has(k);
        const ready = drugAcceptReady(it);
        const dictWeight = workingWeight(c);
        const ml = off || dictWeight === null ? null : dictDrugVolume(it, dictWeight, catalog);
        return <div key={k} className={`vrow ${doubt ? 'doubt' : ''} ${off ? 'off' : ''}`} ref={el => bindDoubt?.(el, doubt)}>
          <div className="vh">
            <b>{it.kind === 'drug' ? dictDrugTitle(it, ml) : itemTitle(it)}</b>
            {!off && it.kind === 'drug' && dictWeight === null && <ChooseWeight caseId={c.id} />}
            {!off && <span className="vsrc">из: «{src(it.raw)}»</span>}
            {!off && !doubt && <button type="button" className="vdrop" onClick={() => onToggle(k)}>Не записывать</button>}
            {off && <button type="button" className="vdrop" onClick={() => onToggle(k)}>Вернуть</button>}
          </div>
          {line && !off && <div className={doubt ? 'vwhy' : 'muted small'}>{doubt ? '⚠ ' : '✓ проверено · '}{line}</div>}
          {!off && allReplaces[k] != null && <div className="muted small">заменит: {allReplaces[k]}</div>}
          {!off && it.kind === 'drug' && doubt && <div className="dc-edit">
            <label className="dc-dose">
              <span>Доза</span>
              <input inputMode="decimal" value={it.doseValue ?? ''} placeholder="мг/кг" aria-label="Доза"
                onChange={e => onPatch(k, { ...(drafts[k] ?? {}), doseValue: e.target.value.replace('.', ','), doseUnit: drafts[k]?.doseUnit ?? it.doseUnit ?? 'mg/kg' })} />
            </label>
            <div className="dc-ml" aria-live="polite"><span>Объём, мл</span><b>{dictWeight === null ? <ChooseWeight caseId={c.id} /> : ml ?? '—'}</b></div>
            <div className="seg dc-unit">{(['mg/kg', 'mcg/kg'] as const).map(u =>
              <button key={u} type="button" className={(it.doseUnit ?? 'mg/kg') === u ? 'on' : ''}
                onClick={() => onPatch(k, { ...(drafts[k] ?? {}), doseUnit: u })}>{u === 'mcg/kg' ? 'мкг/кг' : 'мг/кг'}</button>)}
            </div>
            <div className="seg dc-routes">{ROUTES.map(r =>
              <button key={r} type="button" className={it.route === r ? 'on' : ''}
                onClick={() => onPatch(k, { ...(drafts[k] ?? {}), route: r })}>{r}</button>)}
            </div>
          </div>}
          {!off && doubt && <div className="actions dc-field-actions">
            <button type="button" className="btn sm sec" disabled={!ready} onClick={() => onAccept(k)}>Принять поле</button>
            <button type="button" className="btn sm sec" onClick={() => onToggle(k)}>Не записывать</button>
          </div>}
        </div>;
      })}
      {vitals?.map(v =>
        <div key={v.key} className="vrow">
          <div className="vh">
            <b>{v.label} {v.value}{v.unit ? ` ${v.unit}` : ''}</b>
            {v.source && <span className="vsrc">из: «{src(v.source)}»</span>}
          </div>
        </div>)}
    </div>
    {showPhase && hasDrug && <PhaseBar phase={phase} onPhase={onPhase} />}
  </div>;
}

export function PhaseBar({ phase, onPhase }: { phase: DrugPhase; onPhase: (p: DrugPhase) => void }) {
  return <div className="dc-phase"><span className="muted small">Препараты — этап</span>
    <div className="seg dc-seg">{PHASES.map(p => <button key={p.key} type="button" className={phase === p.key ? 'on' : ''} onClick={() => onPhase(p.key)}>{p.ru}</button>)}</div></div>;
}

export function hasDrugItems(items: readonly DictItem[], removed?: Set<number>): boolean {
  return items.some((i, k) => i.kind === 'drug' && !removed?.has(k));
}
