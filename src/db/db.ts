import Dexie, { type Table } from 'dexie';
import { advanceBase, isVolumeConflict, noteOwnVolumeWrite, parseVolumeDraft, rawVolumeDraft, sameBase, baseOf, VolumeConflictError, type VolumeBase } from './volumeBase';
import { failedGroups, holdPendingWrite, noteWriteFailed, noteWriteSaved, onWeightConflictResolved, trackWrite, unsavedMarks } from '../ui/unsaved';
import type { Species, DoseUnit, ConcUnit, VitalParam, ExamLabParam } from '../core/logic';
import { defaultThresholds, EXAM_LAB_PARAMS, canAddCatalogItem, normalizeCatalogName, calcDose, fmt, parseNum, attachMapToPatch, fillMapOnVitals } from '../core/logic';
import type { InfusionSegment } from '../core/infusions';
import { DEFAULT_INFUSION_RATE_UNITS, infusionRateUnitsOf } from '../core/infusions';
import type { DefaultGasSetting, GasChoice } from '../core/gas';
import { gasConflict, normalizeDefaultGas } from '../core/gas';
import { DEFAULT_REMINDER_INTERVAL_MIN, normalizeReminderInterval } from '../core/reminder';
import { DEFAULT_LOCAL_ANESTHETICS, type BlockGuidance, type BlockSide, type LocalAnestheticCat } from '../core/regional';
import { ventModesOf } from '../core/ventModes';
import { cleanInitials } from '../core/drugAdded';
import { blockNamesOf as regionalBlockNamesOf, localAnestheticsOf as regionalLocalAnestheticsOf } from '../core/regional';
import { LEGACY_PRESET_REGIONS, PRESET_DEVICES, PRESET_UMEC12_ID, PRESET_WATO_ID, sameRegions, type DeviceType, type FieldRegion } from '../core/devices';
import { displayDrugName, isOffFormulary } from '../core/formulary';
import { approvedConcentration, resolveConcentration } from '../core/drugVolume';
import { findTickAtMinute, type ParsedValue } from '../core/vision';

export type SyncState = 'savedLocal' | 'pending' | 'synced' | 'conflict';
export interface Syncable { id: string; createdAt: string; updatedAt: string; deletedAt?: string | null; version: number; deviceId: string; syncState: SyncState }

