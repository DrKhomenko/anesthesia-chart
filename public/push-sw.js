/* Уведомления наркозной карты (подключается к service worker через importScripts). Без особого звука. */
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { body: event.data ? event.data.text() : '' }; }
  const base = self.registration.scope;
  const stages = ['header', 'premed', 'induction', 'maintenance', 'recovery'];
  const stage = d.stage && stages.indexOf(d.stage) >= 0 ? d.stage : 'maintenance';
  const url = d.caseId ? base + '#/case/' + encodeURIComponent(d.caseId) + '/' + stage : base;
  event.waitUntil(self.registration.showNotification(d.title || 'Наркозная карта', {
    body: d.body || '',
    tag: d.tag || 'anesth',
    renotify: false,
    icon: base + 'icon-192.png',
    badge: base + 'icon-192.png',
    data: { url: url, caseId: d.caseId || null },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || self.registration.scope;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
        await c.focus();
        if ('navigate' in c && data.caseId) { try { await c.navigate(url); } catch (e) { /* остаёмся */ } }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
