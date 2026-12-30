// Полоса пациента: кличка, вид, вес с датой взвешивания. Зависит только от React. Стили — PatientStrip.css.
import "./PatientStrip.css";

export type StripWeight = {
  weight_kg: number | string | null;
  weighed_at: string | null;
  weight_stale?: boolean;
  /** «есть вес», «нет веса», «вес не проверен — взвесить» и т. п. */
  weight_status?: string | null;
};

export type PatientStripProps = {
  name: string;
  species?: string | null;
  weight: StripWeight;
  /** Класс ASA, если известен. */
  asa?: string | null;
  /** Показать ссылку «‹ к карточке». */
  onBack?: () => void;
};

const fmtDate = (d: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Simferopol", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(d));

/** Текст веса: никогда не показывает 0 и не выдаёт непроверенный вес за настоящий. */
export function stripWeight(w: StripWeight): { text: string; date: string; warn: boolean } {
  const status = w.weight_status ?? "";
  const kg = w.weight_kg == null ? NaN : Number(w.weight_kg);
  if (status && status !== "есть вес" && status !== "нет веса") return { text: status, date: "", warn: true };
  if (!Number.isFinite(kg) || kg <= 0) return { text: "нет веса", date: "", warn: true };
  const text = kg.toLocaleString("ru-RU", { maximumFractionDigits: 3 }) + " кг";
  if (w.weight_stale) return { text: text + " · устарел", date: w.weighed_at ? fmtDate(w.weighed_at) : "", warn: true };
  return { text, date: w.weighed_at ? fmtDate(w.weighed_at) : "", warn: false };
}

export function PatientStrip({ name, species, weight, asa, onBack }: PatientStripProps) {
  const w = stripWeight(weight);
  return <div className="pstrip">
    {onBack && <button type="button" className="pstrip-back" onClick={onBack}>‹ к карточке</button>}
    <b className="pstrip-name">{name}</b>
    {species && <span className="pstrip-species">{species}</span>}
    <span className={"pstrip-weight" + (w.warn ? " warn" : "")} data-testid="strip-weight">{w.text}{w.date && <span className="pstrip-date"> · {w.date}</span>}</span>
    {asa && <span className="pstrip-asa">ASA {asa}</span>}
  </div>;
}