export type Stage = 'header' | 'premed' | 'induction' | 'maintenance' | 'recovery' | 'closed';
export interface PreopLabs {
  hctPct?: string; plateletsE9L?: string; glucoseMmolL?: string; potassiumMmolL?: string;
  totalProteinGl?: string; albuminGl?: string; lactateMmolL?: string; creatinineUmolL?: string;
  ureaMmolL?: string; sodiumMmolL?: string; icaMmolL?: string; wbcE9L?: string; takenAt?: string;
}
export interface BaselineVitals {
  at?: string; tempC?: string; hr?: string; rr?: string; crtSec?: string;
  spo2?: string; sys?: string; dia?: string; map?: string; mapManual?: boolean;
}
export interface PreInductionVitals {
  at?: string; hr?: string; rr?: string; spo2?: string; tempC?: string;
  sys?: string; dia?: string; map?: string; mapManual?: boolean;
}
export interface Med24h { id: string; text: string; at?: string }
export interface CaseRec extends Syncable {
  number: string; date: string;
  patientName: string; species: Species; breed: string; sex: '' | 'female' | 'male' | 'femaleSpayed' | 'maleNeutered';
  ageText: string; weightKg: string; weightConfirmedAt?: string | null; ownerName: string; allergiesNotes: string;
  diagnosis: string; operation: string;
  surgeon: string; assistant: string; anesthesiologist: string; anesthetist: string;
  asaClass: number | null; asaEmergency: boolean;
  meds24h: Med24h[]; meds24hNone: boolean; preopLabs: PreopLabs; baselineVitals: BaselineVitals;
  preInductionVitals?: PreInductionVitals; premedNotes?: string;
  anesthesiaStartAt?: string | null; anesthesiaEndAt?: string | null; stage: Stage; isLocked: boolean;
  surgeryStartAt?: string | null; surgeryEndAt?: string | null;
  induction?: InductionData; recovery?: RecoveryData;
  /** Газ на поддержании, если сменили переключателем. Иначе берётся из индукции / настроек. */
  maintenanceGas?: GasChoice | '' | null;
  /** Уже записанные черновики: повторное сохранение не создаёт дубликатов. */
  savedDraftIds?: string[];
  /** Связь с листом ОРИТ (если карта начата из ОРИТ). Только id и код листа — данных владельца нет. */
  icuLink?: import('../core/icuLink').IcuLink;
  /** Пациент ОРИТ, выбранный в карте через «Из ОРИТ» (если карта не начата по ссылке из ОРИТ). */
  icuPatientId?: string;
  /** Снимок анализов из ОРИТ на момент работы с картой: завершённая карта показывает его. */
  icuLabsSnapshot?: import('../core/icuReader').IcuLabsSnapshot;
  /** Снимок последних физикальных показателей из мониторинга ОРИТ (необязательное поле, без миграции). */
  icuExamSnapshot?: import('../core/icuReader').IcuExamSnapshot;
}
export type YesNo = '' | 'yes' | 'no';
export interface InductionData {
  maskInduction?: YesNo; ettSizeMm?: string; cuff?: YesNo; cuffNote?: string; attempts?: string; intubatedAt?: string;
  intubationComplications?: string; lidocaineSpray?: YesNo; connectedAt?: string;
  ventMode?: string; pinsp?: string; vt?: string; rr?: string; peep?: string;
  gas?: '' | 'sevo' | 'iso'; gasPct?: string; o2Flow?: string; notes?: string;
}
export interface RecoveryData {
  extubatedAt?: string; quality?: number | null; tempAtExtubation?: string;
  complications?: string[]; otherComplication?: string;
  transferTo?: '' | 'ward' | 'icu' | 'home'; transferAt?: string; notes?: string;
  signedBy?: string; signedAt?: string | null;
}
export type RouteRu = 'в/в' | 'в/м' | 'п/к' | 'внутрь' | 'ингаляционно';
export interface Drug extends Syncable {
  name: string; genericName: string; defaultConcentration: number | null; concentrationUnit: ConcUnit;
  doseUnit: DoseUnit; minDose: number | null; maxDose: number | null;
  defaultRoutes: RouteRu[]; isControlled: boolean; isUserAdded: boolean; isActive: boolean;
  /** Интервал повторного введения, мин. Пусто — клиника не задала, ничего не предлагаем. */
  repeatIntervalMin?: number | null;
  /** Кто и когда добавил препарат в справочник вручную (инициалы и ISO-время). Нет у старых записей. Синхронизируется вместе с записью. */
  addedBy?: string;
  addedAt?: string;
}
export interface ThresholdRec extends Syncable { species: Species; parameter: VitalParam; low: number | null; high: number | null; isDefaultFromPaperChart: boolean }
export interface WeightRuleRec extends Syncable { species: Species; minKg: number | null; maxKg: number | null }
export interface Breed extends Syncable { species: Species; name: string; isUserAdded: boolean; isActive: boolean }
export interface ExamLabLimitRec extends Syncable { species: Species; parameter: ExamLabParam; low: number | null; high: number | null }
export const CLINIC_SETTINGS_ID = 'clinic';
export interface ClinicSettings extends Syncable {
  examLabLimitsApprovedBy: string; examLabLimitsApprovedAt: string | null;
  clinicName?: string;
  /** Список осложнений пробуждения — только подписи, редактирует клиника. */
  complicationLabels?: string[];
  /** Подписи шкалы качества пробуждения 1–5; пустая подпись = только цифра. */
  recoveryScaleLabels?: string[];
  /** Газ по умолчанию, если на индукции не выбран: sevo / iso / спросить один раз. */
  defaultGas?: DefaultGasSetting;
  /** Подписи единиц скорости инфузий. Пустой список = стандартный набор единиц, не дозы. */
  infusionRateUnits?: string[];
  /** Названия блокад. Изначально пустой — клиника заполняет сама. */
  blockNames?: string[];
  /** Местные анестетики. Если поле ещё не задавалось, при первом запуске подставляются бупивакаин, лидокаин, ропивакаин без максимумов. */
  localAnesthetics?: LocalAnestheticCat[];
  /** Режимы вентиляции для быстрой записи и индукции. Если не задано — стартовый набор WATO. */
  ventModes?: string[];
  /** Через сколько минут оценивать блок. Пусто — вводится вручную при запуске таймера. */
  blockCheckMin?: number | null;
}
export function clinicBlockNames(s: ClinicSettings | undefined | null): string[] {
  return regionalBlockNamesOf(s?.blockNames);
}
export function clinicLocalAnesthetics(s: ClinicSettings | undefined | null): LocalAnestheticCat[] {
  return regionalLocalAnestheticsOf(s?.localAnesthetics);
}
export function clinicVentModes(s: ClinicSettings | undefined | null): string[] {
  return ventModesOf(s?.ventModes);
}
export function defaultGasOf(s: ClinicSettings | undefined | null): DefaultGasSetting {
  return normalizeDefaultGas(s?.defaultGas);
}
export function clinicInfusionUnits(s: ClinicSettings | undefined | null): string[] {
  return infusionRateUnitsOf(s?.infusionRateUnits);
}
export const DEFAULT_CLINIC_NAME = 'Крымский ветеринарный госпиталь';
export const DEFAULT_COMPLICATION_LABELS = ['рвота', 'апноэ', 'возбуждение', 'гипотермия'];
export function complicationLabelsOf(s: ClinicSettings | undefined | null): string[] {
  return Array.isArray(s?.complicationLabels) ? s!.complicationLabels!.filter(x => typeof x === 'string' && x.trim()) : [...DEFAULT_COMPLICATION_LABELS];
}
export function recoveryScaleOf(s: ClinicSettings | undefined | null): string[] {
  const src = Array.isArray(s?.recoveryScaleLabels) ? s!.recoveryScaleLabels! : [];
  return [0, 1, 2, 3, 4].map(i => (src[i] ?? '').trim());
}
export interface DeviceRec extends Syncable {
  type: DeviceType; name: string; fieldKeys: string[];
  regions: Record<string, FieldRegion>;
  isPreset: boolean; isUserAdded: boolean; isActive: boolean;
}
export const LOCAL_SETTINGS_ID = 'local';
export type RecognitionProvider = 'on-device' | 'cloud';
export interface LocalSettings {
  id: string;
  recognitionProvider: RecognitionProvider;
  recognitionBaseUrl: string;
  recognitionModel: string;
  recognitionApiKey: string;
  recognitionFallbackModels: string[];
  storePhotoThumbnail: boolean;
  activeMonitorId: string | null;
  activeMachineId: string | null;
  /** Синхронизация (по умолчанию выключена). Всё хранится только на этом устройстве. */
  syncEnabled?: boolean; syncUrl?: string; syncAnonKey?: string; syncEmail?: string;
  syncRefreshToken?: string; syncLastPulledAt?: string | null; syncLastOkAt?: string | null; syncLastError?: string | null;
  /** Куда синхронизируемся. 'supabase' может остаться в старых данных до переезда на сервер клиники. */
  syncProvider?: 'icu' | 'supabase';
  /** provider|адрес сервера, с которым уже работали: при смене курсор сбрасывается, все записи встают в очередь заново. */
  syncServerKey?: string;
  /** Устройство было подключено к Supabase — показать «Войдите на новый сервер клиники». */
  syncMigratedFrom?: 'supabase' | null;
  syncNeedsLogin?: boolean; syncLastErrorTech?: string | null; syncLastAttemptAt?: string | null;
  syncLastPushed?: number; syncLastReceived?: number; syncLastPulled?: number; syncLastConflicts?: number; syncLastFailedCount?: number; syncLastFailedDetail?: string | null;
  /** Напоминание внести показатели: интервал в минутах и выключатель (дублируется переключателем на экране анестезии). */
  reminderIntervalMin?: number; reminderEnabled?: boolean;
}
export function defaultLocalSettings(): LocalSettings {
  return {
    id: LOCAL_SETTINGS_ID, recognitionProvider: 'on-device',
    recognitionBaseUrl: '', recognitionModel: '', recognitionApiKey: '',
    recognitionFallbackModels: [],
    storePhotoThumbnail: false, activeMonitorId: PRESET_UMEC12_ID, activeMachineId: PRESET_WATO_ID,
    reminderIntervalMin: DEFAULT_REMINDER_INTERVAL_MIN, reminderEnabled: true,
  };
}
export interface AuditEntry { id: string; caseId: string | null; entityType: string; entityId: string; field: string; oldValue: string | null; newValue: string | null; changedBy: string; changedAt: string; deviceId: string; reason?: string | null }
export type DrugPhase = 'premed' | 'induction' | 'maintenance' | 'recovery' | 'cpr';
export interface DrugAdmin extends Syncable {
  caseId: string; drugId: string; drugNameSnapshot: string; genericNameSnapshot: string;
  phase: DrugPhase; doseValue: string; doseUnit: DoseUnit; weightKgUsed: string;
  concentration: number | null; concentrationUnit: ConcUnit;
  totalMg: number | null; volumeMl: number | null;
  manualOverride: boolean; overrideReason: string | null;
  route: RouteRu; givenAt: string; givenBy: string; note: string;
  repeatOfId: string | null; nextDueAt: string | null;
  /** Доза сохранена при конфликте веса без расчёта мг и мл. */
  pendingWeight?: boolean;
  /** unconfirmed — после выбора веса ждём подтверждения объёма; actual — мг считаются по введённому объёму. */
  volumeBasis?: 'unconfirmed' | 'actual';
  /** Повтор неподтверждённой дозы с новым расчётом от выбранного веса. */
  repeatCalculated?: boolean;
  doseDeviationConfirmation?: {
    by: string; at: string; reason: string;
    doseValue: string; doseUnit: DoseUnit; actual: number;
    volumeMl: number | null; concentration: number | null; concentrationUnit: ConcUnit; weightKgUsed: string;
  };
  /** Препарат не из утверждённого справочника. Старые записи без поля открываются как обычно. */
  offFormulary?: boolean;
  draftId?: string;
}
export interface VitalFields {
  hr?: number | null; pr?: number | null; spo2?: number | null; etco2?: number | null; fico2?: number | null;
  rr?: number | null; t1?: number | null; t2?: number | null; tempC?: number | null;
  sys?: number | null; dia?: number | null; map?: number | null; mapManual?: boolean | null;
  ventMode?: string | null; setPinsp?: number | null; setRr?: number | null; setIE?: string | null;
  setTslope?: number | null; setPeep?: number | null; pPeak?: number | null; pPlat?: number | null;
  peep?: number | null; vtInsp?: number | null; vtExp?: number | null; tidalVolume?: number | null;
  mv?: number | null; rrMeas?: number | null; fio2?: number | null; raw?: number | null; compliance?: number | null;
  sevoPct?: number | null; isoPct?: number | null; o2Flow?: number | null;
  /** У старых записей отсутствует: газ определяется по sevoPct / isoPct. */
  gas?: GasChoice;
  sourceMonitorId?: string | null; sourceMachineId?: string | null;
  thumbnailMonitor?: string | null; thumbnailMachine?: string | null;
}
export interface VitalTick extends Syncable, VitalFields { caseId: string; at: string; draftId?: string;
  /** Запись сохранена больше чем через 1 ч после времени измерения: время сохранения и инициалы. */
  lateEntry?: { savedAt: string; by: string } | null }
