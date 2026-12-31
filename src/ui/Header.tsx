// Общая шапка МИС. Зависит только от React. Стили — в Header.css (используют общие токены :root).
import { useState, type ReactNode } from "react";
import "./Header.css";

export type Module = "Приёмы" | "Стационар/ОРИТ" | "Склад";
export type SyncState = "online" | "offline" | "syncing" | "error";

const SYNC_LABEL: Record<SyncState, string> = { online: "в сети", offline: "нет сети", syncing: "синхронизация", error: "ошибка связи" };
const MODULES: { id: Module; to: string }[] = [
  { id: "Приёмы", to: "/schedule" }, { id: "Стационар/ОРИТ", to: "/inpatient" }, { id: "Склад", to: "/stock" },
];

export type HeaderProps = {
  active?: Module;
  doctor: { name: string; initials: string; role?: string };
  sync: SyncState;
  onNavigate: (to: string) => void;
  /** Доступные разделы; остальные показываются как неактивные. */
  available?: string[];
  onSearch?: () => void;
  onLogout?: () => void;
  /** Дополнительные элементы справа, если нужны. */
  extra?: ReactNode;
  compact?: boolean;
  actions?: ReactNode;
};

export function Header({ active, doctor, sync, onNavigate, available, onSearch, onLogout, extra, compact, actions }: HeaderProps) {
  const [menu, setMenu] = useState(false);
  return <header className="hdr">
    <span className="logo"><img className="hdr-logo-light" src={import.meta.env.BASE_URL + "brand/mark-flat.svg"} alt="" /><img className="hdr-logo-dark" src={import.meta.env.BASE_URL + "brand/mark-white.svg"} alt="" /></span>
    {compact && <div className="hdr-actions">{actions}</div>}
    {!compact && <nav className="mods" aria-label="Разделы">
      {MODULES.map((m) => <button type="button" key={m.id} disabled={!!available && !available.includes(m.to)} title={!!available && !available.includes(m.to) ? "Раздел недоступен из этой карты" : undefined} className={"mod" + (m.id === active ? " on" : "")} aria-current={m.id === active ? "page" : undefined} onClick={() => onNavigate(m.to)}>{m.id}</button>)}
    </nav>}
    {onSearch && <button className="search" onClick={onSearch}>
      <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <span>кличка, код, телефон</span></button>}
    {!compact && <div className={"sync " + sync} role="status"><span className="dot" /><span>{SYNC_LABEL[sync]}</span></div>}
    {extra}
    <div className="hdr-user">
      <button className="avatar" aria-label="Сотрудник" onClick={() => setMenu(!menu)}>{doctor.initials || <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>}</button>
      {menu && <div className="card hdr-menu">
        <div className="hdr-name">{doctor.name}</div>{doctor.role && <div className="meta">{doctor.role}</div>}
        {compact && MODULES.filter(m => !available || available.includes(m.to)).map(m => <button type="button" key={m.id} className="btn sm sec hdr-phone-mod" onClick={() => { setMenu(false); onNavigate(m.to); }}>{m.id}</button>)}
        {onLogout && <button className="btn sec hdr-logout" onClick={onLogout}>Выйти</button>}
      </div>}
    </div>
  </header>;
}
