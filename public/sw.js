// 아침 알림 받기 전용 일꾼 (2026-12-05). 서버(Supabase 함수 morning-digest)가 보낸 알림을 화면에 띄우고,
// 누르면 앱을 연다. ⚠️ 화면 저장(캐시)은 하지 않는다 — fetch를 가로채면 새 버전이 늦게 뜨는 일이 생긴다.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { body: e.data ? e.data.text() : '' }
  }
  e.waitUntil(
    self.registration.showNotification(d.title || 'My Log', {
      body: d.body || '',
      tag: d.tag || 'morning',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      data: { url: d.url || './' },
    })
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || './'
  e.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const w of wins) if ('focus' in w) return w.focus()
      return self.clients.openWindow(url)
    })()
  )
})