export interface Infusion extends Syncable {
  caseId: string; line: number;
  drugId?: string | null;
  solutionName: string;
  segments: InfusionSegment[];
  endedAt?: string | null;
  note?: string;
  /** Болюс: длительность, кто, прерывание. Сегмент при этом isBolus с объёмом. */
  bolus?: import('../core/fluids').BolusInfo | null;
}
export interface RegionalAnestheticLine {
  name: string;
  drugId?: string | null;
  concentrationPct: string;
  volumeMl: string;
}
export interface RegionalBlock extends Syncable {
  caseId: string;
  at: string;
  phase?: DrugPhase | '';
  blockName: string;
  side: BlockSide;
  anesthetics: RegionalAnestheticLine[];
  adjuvant?: string;
  guidance: BlockGuidance;
  note?: string;
  zeroConfirmation?: { by: string; at: string; reason: string; values: string };
}
export type CaseTimerKind = 'repeat' | 'once';
export type CaseTimerStatus = 'running' | 'due' | 'stopped';
export interface CaseTimer extends Syncable {
  caseId: string;
  kind: CaseTimerKind;
  title: string;
  drugId?: string | null;
  drugAdminId?: string | null;
  regionalBlockId?: string | null;
  intervalMin?: number | null;
  dueAt: string;
  startedAt: string;
  lastFiredAt?: string | null;
  status: CaseTimerStatus;
  stoppedAt?: string | null;
}
export interface EventRec extends Syncable { caseId: string; number: number; at: string; text: string }
export interface AlarmRec extends Syncable { caseId: string; at: string; parameter: VitalParam; value: number; message: string; acknowledgedAt?: string | null }

export class ChartDB extends Dexie {
  cases!: Table<CaseRec, string>; drugs!: Table<Drug, string>; thresholds!: Table<ThresholdRec, string>;
  weightRules!: Table<WeightRuleRec, string>; audit!: Table<AuditEntry, string>;
  drugAdmins!: Table<DrugAdmin, string>; vitals!: Table<VitalTick, string>; infusions!: Table<Infusion, string>;
  events!: Table<EventRec, string>; alarms!: Table<AlarmRec, string>;
  breeds!: Table<Breed, string>; examLabLimits!: Table<ExamLabLimitRec, string>; clinicSettings!: Table<ClinicSettings, string>;
  devices!: Table<DeviceRec, string>; localSettings!: Table<LocalSettings, string>;
  regionalBlocks!: Table<RegionalBlock, string>;
  caseTimers!: Table<CaseTimer, string>;
  constructor(name = 'anesthesia-chart') {
    super(name);
    this.version(1).stores({
      cases: 'id, updatedAt, date, syncState, deletedAt',
      drugs: 'id, name, syncState, deletedAt',
      thresholds: 'id, [species+parameter], syncState',
      weightRules: 'id, &species, syncState',
      audit: 'id, caseId, entityId, changedAt',
      drugAdmins: 'id, caseId, phase, syncState', vitals: 'id, caseId, at, syncState',
      infusions: 'id, caseId, syncState', events: 'id, caseId, at, syncState', alarms: 'id, caseId, at, syncState',
    });
    this.version(2).stores({
      cases: 'id, updatedAt, date, syncState, deletedAt',
      drugs: 'id, name, syncState, deletedAt',
      thresholds: 'id, [species+parameter], syncState',
      weightRules: 'id, &species, syncState',
      audit: 'id, caseId, entityId, changedAt',
      drugAdmins: 'id, caseId, phase, syncState', vitals: 'id, caseId, at, syncState',
      infusions: 'id, caseId, syncState', events: 'id, caseId, at, syncState', alarms: 'id, caseId, at, syncState',
      breeds: 'id, species, name, syncState, deletedAt',
      examLabLimits: 'id, [species+parameter], syncState',
      clinicSettings: 'id',
    });
    this.version(3).stores({
      cases: 'id, updatedAt, date, syncState, deletedAt',
      drugs: 'id, name, syncState, deletedAt',
      thresholds: 'id, [species+parameter], syncState',
      weightRules: 'id, &species, syncState',
      audit: 'id, caseId, entityId, changedAt',
      drugAdmins: 'id, caseId, phase, syncState', vitals: 'id, caseId, at, syncState',
      infusions: 'id, caseId, syncState', events: 'id, caseId, at, syncState', alarms: 'id, caseId, at, syncState',
      breeds: 'id, species, name, syncState, deletedAt',
      examLabLimits: 'id, [species+parameter], syncState',
      clinicSettings: 'id',
      devices: 'id, type, name, syncState, deletedAt',
      localSettings: 'id',
    });
    this.version(4).stores({
      cases: 'id, updatedAt, date, syncState, deletedAt',
      drugs: 'id, name, syncState, deletedAt',
      thresholds: 'id, [species+parameter], syncState',
      weightRules: 'id, &species, syncState',
      audit: 'id, caseId, entityId, changedAt',
      drugAdmins: 'id, caseId, phase, syncState', vitals: 'id, caseId, at, syncState',
      infusions: 'id, caseId, syncState', events: 'id, caseId, at, syncState', alarms: 'id, caseId, at, syncState',
      breeds: 'id, species, name, syncState, deletedAt',
      examLabLimits: 'id, [species+parameter], syncState',
      clinicSettings: 'id',
      devices: 'id, type, name, syncState, deletedAt',
      localSettings: 'id',
      regionalBlocks: 'id, caseId, syncState',
    });
    this.version(5).stores({
      cases: 'id, updatedAt, date, syncState, deletedAt',
      drugs: 'id, name, syncState, deletedAt',
      thresholds: 'id, [species+parameter], syncState',
      weightRules: 'id, &species, syncState',
      audit: 'id, caseId, entityId, changedAt',
      drugAdmins: 'id, caseId, phase, syncState', vitals: 'id, caseId, at, syncState',
      infusions: 'id, caseId, syncState', events: 'id, caseId, at, syncState', alarms: 'id, caseId, at, syncState',
      breeds: 'id, species, name, syncState, deletedAt',
      examLabLimits: 'id, [species+parameter], syncState',
      clinicSettings: 'id',
      devices: 'id, type, name, syncState, deletedAt',
      localSettings: 'id',
      regionalBlocks: 'id, caseId, syncState',
      caseTimers: 'id, caseId, syncState',
    });
  }
}
export const db = new ChartDB();

