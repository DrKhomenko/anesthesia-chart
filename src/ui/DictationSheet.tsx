import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, uuid, type CaseRec, type DrugPhase } from '../db/db';
import { parseDictation, type DictItem } from '../core/dictation';
import { defaultPhase } from '../core/dictationApply';
import { parseVoiceInput } from '../core/voiceParse';
import { DEFAULT_ENTRY_KEYS, entryFieldOrder } from '../core/quickEntry';
import { DEFAULT_VENT_MODES } from '../core/ventModes';
import { checkFieldsLabel, confirmFieldsLabel, doubtfulDrugCount, formatClock, itemDoubtLine, phraseMarks } from '../core/voiceReview';
import { DictationReview, PhaseBar, hasDrugItems, mergeDictItem, type DrugDraft, type VitalHit } from './DictationReview';
import { VoicePhrase } from './VoicePhrase';
import { saveDictation } from './dictationSave';
import { clearDraftWriteError, noteDraftWriteError, setDraftUnsaved } from './unsaved';
import { useGasConfirmation } from './GasConflictDialog';
import { gasConflict } from '../core/gas';
import { voiceValuesToTickPatch } from '../core/dictationApply';
import { findTickAtMinute } from '../core/vision';
import { speechAvailable, startSpeech, type SpeechHandle } from './speech';
import { STAGES, type SaveState } from './App';
import { Overlay } from './overlay';
import { userError } from './errorText';

export const DICTATION_HINT = 'Нажмите «🎙 Говорить» или микрофон на клавиатуре и говорите по ходу: «на столе Барсик, семь лет, поступил на удаление новообразования, ввёл цефтриаксон, дал золетил, интубировал трубкой 6.0, пульс 120»';
export const DICTATION_PLACEHOLDER = 'на столе Барсик, 7 лет, ввёл цефтриаксон, интубировал трубкой 6.0';

type Step = 'input' | 'review';

function stageRu(stage: CaseRec['stage']): string {
  return STAGES.find(s => s.key === stage)?.ru ?? (stage === 'closed' ? 'Закрыта' : 'этап');
}

