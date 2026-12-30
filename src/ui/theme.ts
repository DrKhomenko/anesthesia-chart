/** Общая настройка темы ОРИТ того же источника. По умолчанию светлая. */
export function applySharedTheme() {
  let dark = false;
  try { dark = localStorage.getItem('icu.theme') === 'dark'; } catch { /* хранилище недоступно */ }
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#000000' : '#f5f5f7');
}
export function installSharedTheme() {
  applySharedTheme();
  window.addEventListener('storage', e => { if (e.key === 'icu.theme' || e.key === null) applySharedTheme(); });
}
