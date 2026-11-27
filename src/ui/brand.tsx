const base = import.meta.env.BASE_URL;
const ALT = 'Крымский ветеринарный госпиталь';

/** Белый знак 28–32 px для шапки списка карт (тёмная тема). */
export function BrandMark() {
  return (
    <img className="brand-mark" src={`${base}brand/mark-white.svg`} width={32} height={32} alt={ALT} />
  );
}

/** Полный белый логотип для Настроек, без подложки. */
export function BrandLogo() {
  return (
    <img className="brand-logo" src={`${base}brand/logo-full-white.svg`} alt={ALT} />
  );
}

/** Цветной полный логотип для шапки печати / PDF (светлый фон). */
export function BrandPrintLogo() {
  return (
    <img className="pdoc-logo" src={`${base}brand/logo-full.svg`} alt={ALT} />
  );
}
