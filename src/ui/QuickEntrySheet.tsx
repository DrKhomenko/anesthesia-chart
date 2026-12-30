import { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogConc } from '../core/drugVolume';
import { db, uuid, type CaseRec, type DrugPhase, type VitalFields } from '../db/db';
import { findTickAtMinute } from '../core/vision';
import { useGasConfirmation } from './GasConflictDialog';
import {
  applyKeypad, copyAllPrevious, emptyDraft, entryDraftToPatch, effectiveFieldValue,
  formatPrevious, isEntryOutOfRange, syncDraftMap, withGasField,
  type EntryField, type FieldTouch,
} from '../core/quickEntry';
import { calcMap, fmt } from '../core/logic';
import type { GasChoice, GasId } from '../core/gas';
import { FIELD_TO_GAS, GAS_FIELD, GAS_RU, gasConflict } from '../core/gas';
import { DEFAULT_VENT_MODES, modesForPicker } from '../core/ventModes';
import { TimePicker } from './pickers';
import { parseVoiceInput, VOICE_HINT, VOICE_PLACEHOLDER } from '../core/voiceParse';
import { parseDictation, type DictDrugRef, type DictItem } from '../core/dictation';
import { defaultPhase } from '../core/dictationApply';
import { DictationReview, mergeDictItem, type DrugDraft } from './DictationReview';
import { checkFieldsLabel, confirmFieldsLabel, doubtfulDrugCount } from '../core/voiceReview';
import { Overlay } from './overlay';
import { DraftBar } from './draftUi';
import { draftScope } from './domDraft';
import { clearQeDraft, isQeDraftEmpty, readQeDraft, writeQeDraft, type QeDraftData } from './qeDraft';
import { userError } from './errorText';
import { setDraftUnsaved } from './unsaved';