/** Открывается кнопкой «🎙 Надиктовать» в верхней панели на любом этапе. */
export function DictationSheet({ c, onClose, onSaved }: { c: CaseRec; onClose: () => void; onSaved: (s: SaveState) => void }) {
  const loadedFormulary = useLiveQuery(() => db.drugs.filter(d => !d.deletedAt && d.isActive).toArray(), []);
  const formulary = useMemo(() => loadedFormulary ?? [], [loadedFormulary]);
  const [step, setStep] = useState<Step>('input');
  const dictDraftKey = 'anes.dictation.' + c.id;
  const [storedDict] = useState(() => {
    try {
      const d = JSON.parse(localStorage.getItem(dictDraftKey) || 'null') as {
        t: number; text: string; at: string; started: boolean; draftId?: string;
        removed: number[]; accepted: number[]; drafts: Record<number, DrugDraft>;
        phase: DrugPhase; phaseTouched: boolean;
      } | null;
      return d && typeof d.text === 'string' && Date.now() - d.t < 3 * 24 * 3600 * 1000 ? d : null;
    } catch { return null; }
  });
  const [text, setText] = useState(storedDict?.text ?? '');
  const dictSaved = useRef(false);
  const dictDraftId = useRef(storedDict?.draftId || uuid());
  const [interim, setInterim] = useState('');
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState('');
  const canSpeech = useMemo(() => speechAvailable(), []);
  const sp = useRef<SpeechHandle | null>(null);
  const base = useRef('');
  const [parsed, setParsed] = useState<{ items: DictItem[]; values: Record<string, string>; unknown: string[]; mapManual: boolean; phrase: string; rest: string } | null>(null);
  const [removed, setRemoved] = useState<Set<number>>(() => new Set());
  const [accepted, setAccepted] = useState<Set<number>>(() => new Set());
  const [drafts, setDrafts] = useState<Record<number, DrugDraft>>({});
  const [phase, setPhase] = useState<DrugPhase>('maintenance');
  const [phaseTouched, setPhaseTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const gasConfirmation = useGasConfirmation();
  const savingRef = useRef(false);
  const startedAt = useRef<string | null>(null);
  const [at, setAt] = useState(() => storedDict?.started ? storedDict.at : new Date().toISOString());
  const [now, setNow] = useState(() => new Date());
  const labels = useMemo(() => entryFieldOrder({ monitorFieldKeys: null, machineFieldKeys: null, gas: 'both', ventModes: [...DEFAULT_VENT_MODES] }), []);
  const firstDoubt = useRef<HTMLElement | null>(null);
  const stage = stageRu(c.stage);
  const [dictReady, setDictReady] = useState(!storedDict);
  const dictSnapshot = () => ({
    t: Date.now(), draftId: dictDraftId.current, text, at, started: !!startedAt.current,
    removed: [...removed], accepted: [...accepted], drafts, phase, phaseTouched,
  });
  const writeDictDraft = () => {
    if (dictSaved.current) return;
    try {
      if (text.trim()) localStorage.setItem(dictDraftKey, JSON.stringify(dictSnapshot()));
      else localStorage.removeItem(dictDraftKey);
      clearDraftWriteError(dictDraftKey);
    } catch { noteDraftWriteError(dictDraftKey); }
    setDraftUnsaved(dictDraftKey, !!text.trim(), 'Есть несохранённый черновик диктовки.');
  };
  const dictRestored = useRef(false);
  useEffect(() => {
    if (!storedDict || !loadedFormulary || dictRestored.current) return;
    dictRestored.current = true;
    if (storedDict.started) {
      startedAt.current = storedDict.at;
      analyze(storedDict.text);
      setRemoved(new Set(storedDict.removed));
      setAccepted(new Set(storedDict.accepted));
      setDrafts(storedDict.drafts ?? {});
      setPhase(storedDict.phase);
      setPhaseTouched(storedDict.phaseTouched);
    }
    setDictReady(true);
  }, [loadedFormulary]); // разобрать восстановленную диктовку после загрузки справочника препаратов


  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => () => sp.current?.stop(), []);

  const toggleMic = () => {
    if (listening) { sp.current?.stop(); return; }
    setErr('');
    base.current = text.trim() ? text.trim() + ' ' : '';
    sp.current = startSpeech({
      onText: (fin, itm) => { setText((base.current + fin).trimEnd()); setInterim(itm); },
      onEnd: () => { setListening(false); setInterim(''); },
      onError: m => { if (m) setErr(m); setListening(false); },
    });
    setListening(!!sp.current);
  };

  const analyze = (raw?: string) => {
    sp.current?.stop();
    const t = (raw ?? text).trim();
    if (!t) { setParsed(null); return; }
    if (!startedAt.current) { startedAt.current = new Date().toISOString(); setAt(startedAt.current); }
    const d = parseDictation(t, { drugs: formulary.map(f => ({ id: f.id, name: f.name, genericName: f.genericName })) });
    const v = parseVoiceInput(d.rest, { allowedKeys: DEFAULT_ENTRY_KEYS, ventModes: [...DEFAULT_VENT_MODES] });
    setParsed({ items: d.items, values: v.values, unknown: v.unknown, mapManual: v.mapManual, phrase: t, rest: d.rest });
    setRemoved(new Set());
    setAccepted(new Set());
    setDrafts({});
    if (!phaseTouched) setPhase(defaultPhase(c.stage, d.items));
    setErr('');
    setStep('review');
  };

  const merged = parsed ? parsed.items.map((it, k) => mergeDictItem(it, drafts[k])) : [];
  const keep = merged.filter((_, k) => !removed.has(k));
  const vitalKeys = parsed ? Object.keys(parsed.values) : [];
  const vitalHits: VitalHit[] = labels.filter(f => parsed?.values[f.key] != null).map(f => ({
    key: f.key, label: f.label, value: parsed!.values[f.key], unit: f.unit,
    source: (parsed!.rest || valueChunk(parsed!.phrase, parsed!.values[f.key])).trim(),
  }));
  const doubtful = parsed ? doubtfulDrugCount(merged, removed, accepted) : 0;
  const toSave = keep.length + vitalKeys.length;
  const nothing = !parsed || toSave === 0;
  const canConfirm = !saving && doubtful === 0 && toSave > 0;

  const onPatch = (idx: number, patch: DrugDraft) => {
    setDrafts(prev => ({ ...prev, [idx]: patch }));
    setAccepted(prev => { const n = new Set(prev); n.delete(idx); return n; });
  };
  const onToggle = (k: number) => {
    setRemoved(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
    setAccepted(s => { const n = new Set(s); n.delete(k); return n; });
  };

  firstDoubt.current = null;
  const bindDoubt = (el: HTMLDivElement | null, doubt: boolean) => { if (el && doubt && !firstDoubt.current) firstDoubt.current = el; };
  const scrollFirst = () => firstDoubt.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const marks = parsed ? phraseMarks(parsed.phrase, [
    ...merged.map((it, k) => ({ raw: it.raw, bad: !removed.has(k) && !accepted.has(k) && !!itemDoubtLine(it) })),
    ...(parsed.rest.trim() ? [{ raw: parsed.rest, bad: false }] : vitalKeys.map(key => ({ raw: valueChunk(parsed.phrase, parsed.values[key]), bad: false }))),
  ].filter(x => x.raw)) : [];

  useEffect(() => {
    if (dictReady) writeDictDraft();
  }, [text, at, removed, accepted, drafts, phase, phaseTouched, step, dictReady]);

  const save = async () => {
    if (!parsed || !canConfirm || savingRef.current) return;
    savingRef.current = true;
    setSaving(true); setErr('');
    const vitals = vitalKeys.length ? { values: parsed.values, mapManual: parsed.mapManual } : undefined;
    try {
      let gasReplacement: string | undefined;
      try {
        if (vitals) {
          const ticks = await db.vitals.where('caseId').equals(c.id).toArray();
          const conflict = gasConflict(findTickAtMinute(ticks, at), voiceValuesToTickPatch(vitals.values, vitals.mapManual));
          if (conflict) {
            if (!await gasConfirmation.ask(conflict.message)) return;
            gasReplacement = conflict.key;
          }
        }
      } catch (e) {
        setErr(userError(e) + '.');
        return;
      }
      onSaved('saving');
      writeDictDraft();
      try {
        await saveDictation({ c, items: keep, at, phase, vitals, gasReplacement, draftId: dictDraftId.current });
      } catch (e) {
        writeDictDraft();
        onSaved('failed');
        const msg = userError(e); const detail = /[.?!…]$/.test(msg) ? msg : msg + '.';
        setErr('Не сохранено: ' + detail + ' Текст диктовки остался в форме.');
        return;
      }
      onSaved('saved');
      dictSaved.current = true;
      try { localStorage.removeItem(dictDraftKey); } catch { /* ignore */ }
      setDraftUnsaved(dictDraftKey, false);
      clearDraftWriteError(dictDraftKey);
      onClose();
    } finally { savingRef.current = false; setSaving(false); }
  };

  return <Overlay className="ov center qe-ov" onClick={onClose} draft={false}>
    <div className="sheet wide dc-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label={`Надиктовать · ${stage}`}>
      <div className="shtitle"><div className="ttl">Надиктовать · {stage}</div><button type="button" className="link dc-close" onClick={onClose}>Закрыть</button></div>
      {step === 'input' && <>
        <form className="qe-voice" onSubmit={e => { e.preventDefault(); analyze(text); }}>
          {canSpeech && <div className="actions" style={{ margin: '0 0 8px' }}>
            <button type="button" className={`btn sm ${listening ? 'danger' : 'pri'}`} onClick={toggleMic}>{listening ? '■ Остановить' : '🎙 Говорить'}</button>
          </div>}
          {listening && <div className="vlive"><span className="vdot" /> Слушаю…{interim && <span> {interim}</span>}</div>}
          <label className="qe-voice-lab" htmlFor="dc-text">{canSpeech ? 'Распознанный текст (можно поправить)' : 'Голосом'}</label>
          <div className="qe-voice-row">
            <input id="dc-text" type="text" lang="ru" inputMode="text" enterKeyHint="done" autoFocus autoComplete="off" autoCorrect="on"
              autoCapitalize="sentences" spellCheck placeholder={DICTATION_PLACEHOLDER} value={text}
              onChange={e => setText(e.target.value)} aria-label="Голосом" />
            <button type="submit" className="btn sm sec" disabled={!text.trim() || listening}>Разобрать</button>
          </div>
          <div className="muted small qe-voice-hint">{DICTATION_HINT}</div>
          {!canSpeech && <div className="muted small">В этом браузере нет встроенного распознавания. Нажмите микрофон на клавиатуре iPad (нужна включённая «Диктовка») или введите текст.</div>}
          {err && <div className="err">{err}</div>}
        </form>
      </>}
      {step === 'review' && parsed && <>
        <div className="vinfo">В карту ничего не записано, пока не нажмёте „Подтвердить“.</div>
        {err && <div role="alert" className="vinfo">{err}</div>}
        <VoicePhrase phrase={parsed.phrase} marks={marks} />
        <div className="vstage">
          <div className="muted small vwhen">Запись пойдёт в этап {stage}, сейчас {formatClock(now)}</div>
          {hasDrugItems(merged, removed) && <PhaseBar phase={phase} onPhase={p => { setPhase(p); setPhaseTouched(true); }} />}
        </div>
        <div className="sheet-body dc-body">
          {!nothing && <DictationReview c={c} items={parsed.items} removed={removed} phase={phase} at={at}
            catalog={formulary.map(f => ({ id: f.id, name: f.name, defaultConcentration: f.defaultConcentration, concentrationUnit: f.concentrationUnit }))}
            drafts={drafts} onPatch={onPatch} accepted={accepted} onAccept={k => setAccepted(s => new Set(s).add(k))}
            onPhase={p => { setPhase(p); setPhaseTouched(true); }}
            onToggle={onToggle} bindDoubt={bindDoubt} vitals={vitalHits} phrase={parsed.phrase} showPhase={false} />}
          {parsed.unknown.length > 0 && <div className="qe-voice-unk">не понял: {parsed.unknown.join('; ')}</div>}
          {nothing && parsed.unknown.length === 0 && <div className="muted small">Ничего не распознано.</div>}
        </div>
        <div className="sheet-actions dc-actions">
          <button type="button" className="btn pri" disabled={!canConfirm} onClick={() => void save()}>{confirmFieldsLabel(toSave)}</button>
          {doubtful > 0 && <button type="button" className="vcheck" onClick={scrollFirst}>{checkFieldsLabel(doubtful)}</button>}
          <button type="button" className="btn sec" onClick={() => setStep('input')}>Назад к тексту</button>
        </div>
        {gasConfirmation.dialog}
      </>}
    </div>
  </Overlay>;
}

function valueChunk(phrase: string, value: string): string {
  const v = value.trim();
  if (!v) return '';
  const low = phrase.toLowerCase();
  const i = low.indexOf(v.toLowerCase());
  if (i >= 0) return phrase.slice(Math.max(0, i - 12), i + v.length);
  return v;
}