/** UUID v4. crypto.randomUUID есть только в Safari 15.4+, поэтому на старых iPad — запасной вариант через getRandomValues. */
export const uuid = (): string => {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
export const now = () => new Date().toISOString();
export function deviceId(): string {
  try { let d = localStorage.getItem('deviceId'); if (!d) { d = uuid(); localStorage.setItem('deviceId', d); } return d; } catch { return 'test-device'; }
}
export function meta(): Syncable { const t = now(); return { id: uuid(), createdAt: t, updatedAt: t, deletedAt: null, version: 1, deviceId: deviceId(), syncState: 'pending' }; }

const str = (v: unknown) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
const SKIP = new Set(['updatedAt', 'version', 'syncState', 'deviceId']);

/** Единая точка записи: сохраняет, поднимает version, ставит «ждёт отправки», пишет историю правок по каждому полю. */
export async function saveWithAudit<T extends Syncable>(table: Table<T, string>, entityType: string, next: T, opts: { caseId?: string | null; by?: string; reason?: string | null; database?: ChartDB; check?: (prev: T | undefined) => void } = {}) {
  if ((opts.database ?? db) !== db) return saveWithAuditNow(table, entityType, next, opts);
  return trackWrite(entityType + ':' + next.id, async () => {
    const existed = await table.get(next.id);
    if (entityType === 'DrugAdmin') {
      const a = next as unknown as DrugAdmin;
      if (!a.deletedAt) next = guardAdmin(a, existed as unknown as DrugAdmin | undefined) as unknown as T;
    }
    try {
      const saved = await saveWithAuditNow(table, entityType, next, opts);
      noteWriteSaved(entityType, saved as never, opts.caseId, existed as never);
      return saved;
    } catch (e) {
      if (!(e instanceof VolumeConflictError)) noteWriteFailed(entityType, next as never, opts.caseId, !existed, existed as never);
      throw e;
    }
  });
}

async function saveWithAuditNow<T extends Syncable>(table: Table<T, string>, entityType: string, next: T, opts: { caseId?: string | null; by?: string; reason?: string | null; database?: ChartDB; check?: (prev: T | undefined) => void } = {}) {
  const d = opts.database ?? db;
  if (entityType === 'RegionalBlock' && !next.deletedAt) {
    const b = next as unknown as RegionalBlock;
    if (regionalZeroValues(b) && !hasRegionalZeroConfirmation(b))
      throw new Error('Нулевая концентрация или нулевой объём. Нужно подтверждение врача.');
  }
  return d.transaction('rw', table, d.audit, async () => {
    const prev = await table.get(next.id);
    opts.check?.(prev);
    const rec = { ...next, updatedAt: now(), version: (prev?.version ?? 0) + 1, syncState: 'pending' as SyncState, deviceId: deviceId() };
    const entries: AuditEntry[] = [];
    const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next)]);
    for (const k of keys) {
      if (SKIP.has(k)) continue;
      const o = str((prev as any)?.[k]), n = str((next as any)[k]);
      if (o !== n && (prev || n != null && n !== '' && n !== '[]' && n !== '{}' && n !== 'false'))
        entries.push({ id: uuid(), caseId: opts.caseId ?? null, entityType, entityId: next.id, field: k, oldValue: prev ? o : null, newValue: n, changedBy: opts.by ?? 'на планшете', changedAt: rec.updatedAt, deviceId: rec.deviceId, reason: opts.reason ?? null });
    }
    if (prev && entries.length === 0) return prev;
    await table.put(rec as T);
    if (entries.length) await d.audit.bulkAdd(entries);
    return rec as T;
  });
}

export async function softDelete<T extends Syncable>(table: Table<T, string>, entityType: string, id: string, database: ChartDB = db) {
  const prev = await table.get(id); if (!prev) return;
  await saveWithAudit(table, entityType, { ...prev, deletedAt: now() }, { database });
}

export const STARTER_BREEDS: { species: Species; name: string }[] = [
  ...(['Метис', 'Лабрадор', 'Немецкая овчарка', 'Йоркширский терьер', 'Такса', 'Французский бульдог', 'Шпиц'] as const).map(name => ({ species: 'dog' as const, name })),
  ...(['Беспородная', 'Британская', 'Шотландская', 'Мейн-кун', 'Сиамская', 'Сфинкс', 'Персидская'] as const).map(name => ({ species: 'cat' as const, name })),
];

/** Первичное заполнение: пороги с бланка, пустые рамки веса и лимитов, короткий список пород. Препаратов нет. */
export async function seed(database: ChartDB = db) {
  if ((await database.thresholds.count()) === 0)
    await database.thresholds.bulkAdd(defaultThresholds().map(t => ({ ...meta(), ...t, low: t.low ?? null, high: t.high ?? null, isDefaultFromPaperChart: !!t.isDefaultFromPaperChart })));
  if ((await database.weightRules.count()) === 0)
    await database.weightRules.bulkAdd((['dog', 'cat'] as Species[]).map(species => ({ ...meta(), species, minKg: null, maxKg: null })));
  if ((await database.breeds.count()) === 0)
    await database.breeds.bulkAdd(STARTER_BREEDS.map(b => ({ ...meta(), ...b, isUserAdded: false, isActive: true })));
  if ((await database.examLabLimits.count()) === 0)
    await database.examLabLimits.bulkAdd((['dog', 'cat'] as Species[]).flatMap(species =>
      EXAM_LAB_PARAMS.map(p => ({ ...meta(), species, parameter: p.key, low: null, high: null }))));
  if (!(await database.clinicSettings.get(CLINIC_SETTINGS_ID)))
    await database.clinicSettings.add({
      ...meta(), id: CLINIC_SETTINGS_ID, examLabLimitsApprovedBy: '', examLabLimitsApprovedAt: null,
      blockNames: [], localAnesthetics: DEFAULT_LOCAL_ANESTHETICS.map(x => ({ ...x })),
    });
  await ensureRegionalDefaults(database);
  await seedDevices(database);
  await ensurePresetRegions(database);
  if (!(await database.localSettings.get(LOCAL_SETTINGS_ID)))
    await database.localSettings.add(defaultLocalSettings());
}

/** Если справочник местных анестетиков ещё не создавался — три стартовых без максимумов. Удалённые клиника не восстанавливает. Названия блокад не заполняем. */
export async function ensureRegionalDefaults(database: ChartDB = db) {
  const s = await database.clinicSettings.get(CLINIC_SETTINGS_ID);
  if (!s || s.localAnesthetics !== undefined) return;
  await database.clinicSettings.put({ ...s, localAnesthetics: DEFAULT_LOCAL_ANESTHETICS.map(x => ({ ...x })) });
}

/** Предустановленные uMEC12 и WATO, если их ещё нет (удалённые пользователем не воскрешаем). */
export async function seedDevices(database: ChartDB = db) {
  for (const p of PRESET_DEVICES) {
    if (await database.devices.get(p.id)) continue;
    const rec: DeviceRec = {
      ...meta(), id: p.id, type: p.type, name: p.name, fieldKeys: [...p.fieldKeys],
      regions: { ...p.regions }, isPreset: true, isUserAdded: false, isActive: true,
    };
    await database.devices.add(rec);
  }
}

/** Если у шаблона ещё нет рамок полей или они нетронутые старой версии — ставим текущие, не затирая правки клиники. */
export async function ensurePresetRegions(database: ChartDB = db) {
  for (const p of PRESET_DEVICES) {
    const prev = await database.devices.get(p.id);
    if (!prev || prev.deletedAt) continue;
    const untouchedOld = (LEGACY_PRESET_REGIONS[p.id] ?? []).some(r => sameRegions(prev.regions, r));
    if (prev.regions && Object.keys(prev.regions).length > 0 && !untouchedOld) continue;
    await database.devices.put({ ...prev, regions: { ...p.regions } });
  }
}

export function newCase(): CaseRec {
  const d = new Date(); const p = (n: number) => String(n).padStart(2, '0');
  return { ...meta(), number: `${d.getFullYear()}-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`, date: d.toISOString(),
    patientName: '', species: 'dog', breed: '', sex: '', ageText: '', weightKg: '', weightConfirmedAt: null, ownerName: '', allergiesNotes: '',
    diagnosis: '', operation: '', surgeon: '', assistant: '', anesthesiologist: '', anesthetist: '', asaClass: null, asaEmergency: false,
    meds24h: [], meds24hNone: false, preopLabs: {}, baselineVitals: {}, preInductionVitals: {}, premedNotes: '',
    stage: 'header', isLocked: false };
}