export interface QuickEntryState {
  at: string;
  fields: EntryField[];
  previous?: VitalFields | null;
  mergeNote?: string | null;
  /** Выбранный газ минуты. null — сначала спросить, не оба поля. */
  gas?: GasChoice | null;
  startKey?: string;
  initialDraft?: Record<string, string>;
  mapManual?: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', '⌫'] as const;

/** Диктовка событий в той же строке «Голосом»: кличка, препараты, интубация… Показатели по-прежнему уходят в поля минуты. */
export interface QuickDictation {
  c: CaseRec;
  drugs: DictDrugRef[];
  /** Концентрации справочника клиники — для объёма в мл на экране проверки фразы. */
  catalog?: CatalogConc[];
  save: (items: DictItem[], phase: DrugPhase, at: string, draftId?: string) => Promise<void>;
}

export function QuickEntrySheet({ state, caseId, onCancel, onConfirm, onGasChange, dictation, onDraftDropped }: {
  state: QuickEntryState;
  onDraftDropped?: () => void;
  caseId?: string;
  onCancel: () => void;
  onConfirm: (patch: Partial<VitalFields>, at: string, gasReplacement?: string, draftId?: string) => void | Promise<void>;
  onGasChange?: (gas: GasChoice) => void;
  dictation?: QuickDictation;
}) {
  const [gas, setGas] = useState<GasChoice | null>(state.gas ?? null);
  const allFields = useMemo(() => gas ? withGasField(state.fields, gas) : state.fields.filter(f => !FIELD_TO_GAS[f.key]), [state.fields, gas]);
  // Режим выбирается чипами рядом с аппаратом, отдельным шагом клавиатуры не идёт.
  const fields = useMemo(() => allFields.filter(f => f.key !== 'ventMode'), [allFields]);
  const modeField = allFields.find(f => f.key === 'ventMode');
  const [at, setAt] = useState(state.at);
  const startIdx = Math.max(0, fields.findIndex(f => f.key === state.startKey));
  const [idx, setIdx] = useState(startIdx < 0 ? 0 : startIdx);
  const draftKey = `qe|${draftScope()}`;
  const [stored] = useState(() => readQeDraft(draftKey));
  const draftId = useRef(uuid());
  const dictDraftId = useRef(uuid());
  const dictSavingRef = useRef(false);
  const [dictSaveError, setDictSaveError] = useState('');
  const [offer, setOffer] = useState(() => !!stored && !isQeDraftEmpty(stored.data));
  const offerRef = useRef(offer); offerRef.current = offer;
  const [draft, setDraft] = useState(() => ({ ...emptyDraft(entryFieldOrderSafe(state.fields)), ...(state.initialDraft ?? {}) }));
  const [touch, setTouch] = useState<Record<string, FieldTouch>>({});
  const [mapManual, setMapManual] = useState(!!state.mapManual);
  const [voiceText, setVoiceText] = useState('');
  const [voiceFolded, setVoiceFolded] = useState(false);
  const [voiceParsed, setVoiceParsed] = useState<{ values: Record<string, string>; unknown: string[] } | null>(null);
  const [voiceKeys, setVoiceKeys] = useState<Set<string>>(() => new Set());
  const lastParsedVoice = useRef('');
  const [dictItems, setDictItems] = useState<DictItem[]>([]);
  const [dictRemoved, setDictRemoved] = useState<Set<number>>(() => new Set());
  const [dictPhase, setDictPhase] = useState<DrugPhase>('maintenance');
  const [dictPhaseTouched, setDictPhaseTouched] = useState(false);
  const [dictAt, setDictAt] = useState(() => new Date().toISOString());
  const [dictRest, setDictRest] = useState('');
  const [dictSaving, setDictSaving] = useState(false);
  const [dictDrafts, setDictDrafts] = useState<Record<number, DrugDraft>>({});
  const [dictAccepted, setDictAccepted] = useState<Set<number>>(() => new Set());
  const dictStarted = useRef<string | null>(null);
  const voiceRef = useRef<HTMLTextAreaElement | null>(null);
  const needGas = !gas;
  const [initialGas] = useState(() => state.gas ?? null);
  const [gasChanged, setGasChanged] = useState(false);
  const [gasMissing, setGasMissing] = useState(false);
  const field = needGas ? null : (fields[idx] ?? fields[0]);
  const raw = field ? (draft[field.key] ?? '') : '';
  const prevText = field ? formatPrevious(state.previous, field.key) : '';
  const fieldTouch = field ? (touch[field.key] ?? 'untouched') : 'untouched';
  const effective = field ? effectiveFieldValue(draft, field.key, state.previous, fieldTouch) : '';
  const hasPrev = !!state.previous && allFields.some(f => formatPrevious(state.previous, f.key) !== '');
  const oor = field ? isEntryOutOfRange(field, effective) : false;
  const last = !needGas && idx >= fields.length - 1;
  const filled = useMemo(
    () => allFields.filter(f => effectiveFieldValue(draft, f.key, state.previous, touch[f.key]).trim() !== '').length,
    [draft, allFields, touch, state.previous],
  );
  const effSys = effectiveFieldValue(draft, 'nibpSys', state.previous, touch.nibpSys);
  const effDia = effectiveFieldValue(draft, 'nibpDia', state.previous, touch.nibpDia);
  const autoMap = field?.key === 'nibpMap' && !mapManual && fieldTouch !== 'edited' && calcMap(effSys, effDia) != null;

  const setRaw = (v: string, how?: FieldTouch) => {
    if (!field) return;
    const t: FieldTouch = how ?? (v.trim() === '' ? 'cleared' : 'edited');
    setTouch(s => ({ ...s, [field.key]: t }));
    if (field) unmark(field.key);
    if (field.key === 'nibpMap') setMapManual(t === 'edited' && v.trim() !== '');
    setDraft(s => {
      const next = { ...s, [field.key]: t === 'cleared' ? '' : v };
      if (field.key === 'nibpSys' || field.key === 'nibpDia') return syncDraftMap(next, mapManual);
      return next;
    });
  };
  const skip = () => setIdx(i => Math.min(fields.length - 1, i + 1));
  const gasConfirmation = useGasConfirmation();
  const checkingGas = useRef(false);
  const [gasSaveError, setGasSaveError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const commitWith = (d: Record<string, string>, t: Record<string, FieldTouch>, man: boolean) => {
    if (!gas) { setGasMissing(true); return; }
    if (checkingGas.current) return;
    if (offerRef.current) {
      setGasSaveError('Не сохранено: сначала продолжите или удалите предложенный черновик. Старый черновик не удалён.');
      setDraftUnsaved('qe-block:' + draftKey, true, 'Черновик «+ Запись» ждёт решения: продолжить или удалить.');
      return;
    }
    const pendingText = voiceText.trim();
    const voiceNotParsed = !!pendingText && pendingText !== lastParsedVoice.current;
    let pendingKeep = dictKeep;
    let pendingItems = dictItems;
    if (pendingText && pendingText !== lastParsedVoice.current) {
      const parsedNow = parseDictation(pendingText, { drugs: dictation?.drugs ?? [] });
      pendingItems = parsedNow.items;
      pendingKeep = parsedNow.items.filter((_, k) => !dictRemoved.has(k));
      applyVoice(voiceText, true);
    }
    if (!dictation && pendingItems.some(it => it.kind !== 'patient')) {
      writeQeDraft(draftKey, snap());
      setGasSaveError('Не сохранено: в поле «Голосом» есть препараты или события, а на этом экране они не записываются. Уберите их из фразы или сохраните диктовку на «Поддержании».');
      setDraftUnsaved('qe-block:' + draftKey, true, 'В «+ Запись» есть несохранённые препараты или события из диктовки.');
      return;
    }
    if (dictation && pendingKeep.length > 0) {
      writeQeDraft(draftKey, snap());
      setGasSaveError('Не сохранено: сначала сохраните надиктованные препараты и события. Диктовка осталась в форме.');
      setDraftUnsaved('qe-block:' + draftKey, true, 'В «+ Запись» есть несохранённые надиктованные препараты и события.');
      return;
    }
    let dNow = d;
    let tNow = t;
    let manNow = man;
    if (voiceNotParsed) {
      const dict = dictation ? parseDictation(pendingText, { drugs: dictation.drugs }) : null;
      const result = parseVoiceInput(dict ? dict.rest : pendingText, { allowedKeys: allowedVoiceKeys, ventModes: modeOptions });
      dNow = { ...d, ...result.values };
      tNow = { ...t };
      for (const k of Object.keys(result.values)) tNow[k] = 'edited';
      if (result.mapManual) manNow = true;
      else if ('nibpSys' in result.values || 'nibpDia' in result.values) manNow = false;
      if ('nibpSys' in result.values || 'nibpDia' in result.values || result.mapManual) dNow = syncDraftMap(dNow, manNow);
    }
    const dictForUnknown = dictation && pendingText ? parseDictation(pendingText, { drugs: dictation.drugs }) : null;
    const unknownNow = pendingText ? parseVoiceInput(dictForUnknown ? dictForUnknown.rest : pendingText, { allowedKeys: allowedVoiceKeys, ventModes: modeOptions }).unknown : (voiceParsed?.unknown ?? []);
    if (unknownNow.length) {
      if (!offerRef.current) writeQeDraft(draftKey, snap());
      setGasSaveError('Не сохранено: не разобрано: ' + unknownNow.join(', ') + '. Исправьте текст или уберите непонятные слова.');
      return;
    }
    const patch = entryDraftToPatch(dNow, allFields, { mapManual: manNow, previous: state.previous, touch: tNow });
    if (gas === 'none') { delete patch.sevoPct; delete patch.isoPct; }
    const entry = { ...patch, gas };
    checkingGas.current = true;
    setGasSaveError('');
    void (async () => {
      try {
        let confirmed: string | undefined;
        if (caseId) {
          // Проверяем время, выбранное врачом в форме, непосредственно перед сохранением.
          const existing = findTickAtMinute(await db.vitals.where('caseId').equals(caseId).toArray(), at);
          if (!mounted.current) return;
          const conflict = gasConflict(existing, entry);
          if (conflict && !await gasConfirmation.ask(conflict.message)) return;
          if (!mounted.current) return;
          confirmed = conflict?.key;
        }
        if (!offerRef.current) writeQeDraft(draftKey, { ...snap(), draft: dNow, touch: tNow, mapManual: manNow });
        if (confirmed !== undefined) await onConfirm(entry, at, confirmed, draftId.current);
        else await onConfirm(entry, at, undefined, draftId.current);
        savedRef.current = true; clearQeDraft(draftKey); setDraftUnsaved('qe-block:' + draftKey, false);
      } catch (e) {
        savedRef.current = false;
        if (!offerRef.current) writeQeDraft(draftKey, { ...snap(), draft: dNow, touch: tNow, mapManual: manNow });
        const msg = userError(e); const detail = /[.?!…]$/.test(msg) ? msg : msg + '.';
        if (mounted.current) setGasSaveError('Не сохранено: ' + detail + ' Введённые данные остались в форме. Нажмите «Сохранить», чтобы повторить.');
      } finally {
        checkingGas.current = false;
      }
    })();
  };
  const commit = () => commitWith(draft, touch, mapManual);
  const next = () => { if (last) commit(); else skip(); };
  const clearAndNext = () => {
    if (!field) return;
    const t = { ...touch, [field.key]: 'cleared' as const };
    const d = { ...draft, [field.key]: '' };
    let man = mapManual;
    if (field.key === 'nibpMap') man = false;
    setTouch(t); setDraft(d); if (field.key === 'nibpMap') setMapManual(false);
    unmark(field.key);
    if (last) commitWith(d, t, man); else skip();
  };
  const copyAll = () => setDraft(s => {
    const n = copyAllPrevious(s, allFields.map(f => f.key), state.previous);
    const t: Record<string, FieldTouch> = { ...touch };
    for (const f of allFields) if ((n[f.key] ?? '').trim() !== '') { t[f.key] = 'edited'; unmark(f.key); }
    setTouch(t);
    const m = calcMap(n.nibpSys, n.nibpDia);
    const typed = (n.nibpMap ?? '').trim();
    const man = typed !== '' && (m == null || typed !== fmt(m, 0));
    setMapManual(man);
    return syncDraftMap(n, man);
  });
  const press = (k: string) => {
    if (!field) return;
    if (k === ',' && !field.allowDecimal) return;
    setRaw(applyKeypad(raw, k, field.allowDecimal), 'edited');
  };
  const switchGas = (g: GasChoice) => {
    setGas(g);
    setGasChanged(true);
    setGasMissing(false);
    onGasChange?.(g);
    if (g === 'none') {
      setDraft(withoutGas);
      setTouch(withoutGas);
      setVoiceParsed(v => v ? { ...v, values: withoutGas(v.values) } : v);
      setVoiceKeys(s => new Set([...s].filter(k => !FIELD_TO_GAS[k])));
      setFromDraft(s => new Set([...s].filter(k => !FIELD_TO_GAS[k])));
    }
    setIdx(i => {
      const cur = fields[i];
      if (g === 'none' || gas === 'none') {
        const nextFields = withGasField(state.fields, g).filter(f => f.key !== 'ventMode');
        const key = cur && FIELD_TO_GAS[cur.key] ? (g === 'none' ? null : GAS_FIELD[g]) : cur?.key;
        const j = key ? nextFields.findIndex(f => f.key === key) : -1;
        return j >= 0 ? j : Math.max(0, Math.min(i, nextFields.length - 1));
      }
      if (cur && FIELD_TO_GAS[cur.key]) {
        const nextFields = withGasField(state.fields, g);
        const j = nextFields.findIndex(f => f.key === GAS_FIELD[g]);
        return j >= 0 ? j : i;
      }
      return i;
    });
  };

  const modeVal = modeField ? effectiveFieldValue(draft, 'ventMode', state.previous, touch.ventMode) : '';
  const modeTouch = touch.ventMode ?? 'untouched';
  const modeOptions = modesForPicker(modeField?.enumValues ?? [...DEFAULT_VENT_MODES], modeVal || formatPrevious(state.previous, 'ventMode'));
  const setMode = (v: string, how: FieldTouch) => {
    setTouch(s => ({ ...s, ventMode: how }));
    unmark('ventMode');
    setDraft(s => ({ ...s, ventMode: v }));
  };

  const allowedVoiceKeys = useMemo(() => allFields.map(f => f.key), [allFields]);
  const applyVoice = (text: string, force = false) => {
    const t = text.trim();
    if (!force && t === lastParsedVoice.current) return;
    lastParsedVoice.current = t;
    if (t === '') { setVoiceParsed(null); setDictItems([]); setDictRest(''); setDictDrafts({}); setDictAccepted(new Set()); return; }
    const dict = dictation ? parseDictation(t, { drugs: dictation.drugs }) : null;
    if (dict) {
      setDictItems(dict.items); setDictRemoved(new Set()); setDictDrafts({}); setDictAccepted(new Set()); setDictRest(dict.rest);
      if (!dictPhaseTouched) setDictPhase(defaultPhase(dictation!.c.stage, dict.items));
    }
    const result = parseVoiceInput(dict ? dict.rest : t, { allowedKeys: allowedVoiceKeys, ventModes: modeOptions });
    setVoiceParsed({ values: result.values, unknown: result.unknown });
    const gasHit: GasId | null = result.values.sevoPct != null ? 'sevo' : result.values.isoPct != null ? 'iso' : null;
    if (gasHit && gas !== gasHit) switchGas(gasHit);
    const keys = Object.keys(result.values);
    if (!keys.length) return;
    setDraft(s => {
      let next = { ...s, ...result.values };
      if ('nibpSys' in result.values || 'nibpDia' in result.values || result.mapManual) {
        next = syncDraftMap(next, result.mapManual);
      }
      return next;
    });
    setTouch(s => {
      const next = { ...s };
      for (const k of keys) { next[k] = 'edited'; unmark(k); }
      return next;
    });
    if (result.mapManual) setMapManual(true);
    else if ('nibpSys' in result.values || 'nibpDia' in result.values) setMapManual(false);
    const highlight = new Set(keys);
    if (('nibpSys' in result.values || 'nibpDia' in result.values) && !result.mapManual) highlight.add('nibpMap');
    setVoiceKeys(highlight);
    const jump = fields.findIndex(f => highlight.has(f.key));
    if (jump >= 0) setIdx(jump);
  };

  const applyVoiceRef = useRef(applyVoice); applyVoiceRef.current = applyVoice;
  useEffect(() => {
    if (voiceText.trim() && !dictStarted.current) { dictStarted.current = new Date().toISOString(); setDictAt(dictStarted.current); }
    const id = window.setTimeout(() => applyVoiceRef.current(voiceText), 700);
    return () => window.clearTimeout(id);
  }, [voiceText]); // пауза после ввода; ключи и режимы берутся из текущего замыкания

  // Поле «Голосом» — многострочное: фраза переносится целиком и не обрезается по краю.
  useEffect(() => {
    const el = voiceRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = (el.scrollHeight + (el.offsetHeight - el.clientHeight)) + 'px';
  }, [voiceText]);

  const dictMerged = dictItems.map((it, k) => mergeDictItem(it, dictDrafts[k]));
  const dictKeep = dictMerged.filter((_, k) => !dictRemoved.has(k));
  const dictDoubt = doubtfulDrugCount(dictMerged, dictRemoved, dictAccepted);
  const saveDict = async () => {
    if (!dictation || dictSaving || dictSavingRef.current || dictKeep.length === 0 || dictDoubt > 0) return;
    dictSavingRef.current = true;
    setDictSaving(true); setDictSaveError('');
    try {
      if (!offerRef.current) writeQeDraft(draftKey, snap());
      await dictation.save(dictKeep, dictPhase, dictAt, dictDraftId.current);
    } catch (e) {
      setDictSaveError('Не сохранено: ' + userError(e).replace(/\.?$/, '.') + ' Диктовка осталась в форме. Попробуйте ещё раз.');
      return;
    } finally { dictSavingRef.current = false; setDictSaving(false); }
    dictDraftId.current = uuid();
    setGasSaveError('');
    setDraftUnsaved('qe-block:' + draftKey, false);
    // события записаны; в строке остаётся только то, что относится к показателям
    setDictItems([]); setDictRemoved(new Set()); setDictDrafts({}); setDictAccepted(new Set()); dictStarted.current = null; setDictPhaseTouched(false);
    lastParsedVoice.current = dictRest.trim();
    setVoiceText(dictRest);
  };

  const snap = (): QeDraftData => ({
    draftId: draftId.current, dictDraftId: dictDraftId.current,
    gas, at, idx, draft, touch, mapManual, voiceText, dictPhase, dictPhaseTouched, dictRemoved: [...dictRemoved], dictDrafts, dictAccepted: [...dictAccepted],
  });
  const snapRef = useRef(snap); snapRef.current = snap;
  const savedRef = useRef(false);
  const dirty = () => {
    const touched = Object.values(touch).some(t => t === 'edited' || t === 'cleared');
    return touched || voiceText.trim() !== '' || Object.values(draft).some(v => (v ?? '').trim() !== '') || (!!gas && gas !== (state.gas ?? null));
  };
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  useEffect(() => {
    if (savedRef.current || offerRef.current) return;
    if (dirty()) writeQeDraft(draftKey, snap());
    else clearQeDraft(draftKey);
  }, [gas, at, idx, draft, touch, mapManual, voiceText, dictPhase, dictPhaseTouched, dictRemoved, dictDrafts, dictAccepted, offer]); // черновик на каждое изменение
  useEffect(() => {
    const onHide = () => { if (!savedRef.current && !offerRef.current && dirtyRef.current()) writeQeDraft(draftKey, snapRef.current()); };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);
  const applyStored = (d: QeDraftData) => {
    if (d.draftId) draftId.current = d.draftId;
    if (d.dictDraftId) dictDraftId.current = d.dictDraftId;
    if (d.gas !== undefined) { setGas(d.gas); setGasChanged(true); if (d.gas) onGasChange?.(d.gas); }
    if (d.at) setAt(d.at);
    setIdx(d.idx ?? 0);
    if (d.gas === 'none') {
      setDraft(s => withoutGas({ ...s, ...d.draft }));
      setTouch(withoutGas(d.touch ?? {}));
    } else {
      setDraft(s => ({ ...s, ...d.draft }));
      setTouch(d.touch ?? {});
    }
    setMapManual(!!d.mapManual);
    setDictPhase(d.dictPhase ?? 'maintenance'); setDictPhaseTouched(!!d.dictPhaseTouched);
    setDictRemoved(new Set(d.dictRemoved ?? [])); setDictDrafts(d.dictDrafts ?? {}); setDictAccepted(new Set(d.dictAccepted ?? []));
    lastParsedVoice.current = '';
    setVoiceText(d.voiceText ?? '');
    if (d.voiceText?.trim()) window.setTimeout(() => {
      setDictRemoved(new Set(d.dictRemoved ?? [])); setDictDrafts(d.dictDrafts ?? {}); setDictAccepted(new Set(d.dictAccepted ?? []));
      if (d.dictPhaseTouched) { setDictPhase(d.dictPhase ?? 'maintenance'); setDictPhaseTouched(true); }
    }, 800);
  };
  const [fromDraft, setFromDraft] = useState<Set<string>>(new Set());
  const unmark = (k: string) => setFromDraft(s => { if (!s.has(k)) return s; const n = new Set(s); n.delete(k); if (k === 'nibpSys' || k === 'nibpDia') n.delete('nibpMap'); return n; });
  const continueDraft = () => {
    if (stored) {
      applyStored(stored.data);
      const keys = new Set<string>();
      for (const [k, t] of Object.entries(stored.data.touch ?? {})) if (t && t !== 'untouched') keys.add(k);
      setFromDraft(keys);
    }
    setOffer(false);
  };
  const deleteDraft = () => { clearQeDraft(draftKey); setDraftUnsaved('qe-block:' + draftKey, false); setOffer(false); onDraftDropped?.(); };

  const ghost = !!field && fieldTouch === 'untouched' && raw === '' && prevText !== '' && !autoMap;
  const display = field ? (autoMap ? (fmt(calcMap(effSys, effDia) as number, 0) || effective || '—') : (effective || '—')) : '';

  // Фон больше не закрывает лист: раньше касание мимо листа молча отбрасывало введённое.
  // Закрытие — через «Готово» в шапке, оно сохраняет введённое, как прежняя кнопка «Готово» внизу.
  // Пока газ не выбран (настройка клиники «спрашивать»), сохранять нечего — «Готово» просто закрывает лист.
  return <Overlay className="ov center qe-ov" onBack={onCancel}>
    <div className="sheet wide qe-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Новая запись">
      <div className="shtitle">
        <div className="qe-head-l">
          <button type="button" className="qe-x" aria-label="Закрыть, черновик сохранится" onClick={onCancel}>✕</button>
          <div className="ttl">Новая запись {field && <span className="qe-step">{idx + 1}&nbsp;из&nbsp;{fields.length}</span>}</div>
        </div>
        <div className="qe-head-r">
          <TimePicker label="Время" value={at} onChange={setAt} />
          <button type="button" className="qe-done" onClick={() => { if (needGas) setGasMissing(true); else commit(); }}>Сохранить</button>
        </div>
      </div>
      {offer && stored && <DraftBar t={stored.t} pending onContinue={continueDraft} onDelete={deleteDraft} />}
      <div className="qe-scroll">
      {state.mergeNote && <div className="note" style={{ marginBottom: 8 }}>{state.mergeNote}</div>}
      <form className={`qe-voice ${(voiceParsed && (Object.keys(voiceParsed.values).length || voiceParsed.unknown.length)) || dictItems.length ? 'has-result' : ''}`} onSubmit={e => { e.preventDefault(); applyVoice(voiceText, true); if (voiceText.trim()) setVoiceFolded(true); }}>
        <label className="qe-voice-lab" htmlFor="qe-voice">Голосом</label>
        {voiceFolded && voiceText.trim() ? <button type="button" className="qe-voice-fold" onClick={() => setVoiceFolded(false)} aria-label="Показать фразу целиком">
          <span className="qe-voice-fold-a" aria-hidden="true">▸</span><span className="qe-voice-fold-t">{voiceText}</span>
        </button> : <div className="qe-voice-row">
          <textarea id="qe-voice" ref={voiceRef} rows={1} lang="ru" inputMode="text" enterKeyHint="done"
            autoFocus autoComplete="off" autoCorrect="on" autoCapitalize="sentences" spellCheck
            placeholder={VOICE_PLACEHOLDER} value={voiceText}
            onChange={e => { setVoiceText(e.target.value.replace(/\s*\n\s*/g, ' ')); setVoiceFolded(false); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyVoice(voiceText, true); if (voiceText.trim()) setVoiceFolded(true); } }}
            aria-label="Голосом" />
          <button type="submit" className="btn sm sec">Разобрать</button>
        </div>}
        <div className="muted small qe-voice-hint">{VOICE_HINT}</div>
        {dictation && dictItems.length > 0 && (
          <div className="qe-voice-review">
            <DictationReview c={dictation.c} items={dictItems} removed={dictRemoved} phase={dictPhase} at={dictAt} catalog={dictation.catalog}
              drafts={dictDrafts} accepted={dictAccepted}
              onPatch={(idx, patch) => { setDictDrafts(prev => ({ ...prev, [idx]: patch })); setDictAccepted(s => { const n = new Set(s); n.delete(idx); return n; }); }}
              onAccept={k => setDictAccepted(s => new Set(s).add(k))}
              onPhase={p => { setDictPhase(p); setDictPhaseTouched(true); }}
              onToggle={k => { setDictRemoved(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; }); setDictAccepted(s => { const n = new Set(s); n.delete(k); return n; }); }} />
            <div className="dc-actions" style={{ marginTop: 8 }}>
              <button type="button" className="btn pri dc-save" disabled={dictSaving || dictKeep.length === 0 || dictDoubt > 0} onClick={() => void saveDict()}>
                {confirmFieldsLabel(dictKeep.length)}</button>
              {dictDoubt > 0 && <span className="vcheck">{checkFieldsLabel(dictDoubt)}</span>}
              {dictSaveError && <span role="alert">{dictSaveError}</span>}
            </div>
          </div>
        )}
        {voiceParsed && (Object.keys(voiceParsed.values).length > 0 || voiceParsed.unknown.length > 0) && (
          <div className="qe-voice-review">
            {Object.keys(voiceParsed.values).length > 0 && (
              <div className="qe-voice-hits">
                {allFields.filter(f => voiceParsed.values[f.key] != null).map(f =>
                  <span key={f.key} className="qe-voice-hit">{f.label} {voiceParsed.values[f.key]}{f.unit ? ` ${f.unit}` : ''}</span>)}
              </div>
            )}
            {voiceParsed.unknown.length > 0 && (
              <div className="qe-voice-unk">не понял: {voiceParsed.unknown.join(' · ')}</div>
            )}
            <div className="muted small">проверьте и нажмите «Далее» — само не сохраняется</div>
          </div>
        )}
      </form>
      <div className="qe-gas">
        <span className="muted small">Газ</span>
        <div className="seg qe-gas-seg">
          <button type="button" aria-pressed={gas === 'sevo'} className={gas === 'sevo' ? 'on' : ''} onClick={() => switchGas('sevo')}>Sevo</button>
          <button type="button" aria-pressed={gas === 'iso'} className={gas === 'iso' ? 'on' : ''} onClick={() => switchGas('iso')}>Iso</button>
          <button type="button" aria-pressed={gas === 'none'} className={gas === 'none' ? 'on' : ''} onClick={() => switchGas('none')}>Без газа</button>
        </div>
        {gas === 'none' && <div role="status" style={{ flex: '1 1 100%', color: 'var(--txt)', fontSize: 16, fontWeight: 600, borderLeft: '3px solid var(--txt)', paddingLeft: 10 }}>
          Выбрано «Без газа»{initialGas === 'none' && !gasChanged ? ' — запомнено с прошлого выбора' : ''}. Если пациент на газе, выберите Sevo или Iso.
        </div>}
        {gasSaveError && <div role="alert" ref={e => { e?.scrollIntoView?.({ block: 'nearest' }); }} style={{ flex: '1 1 100%', color: 'var(--txt)' }}>{gasSaveError}</div>}
        {needGas && gasMissing && <div role="alert" ref={e => { e?.scrollIntoView?.({ block: 'nearest' }); }}
          style={{ flex: '1 1 100%', color: 'var(--txt)', fontWeight: 600, borderLeft: '3px solid var(--txt)', paddingLeft: 10 }}>
          Не сохранено: выберите газ — Sevo, Iso или «Без газа» — и снова нажмите «Сохранить».
        </div>}
      </div>
      {modeField && <div className="qe-mode">
        <span className="muted small">Режим{fromDraft.has('ventMode') && modeTouch !== 'untouched' ? <small className="from-draft mode-from">из черновика</small> : null}</span>
        <div className="chipbar qe-mode-chips">
          <button type="button" className={`chip ${modeTouch === 'cleared' || (modeTouch === 'edited' && modeVal === '') ? 'on' : ''}`}
            onClick={() => setMode('', 'cleared')}>—</button>
          {modeOptions.map(m =>
            <button key={m} type="button" className={`chip ${modeVal === m && modeTouch !== 'cleared' ? 'on' : ''} ${modeTouch === 'untouched' && modeVal === m ? 'ghost' : ''}`}
              onClick={() => setMode(m, 'edited')}>{m}</button>)}
        </div>
      </div>}
      {needGas && <div className="qe-body">
        <div className="qe-fl">Какой газ</div>
        <div className="muted small qe-hint">На индукции газ не выбран. Достаточно указать один — второй каждый раз спрашивать не будем.</div>
        <div className="qe-enums" style={{ marginTop: 12 }}>
          <button type="button" className="qe-enum" onClick={() => switchGas('sevo')}>Sevo</button>
          <button type="button" className="qe-enum" onClick={() => switchGas('iso')}>Iso</button>
          <button type="button" className="qe-enum" onClick={() => switchGas('none')}>Без газа</button>
        </div>
      </div>}
      {!needGas && field && <>
        {hasPrev && <div className="qe-all">
          <button type="button" className="btn sm sec" onClick={copyAll}>Все как прошлый</button>
          <span className="muted small">заполнит пустые поля</span>
        </div>}
        <div className="qe-body">
          <div className="qe-fl">{field.label}{field.unit ? ` · ${field.unit}` : ''}{FIELD_TO_GAS[field.key] ? ` · ${GAS_RU[FIELD_TO_GAS[field.key]]}` : ''}</div>
          <div className={`qe-val ${ghost ? 'ghost' : ''} ${!ghost && voiceKeys.has(field.key) ? 'voice' : ''} ${oor && effective ? 'warn' : ''}`} aria-live="polite">
            {display || '—'}
          </div>
          {fromDraft.has(field.key) && !ghost && effective && <div className="from-draft">из черновика</div>}
          {oor && effective && <div className="lh w qe-hint">вне рамки {field.min ?? '…'}–{field.max ?? '…'}</div>}
          {field.key === 'nibpMap' && autoMap && <div className="muted small qe-hint">считается само из САД и ДАД · можно поправить</div>}
          {field.key === 'nibpMap' && mapManual && <div className="muted small qe-hint">вручную
            {' · '}<button type="button" className="link" onClick={() => { setMapManual(false); setTouch(s => ({ ...s, nibpMap: 'untouched' })); setDraft(s => syncDraftMap({ ...s, nibpMap: '' }, false)); }}>снова автоматически</button>
          </div>}
          {ghost && <div className="muted small qe-hint">прошлое значение · «Далее» сохранит его, «не измерялось» — не переносить</div>}
          {fieldTouch === 'cleared' && <div className="muted small qe-hint">не измерялось · прошлое не переносится</div>}
        </div>
      </>}
      </div>
      {!needGas && field && <div className="qe-pad">
          {field.kind === 'enum' && field.enumValues
          ? <div className="qe-enums">
              <button type="button" className={`qe-enum ${fieldTouch === 'cleared' || (fieldTouch === 'edited' && raw === '') ? 'on' : ''}`} onClick={() => setRaw('', 'cleared')}>—</button>
              {field.enumValues.map(v =>
                <button key={v} type="button" className={`qe-enum ${raw === v && fieldTouch !== 'cleared' ? 'on' : ''}`} onClick={() => setRaw(v, 'edited')}>{v}</button>)}
            </div>
          : <div className="qe-keys">
              {KEYS.map(k => {
                const off = k === ',' && !field.allowDecimal;
                return <button key={k} type="button" className={`qe-key ${k === '⌫' ? 'back' : ''} ${off ? 'off' : ''}`}
                  disabled={off} onClick={() => press(k)}>{k}</button>;
              })}
            </div>}
      </div>}
      {gasConfirmation.dialog}
      {!needGas && field && <div className="qe-nav">
        <button type="button" className="btn sec" onClick={clearAndNext}>не измерялось</button>
        <button type="button" className="btn pri" onClick={next}>Далее →</button>
      </div>}
    </div>
  </Overlay>;
}

function withoutGas<T>(values: Record<string, T>): Record<string, T> {
  const next = { ...values };
  for (const k of Object.keys(FIELD_TO_GAS)) delete next[k];
  return next;
}

function entryFieldOrderSafe(fields: EntryField[]): EntryField[] {
  // черновик должен знать оба газовых ключа, чтобы смена газа не теряла введённое
  const keys = new Set(fields.map(f => f.key));
  const extra: EntryField[] = [];
  for (const g of ['sevo', 'iso'] as GasId[]) {
    const k = GAS_FIELD[g];
    if (!keys.has(k)) {
      const f = fields.find(x => x.key === k);
      if (!f) extra.push({ key: k, label: GAS_RU[g], unit: '%', kind: 'number', allowDecimal: true, source: 'manual' });
    }
  }
  return [...fields, ...extra];
}
