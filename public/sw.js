// Shows push notifications, and brings the app forward when one is tapped.
// It doesn't cache anything: the app is no use without the network anyway.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    // Not ours, or garbled. Show something anyway: browsers require it.
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'SwipeShare', {
      body: data.body || '',
      icon: '/icon-192.png',
      // A later notice about the same request replaces the earlier one.
      tag: data.tag,
      renotify: Boolean(data.tag),
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (windows.length > 0) return windows[0].focus()
      return self.clients.openWindow('/')
    })(),
  )
})