let persistResult: Promise<boolean | null> | undefined;
export async function requestPersist(): Promise<boolean | null> {
  persistResult = (async () => {
    try { return navigator.storage?.persist ? await navigator.storage.persist() : null; } catch { return null; }
  })();
  return persistResult;
}
export async function persistenceStatus(): Promise<boolean> {
  if (persistResult) return (await persistResult) === true;
  try { return navigator.storage?.persisted ? await navigator.storage.persisted() : false; } catch { return false; }
}

/** Единственный источник веса для расчётов. При открытом конфликте веса с сервером расчётов нет. */
export function workingWeight(c: Pick<CaseRec, 'id' | 'weightKg'>): string | null {
  const conflict = unsavedMarks().some(m => m.serverConflict && m.entityType === 'Case' && m.caseId === c.id && (m.path || m.field) === 'weightKg');
  return conflict ? null : c.weightKg;
}

export const CONFIRM_VOLUME_TEXT = 'Доза записана до выбора веса — подтвердите введённый объём';

function mgFromVolume(row: DrugAdmin): number | null {
  const v = row.volumeMl, c = row.concentration;
  if (v == null || !Number.isFinite(v) || v < 0 || c == null || !Number.isFinite(c) || c <= 0) return null;
  return v * (row.concentrationUnit === 'mcg/ml' ? c / 1000 : row.concentrationUnit === 'percent' ? c * 10 : c);
}

/** Доза на кг для вывода: у введений с фактическим объёмом — по этому объёму и выбранному весу. */
/** Копия только для вывода: сохранённые мг не меняются, чтобы не расходиться с другими устройствами. */
export function derivedAdmin(a: DrugAdmin): DrugAdmin {
  if (!a.manualOverride || a.pendingWeight || a.volumeBasis === 'unconfirmed') return a;
  const totalMg = mgFromVolume(a);
  return totalMg === a.totalMg ? a : { ...a, totalMg };
}

export function adminDose(a: DrugAdmin): string {
  const manual = a.manualOverride && !a.pendingWeight && a.volumeBasis !== 'unconfirmed';
  if (a.volumeBasis !== 'actual' && !manual) return a.doseValue;
  const d = derivedAdmin(a);
  const w = parseNum(a.weightKgUsed);
  if (d.totalMg == null || !Number.isFinite(d.totalMg)) return '';
  if (!(w > 0)) return a.volumeBasis === 'actual' ? '' : a.doseValue;
  return fmt(d.totalMg / w * (a.doseUnit === 'mcg/kg' ? 1000 : 1), 3);
}

export function repeatedVolumeText(a: DrugAdmin): string | null {
  if (!a.repeatOfId || !a.manualOverride || a.volumeMl == null || a.volumeBasis === 'unconfirmed') return null;
  return 'Повторён введённый объём: ' + fmt(a.volumeMl) + ' мл';
}

/** Сравнение фактической дозы по ручному объёму с назначенной. Только для вывода. */
export function doseDeviation(a: DrugAdmin) {
  if (!a.manualOverride || a.pendingWeight || a.volumeBasis === 'unconfirmed' || a.volumeMl == null) return null;
  const prescribed = parseNum(a.doseValue), w = parseNum(a.weightKgUsed), mg = mgFromVolume(a);
  if (!(prescribed > 0) || !(w > 0) || mg == null) return null;
  const actual = mg / w * (a.doseUnit === 'mcg/kg' ? 1000 : 1);
  const eps = Math.max(prescribed, actual) * 1e-9;
  if (Math.abs(actual - prescribed) <= eps) return null;
  // Правило МИС: строго больше чем в 2 раза, в любую сторону.
  const needsConfirmation = actual > prescribed * 2 + eps || actual < prescribed / 2 - eps;
  const c = a.doseDeviationConfirmation;
  const confirmed = !!c && c.doseValue === a.doseValue && c.doseUnit === a.doseUnit && Math.abs(c.actual - actual) <= eps
    && c.volumeMl === a.volumeMl && c.concentration === a.concentration && c.concentrationUnit === a.concentrationUnit && c.weightKgUsed === a.weightKgUsed;
  let shown = fmt(actual, 3);
  if (parseNum(shown) === parseNum(fmt(prescribed, 3))) shown = String(Number(actual.toPrecision(6))).replace('.', ',');
  return {
    actual, needsConfirmation, confirmed,
    text: 'назначено ' + a.doseValue + ' → введено ' + shown + ' ' + (a.doseUnit === 'mcg/kg' ? 'мкг/кг' : 'мг/кг'),
  };
}

export function clinicalConfirmationText(text: string): boolean {
  const v = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!;:?,。]+$/u, '').trim();
  if (!/[\p{L}\p{N}]/u.test(v)) return false;
  return !['нет', 'см выше', 'см. выше', 'см.выше', 'смотрите выше', 'см ниже', 'см. ниже', 'норма', 'норм', 'н/д',
    'нет данных', 'не указано', 'не указан', 'неизвестно', 'n/a', 'na', 'none', 'null', 'todo', 'т.д.', 'и т.д.',
    'то же', 'то же самое'].includes(v);
}

export async function confirmDoseDeviation(shown: DrugAdmin, by: string, reason: string): Promise<void> {
  if (!clinicalConfirmationText(by) || !clinicalConfirmationText(reason)) throw new Error('Укажите врача и причину расхождения.');
  await db.transaction('rw', db.drugAdmins, db.audit, async () => {
    const current = await db.drugAdmins.get(shown.id);
    const d = current && doseDeviation(current);
    const before = doseDeviation(shown);
    if (!current || current.deletedAt || !d || !d.needsConfirmation || !before || d.text !== before.text
      || current.volumeMl !== shown.volumeMl || current.concentration !== shown.concentration
      || current.concentrationUnit !== shown.concentrationUnit || current.weightKgUsed !== shown.weightKgUsed
      || current.doseValue !== shown.doseValue || current.doseUnit !== shown.doseUnit) {
      throw new Error('Введение изменилось. Проверьте дозу и подтвердите расхождение ещё раз.');
    }
    await saveWithAudit(db.drugAdmins, 'DrugAdmin', { ...current, doseDeviationConfirmation: {
      by: by.trim(), at: now(), reason: reason.trim(), doseValue: current.doseValue, doseUnit: current.doseUnit, actual: d.actual,
      volumeMl: current.volumeMl, concentration: current.concentration, concentrationUnit: current.concentrationUnit, weightKgUsed: current.weightKgUsed,
    } }, { caseId: current.caseId, by: by.trim(), reason: 'подтверждено расхождение доз' });
  });
}

export function repeatCalculationText(a: DrugAdmin): string | null {
  if (!a.repeatCalculated || a.pendingWeight || a.manualOverride || a.volumeBasis) return null;
  if (a.volumeMl == null || a.totalMg == null || a.concentration == null) return null;
  return 'Новый объём повтора: ' + fmt(a.volumeMl) + ' мл. ' + a.weightKgUsed + ' кг × ' + a.doseValue + ' '
    + (a.doseUnit === 'mcg/kg' ? 'мкг/кг' : 'мг/кг') + ' = ' + fmt(a.totalMg, 3) + ' мг ÷ ' + fmt(a.concentration, 3) + ' '
    + (a.concentrationUnit === 'mcg/ml' ? 'мкг/мл' : a.concentrationUnit === 'percent' ? '%' : 'мг/мл') + ' = ' + fmt(a.volumeMl!) + ' мл';
}

export function regionalZeroValues(b: Pick<RegionalBlock, 'anesthetics'>): string {
  const zeros = (b.anesthetics ?? []).flatMap((l, i) =>
    [l.concentrationPct, l.volumeMl].some(v => v != null && String(v).trim() !== '' && parseNum(v) === 0)
      ? [[i, l.name.trim(), l.concentrationPct.trim(), l.volumeMl.trim()]] : []);
  return zeros.length ? JSON.stringify(zeros) : '';
}

