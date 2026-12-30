import pkg from '../../package.json';

const base = import.meta.env.BASE_URL;
const ALT = 'Крымский ветеринарный госпиталь';
export const APP_VERSION = pkg.version;
export const APP_NAME = 'Анестезиологическая карта';

/** Белый знак 28–32 px для шапки списка карт (тёмная тема). */
export function BrandMark() {
  return (
    <img className="brand-mark" src={`${base}brand/mark-white.svg`} width={32} height={32} alt={ALT} />
  );
}

/** Полный белый логотип, без подложки. */
export function BrandLogo() {
  return (
    <img className="brand-logo" src={`${base}brand/logo-full-white.svg`} alt={ALT} />
  );
}

/** Чёрный знак для шапки печати / PDF (светлый фон). */
export function BrandPrintLogo() {
  return (
    <img className="pdoc-logo" src={`${base}brand/mark.svg`} alt={ALT} />
  );
}

/** Цветной логотип на экране входа. */
export function BrandLoginLogo() {
  return (
    <div className="brand-login-logo">
      <img src={base + 'brand/logo-full.svg'} alt={ALT} />
    </div>
  );
}

/** Низ Настроек: «О программе», логотип по центру ≥240 px и версия модуля. */
export function BrandAbout() {
  return (
    <section className="about-brand" aria-label="О программе">
      <div className="about-brand-h">О программе</div>
      <BrandLogo />
      <div className="about-ver">{APP_NAME} · версия {APP_VERSION}</div>
    </section>
  );
}