export function hasRegionalZeroConfirmation(b: Pick<RegionalBlock, 'anesthetics' | 'zeroConfirmation'>): boolean {
  const c = b.zeroConfirmation;
  const values = regionalZeroValues(b);
  return !!values && !!c && c.values === values && clinicalConfirmationText(c.by ?? '') && clinicalConfirmationText(c.reason ?? '') && !!c.at;
}

function resolveAdminWeight(row: DrugAdmin, weightKg: string): DrugAdmin {
  const next: DrugAdmin = { ...row, weightKgUsed: weightKg, totalMg: null, volumeMl: null };
  delete next.pendingWeight;
  delete next.volumeBasis;
  if (row.manualOverride && row.volumeMl != null) {
    next.volumeMl = row.volumeMl;
    next.totalMg = mgFromVolume(next);
    next.volumeBasis = 'actual';
  } else if (String(row.doseValue ?? '').trim() !== '') {
    next.manualOverride = false;
    next.volumeBasis = 'unconfirmed';
  } else {
    next.manualOverride = false;
  }
  return next;
}

const drugChains = new Map<string, { tail: Promise<unknown>; failed: Partial<DrugAdmin>; last?: DrugAdmin }>();

/** Последовательные правки одного введения не должны затирать друг друга устаревшими данными. */
export function patchDrugAdmin(row: DrugAdmin, p: Partial<DrugAdmin>, weightKg: string, caseId: string, reason?: string | null, guard?: { base?: VolumeBase; resolve?: boolean }): Promise<DrugAdmin> {
  let chain = drugChains.get(row.id);
  if (!chain) { chain = { tail: Promise.resolve(), failed: {} }; drugChains.set(row.id, chain); }
  const q = chain;
  const release = holdPendingWrite();
  const run = q.tail.catch(() => undefined).then(async () => {
    const stored = await db.drugAdmins.get(row.id);
    let base = row;
    if (stored && (q.last && (stored.version > row.version || stored.updatedAt !== row.updatedAt))) base = stored;
    const hasFailure = failedGroups().includes('DrugAdmin:' + row.id) || unsavedMarks().some(m => !m.legacy && m.entityType === 'DrugAdmin' && m.entityId === row.id);
    if (!hasFailure || guard?.resolve) q.failed = {};
    const check = (current: DrugAdmin | undefined) => {
      if (guard?.base) {
        if (!current || current.deletedAt || !sameBase(baseOf(current), advanceBase(row.id, guard.base))) throw new VolumeConflictError();
      } else if (!guard?.resolve && reason === 'ручная правка объёма') {
        const d = parseVolumeDraft(rawVolumeDraft(row.id));
        if (d && isVolumeConflict(current, d)) throw new VolumeConflictError();
      }
    };
    const changes = { ...q.failed, ...p };
    if (Object.keys(q.failed).length && stored) base = stored;
    try {
      check(stored);
      if ((guard || reason === 'ручная правка объёма') && stored) base = stored;
      const saved = await saveWithAudit(db.drugAdmins, 'DrugAdmin', recalcAdmin({ ...base, ...changes }, weightKg), { caseId, reason: reason ?? null, check: prev => check(prev) });
      if (!guard?.resolve && (guard?.base || reason === 'ручная правка объёма')) noteOwnVolumeWrite(stored, saved);
      q.failed = {};
      q.last = saved;
      return saved;
    } catch (e) {
      if (e instanceof VolumeConflictError) throw e;
      q.failed = changes;
      if (!stored && !unsavedMarks().some(m => m.entityType === 'DrugAdmin' && m.entityId === row.id)) {
        noteWriteFailed('DrugAdmin', { ...base, ...changes } as never, caseId, true);
      }
      throw e;
    }
  }).finally(release);
  q.tail = run;
  void run.catch(() => undefined);
  return run;
}

export function recalcAdmin(row: DrugAdmin, weightKg: string): DrugAdmin {
  if (workingWeight({ id: row.caseId, weightKg }) === null) {
    // Введённая доза сохраняется, но без расчёта от неподтверждённого веса.
    const manual = row.manualOverride ? row.volumeMl : null;
    const next: DrugAdmin = { ...row, weightKgUsed: '', totalMg: null, volumeMl: manual, pendingWeight: true };
    delete next.volumeBasis;
    return next;
  }
  if (row.pendingWeight) return resolveAdminWeight(row, weightKg);
  if (row.volumeBasis === 'unconfirmed') return { ...row, totalMg: null, volumeMl: null };
  if (row.volumeBasis === 'actual' && row.manualOverride) {
    return { ...row, weightKgUsed: row.weightKgUsed || weightKg, totalMg: mgFromVolume(row) };
  }
  const r = calcDose({ weightKg, dose: row.doseValue, doseUnit: row.doseUnit, concentration: row.concentration, concUnit: row.concentrationUnit });
  const totalMg = r.ok ? r.totalMg : null;
  const volumeMl = r.ok && !row.manualOverride ? r.volumeMl : row.manualOverride ? row.volumeMl : null;
  const next = { ...row, weightKgUsed: weightKg, totalMg, volumeMl };
  delete next.pendingWeight;
  delete next.volumeBasis;
  return next;
}

function guardAdmin(a: DrugAdmin, prev?: DrugAdmin): DrugAdmin {
  const conflict = workingWeight({ id: a.caseId, weightKg: a.weightKgUsed }) === null;
  if (conflict) {
    // Ранее сделанное введение не трогаем, если врач не менял саму дозу, объём или концентрацию.
    if (prev && !prev.pendingWeight && prev.volumeBasis !== 'unconfirmed'
      && prev.doseValue === a.doseValue && prev.doseUnit === a.doseUnit
      && prev.concentration === a.concentration && prev.concentrationUnit === a.concentrationUnit
      && !!prev.manualOverride === !!a.manualOverride
      && (!prev.manualOverride || prev.volumeMl === a.volumeMl)) {
      const kept: DrugAdmin = { ...a, totalMg: prev.totalMg, volumeMl: prev.volumeMl, weightKgUsed: prev.weightKgUsed };
      delete kept.pendingWeight;
      if (prev.volumeBasis) kept.volumeBasis = prev.volumeBasis; else delete kept.volumeBasis;
      return kept;
    }
    return recalcAdmin(a, '');
  }
  if (a.pendingWeight || a.volumeBasis) return recalcAdmin(a, a.weightKgUsed || prev?.weightKgUsed || '');
  return a;
}

onWeightConflictResolved(caseId => {
  void db.transaction('rw', db.cases, db.drugAdmins, db.audit, async () => {
    const c = await db.cases.get(caseId);
    if (!c) return;
    const w = workingWeight(c);
    if (w === null) return;
    const rows = await db.drugAdmins.where('caseId').equals(caseId).filter(a => !!a.pendingWeight && !a.deletedAt).toArray();
    for (const row of rows) await saveWithAudit(db.drugAdmins, 'DrugAdmin', resolveAdminWeight(row, w), { caseId, reason: 'пересчёт после выбора веса' });
  }).catch(e => { console.error('Не удалось пересчитать дозы после выбора веса', e); });
});

/** Копия введения для экспорта: скрываются только величины, для которых ещё нужен расчёт. */
export function adminForOutput(a: DrugAdmin): DrugAdmin {
  a = derivedAdmin(a);
  if (a.volumeBasis === 'unconfirmed') return { ...a, totalMg: null, volumeMl: null, volumeConfirmation: CONFIRM_VOLUME_TEXT } as DrugAdmin;
  if (!a.pendingWeight) return a;
  return { ...a, totalMg: null, volumeMl: a.manualOverride ? a.volumeMl : null, weightKgUsed: '', weightConflict: 'вес не выбран' } as DrugAdmin;
}

export function newDrugAdmin(c: CaseRec, d: Drug, opts: { repeatOfId?: string | null; givenAt?: string; phase?: DrugPhase } = {}): DrugAdmin {
  const name = displayDrugName(d.name);
  // Концентрация: справочник клиники, иначе утверждённый справочник (можно поправить рядом с дозой).
  const conc = resolveConcentration(d.name, d);
  const row: DrugAdmin = {
    ...meta(), caseId: c.id, drugId: d.id, drugNameSnapshot: name, genericNameSnapshot: d.genericName,
    phase: opts.phase ?? 'premed', doseValue: '', doseUnit: d.doseUnit, weightKgUsed: workingWeight(c) ?? '',
    concentration: conc.concentration, concentrationUnit: conc.concentrationUnit,
    totalMg: null, volumeMl: null, manualOverride: false, overrideReason: null,
    route: d.defaultRoutes[0] ?? 'в/в', givenAt: opts.givenAt ?? now(), givenBy: c.anesthesiologist || c.anesthetist || '',
    note: '', repeatOfId: opts.repeatOfId ?? null, nextDueAt: null,
    ...(isOffFormulary(d.name) ? { offFormulary: true } : {}),
  };
  return recalcAdmin(row, workingWeight(c) ?? '');
}

/** Введение по названию, без записи в db.drugs. Имя сводится к утверждённому, если это синоним. */
export function newNamedDrugAdmin(c: CaseRec, rawName: string, opts: { givenAt?: string; phase?: DrugPhase; offFormulary?: boolean } = {}): DrugAdmin {
  const name = displayDrugName(rawName);
  const off = opts.offFormulary ?? isOffFormulary(name);
  const conc = resolveConcentration(name, null);
  const row: DrugAdmin = {
    ...meta(), caseId: c.id, drugId: '', drugNameSnapshot: name, genericNameSnapshot: '',
    phase: opts.phase ?? 'premed', doseValue: '', doseUnit: 'mg/kg', weightKgUsed: workingWeight(c) ?? '',
    concentration: conc.concentration, concentrationUnit: conc.concentrationUnit,
    totalMg: null, volumeMl: null, manualOverride: false, overrideReason: null,
    route: 'в/в', givenAt: opts.givenAt ?? now(), givenBy: c.anesthesiologist || c.anesthetist || '',
    note: '', repeatOfId: null, nextDueAt: null,
    ...(off ? { offFormulary: true } : {}),
  };
  return recalcAdmin(row, workingWeight(c) ?? '');
}

/** Повтор введения: та же доза, объём и путь, время — сейчас. Этап — текущий, если это этап введения. */
export function repeatDrugAdmin(c: CaseRec, row: DrugAdmin, opts: { givenAt?: string; phase?: DrugPhase } = {}): DrugAdmin {
  const phases: DrugPhase[] = ['premed', 'induction', 'maintenance', 'recovery'];
  const phase = opts.phase ?? (phases.includes(c.stage as DrugPhase) ? c.stage as DrugPhase : row.phase);
  // Старое введение без концентрации: при повторе берём её из утверждённого справочника, если там есть.
  let concentration = row.concentration;
  let concentrationUnit = row.concentrationUnit;
  if (!(concentration != null && concentration > 0)) {
    const a = approvedConcentration(row.drugNameSnapshot);
    if (a) { concentration = a.value; concentrationUnit = a.unit; }
  }
  const next: DrugAdmin = {
    ...meta(), caseId: c.id, drugId: row.drugId, drugNameSnapshot: row.drugNameSnapshot, genericNameSnapshot: row.genericNameSnapshot,
    phase, doseValue: row.doseValue, doseUnit: row.doseUnit, weightKgUsed: workingWeight(c) === null ? '' : workingWeight(c) || row.weightKgUsed,
    concentration, concentrationUnit,
    totalMg: row.totalMg, volumeMl: row.volumeMl, manualOverride: row.manualOverride, overrideReason: row.overrideReason,
    ...(row.volumeBasis === 'actual' ? { volumeBasis: 'actual' as const } : {}),
    ...(row.volumeBasis === 'unconfirmed' ? { repeatCalculated: true } : {}),
    route: row.route, givenAt: opts.givenAt ?? now(), givenBy: c.anesthesiologist || c.anesthetist || row.givenBy,
    note: '', repeatOfId: row.repeatOfId ?? row.id, nextDueAt: null,
    ...(row.offFormulary ? { offFormulary: true } : {}),
  };
  const repeated = recalcAdmin(next, workingWeight(c) === null ? '' : workingWeight(c) || row.weightKgUsed);
  if (repeated.volumeBasis === 'actual') repeated.weightKgUsed = next.weightKgUsed;
  return repeated;
}

/** Добавить породу (с дедупликацией по виду, реактивация скрытой). */
export async function addBreed(species: Species, rawName: string, database: ChartDB = db): Promise<{ ok: true; breed: Breed } | { ok: false; reason: 'empty' | 'duplicate'; existingName?: string; breed?: Breed }> {
  const all = await database.breeds.where('species').equals(species).toArray();
  const live = all.filter(b => !b.deletedAt);
  const check = canAddCatalogItem(rawName, live);
  if (!check.ok) {
    const existing = live.find(b => normalizeCatalogName(b.name).toLowerCase() === normalizeCatalogName(rawName).toLowerCase());
    return { ok: false, reason: check.reason, existingName: check.existingName, breed: existing };
  }
  const hidden = all.find(b => b.deletedAt && normalizeCatalogName(b.name).toLowerCase() === check.name.toLowerCase());
  if (hidden) {
    const breed = await saveWithAudit(database.breeds, 'Breed', { ...hidden, deletedAt: null, isActive: true, name: check.name }, { database });
    return { ok: true, breed };
  }
  const breed: Breed = { ...meta(), species, name: check.name, isUserAdded: true, isActive: true };
  await saveWithAudit(database.breeds, 'Breed', breed, { database });
  return { ok: true, breed };
}

export async function addDrugToFormulary(p: { name: string; genericName?: string; concentration?: number | null; concentrationUnit?: ConcUnit; doseUnit?: DoseUnit; minDose?: number | null; maxDose?: number | null; route?: RouteRu; isControlled?: boolean; addedBy?: string }, database: ChartDB = db): Promise<{ ok: true; drug: Drug } | { ok: false; reason: 'empty' | 'duplicate' | 'no_initials'; existingName?: string; drug?: Drug }> {
  const all = await database.drugs.filter(d => !d.deletedAt).toArray();
  const check = canAddCatalogItem(p.name, all);
  if (!check.ok) {
    const existing = all.find(d => normalizeCatalogName(d.name).toLowerCase() === normalizeCatalogName(p.name).toLowerCase());
    return { ok: false, reason: check.reason, existingName: check.existingName, drug: existing };
  }
  const drug: Drug = {
    ...meta(), name: check.name, genericName: (p.genericName ?? '').trim(),
    defaultConcentration: p.concentration ?? null, concentrationUnit: p.concentrationUnit ?? 'mg/ml',
    doseUnit: p.doseUnit ?? 'mg/kg', minDose: p.minDose ?? null, maxDose: p.maxDose ?? null,
    defaultRoutes: [p.route ?? 'в/в'], isControlled: !!p.isControlled, isUserAdded: true, isActive: true,
  };
  // Правило клиники: справочник может пополнить кто угодно, но обязательно со своими инициалами.
  const addedBy = cleanInitials(p.addedBy);
  if (!addedBy) return { ok: false, reason: 'no_initials' };
  drug.addedBy = addedBy;
  drug.addedAt = drug.createdAt;
  await saveWithAudit(database.drugs, 'Drug', drug, { database });
  return { ok: true, drug };
}

const TICK_KEY: Record<string, keyof VitalFields> = { nibpSys: 'sys', nibpDia: 'dia', nibpMap: 'map' };

/** Перенос распознанных полей прибора в поля записи карты. Пустые значения пропускаем. */
export function valuesToTickPatch(values: Record<string, ParsedValue>, type: DeviceType): Partial<VitalFields> {
  const patch: Partial<VitalFields> = {};
  for (const [k, v] of Object.entries(values)) {
    if (v == null || v === '') continue;
    const key = (TICK_KEY[k] ?? k) as keyof VitalFields;
    (patch as Record<string, unknown>)[key] = v;
  }
  if (type === 'monitor' && patch.t2 != null && patch.tempC == null) patch.tempC = typeof patch.t2 === 'number' ? patch.t2 : null;
  if (type === 'machine' && patch.vtInsp != null && patch.tidalVolume == null) patch.tidalVolume = typeof patch.vtInsp === 'number' ? patch.vtInsp : null;
  return attachMapToPatch(patch);
}

export function tickToValues(tick: VitalFields, fieldKeys: string[]): Record<string, ParsedValue> {
  const out: Record<string, ParsedValue> = {};
  for (const k of fieldKeys) {
    const src = k === 'nibpSys' ? 'sys' : k === 'nibpDia' ? 'dia' : k === 'nibpMap' ? 'map' : k;
    const v = (tick as Record<string, unknown>)[src];
    out[k] = (v == null || v === '') ? null : v as ParsedValue;
  }
  return out;
}

/** Создать или дополнить запись той же минуты. Новые непустые поля дописываются, старые пустым не затираются. */
/** «Хоменко А.» → «ХА»; пусто — пустая строка. */
export function initialsFromName(name: string): string {
  return name.trim().split(/[\s.]+/).filter(Boolean).map(w => w[0]!.toUpperCase()).join('').slice(0, 3);
}
export function lateEntryText(t: { lateEntry?: { savedAt: string; by: string } | null }): string {
  if (!t.lateEntry) return '';
  const hm = new Date(t.lateEntry.savedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return 'внесено позже · ' + hm + (t.lateEntry.by ? ' · ' + t.lateEntry.by : '');
}

export function assertGasCompatible(existing: (VitalFields & { id?: string }) | undefined, patch: Partial<VitalFields>, confirmed?: string): void {
  const conflict = gasConflict(existing, patch);
  if (conflict && confirmed !== conflict.key) throw new Error(conflict.message + ' Запись не сохранена.');
}

export async function upsertVitalTick(opts: {
  caseId: string; at: Date | string; patch: Partial<VitalFields>;
  database?: ChartDB; reason?: string | null; gasReplacement?: string; draftId?: string;
}): Promise<VitalTick> {
  const d = opts.database ?? db;
  const atIso = typeof opts.at === 'string' ? opts.at : opts.at.toISOString();
  const ticks = await d.vitals.where('caseId').equals(opts.caseId).toArray();
  const existing = findTickAtMinute(ticks, atIso);
  const clean: Partial<VitalFields> = {};
  for (const [k, v] of Object.entries(opts.patch) as [keyof VitalFields, unknown][]) {
    if (v != null && v !== '') (clean as Record<string, unknown>)[k] = v;
  }
  const hasAgent = clean.sevoPct != null || clean.isoPct != null;
  if (clean.gas === 'none' && hasAgent) throw new Error('Выбрано «Без газа», но указана концентрация газа. Запись не сохранена.');
  assertGasCompatible(existing, clean, opts.gasReplacement);
  if (clean.gas === 'none') { clean.sevoPct = null; clean.isoPct = null; }
  else if (existing?.gas === 'none' && !clean.gas && hasAgent) {
    clean.gas = clean.sevoPct != null ? 'sevo' : 'iso';
  }
  const savedAt = new Date();
  const late = savedAt.getTime() - new Date(atIso).getTime() > 60 * 60000;
  const lateOf = async (prev?: VitalTick['lateEntry']) => {
    if (prev) return prev;
    if (!late) return undefined;
    const c = await d.cases.get(opts.caseId);
    return { savedAt: savedAt.toISOString(), by: initialsFromName(c?.anesthesiologist || c?.anesthetist || '') };
  };
  if (existing) {
    const le = Object.keys(clean).length ? await lateOf(existing.lateEntry) : existing.lateEntry;
    return saveWithAudit(d.vitals, 'VitalTick', fillMapOnVitals({ ...existing, ...clean, ...(opts.draftId ? { draftId: opts.draftId } : {}), ...(le ? { lateEntry: le } : {}) }), { caseId: opts.caseId, database: d, reason: opts.reason ?? null });
  }
  const le = await lateOf();
  const created = { ...clean };
  if (created.gas === 'none') { delete created.sevoPct; delete created.isoPct; }
  const rec: VitalTick = fillMapOnVitals({ ...meta(), caseId: opts.caseId, at: atIso, ...created, ...(opts.draftId ? { draftId: opts.draftId } : {}), ...(le ? { lateEntry: le } : {}) });
  return saveWithAudit(d.vitals, 'VitalTick', rec, { caseId: opts.caseId, database: d, reason: opts.reason ?? null });
}

function readLocalSettingsOutsideTransaction(database: ChartDB): Promise<LocalSettings | undefined> {
  return new Promise((resolve, reject) => {
    const tx = database.backendDB().transaction('localSettings', 'readonly');
    const req = tx.objectStore('localSettings').get(LOCAL_SETTINGS_ID);
    req.onsuccess = () => resolve(req.result as LocalSettings | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function getLocalSettings(database: ChartDB = db): Promise<LocalSettings> {
  const foreign = Dexie.currentTransaction && !Dexie.currentTransaction.storeNames.includes('localSettings');
  const cur = foreign ? await readLocalSettingsOutsideTransaction(database) : await database.localSettings.get(LOCAL_SETTINGS_ID);
  if (!cur) return defaultLocalSettings();
  const fallbacks = Array.isArray((cur as Partial<LocalSettings>).recognitionFallbackModels)
    ? (cur as LocalSettings).recognitionFallbackModels.filter(x => typeof x === 'string' && x.trim())
    : [];
  const merged = { ...defaultLocalSettings(), ...cur, id: LOCAL_SETTINGS_ID, recognitionFallbackModels: fallbacks };
  merged.reminderIntervalMin = normalizeReminderInterval(merged.reminderIntervalMin);
  merged.reminderEnabled = merged.reminderEnabled !== false;
  return merged;
}

/** Ключ API не пишем в историю правок. Полная запись — для совместимости; обычные правки — через updateLocalSettings. */
export async function saveLocalSettings(next: LocalSettings, database: ChartDB = db): Promise<void> {
  await database.localSettings.put({ ...next, id: LOCAL_SETTINGS_ID });
}

/** Слияние с текущей записью в одной транзакции, чтобы раздел Настроек не затирал чужие поля (вход в синхронизацию и т.п.). */
export async function updateLocalSettings(patch: Partial<LocalSettings>, database: ChartDB = db): Promise<LocalSettings> {
  if (database !== db) return updateLocalSettingsNow(patch, database);
  return trackWrite('localSettings', () => updateLocalSettingsNow(patch, database));
}

async function updateLocalSettingsNow(patch: Partial<LocalSettings>, database: ChartDB = db): Promise<LocalSettings> {
  return database.transaction('rw', database.localSettings, async () => {
    const cur = await getLocalSettings(database);
    // Слияние: поля, которых нет в patch (или они undefined), остаются как были. Очистить поле можно только явным null/''.
    const next: LocalSettings = { ...cur, id: LOCAL_SETTINGS_ID };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    await database.localSettings.put(next);
    return next;
  });
}
