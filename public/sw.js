// Shows push notifications, and brings the app forward when one is tapped.
// It doesn't cache anything: the app is no use without the network anyway.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

/** The app is open and in front of someone right now. */
async function onScreen() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return windows.some((client) => client.visibilityState === 'visible')
}

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    // Not ours, or garbled. Show something anyway: browsers require it.
  }
  event.waitUntil(
    (async () => {
      const options = {
        body: data.body || '',
        icon: '/icon-192.png',
        // A later notice about the same request replaces the earlier one.
        tag: data.tag,
        renotify: Boolean(data.tag),
        // Where a tap should land, when that isn't just the app.
        data: { view: data.view },
      }
      // A message that arrives while the app is on screen is already there to
      // read. It still has to be shown, but it doesn't have to make a sound.
      if (data.view === 'chat' && (await onScreen().catch(() => false))) {
        options.renotify = false
        options.silent = true
      }
      await self.registration.showNotification(data.title || 'SwipeShare', options)
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const view = event.notification.data?.view
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (windows.length > 0) {
        // The app is already open somewhere. It's told which view to show.
        if (view) windows[0].postMessage({ view })
        return windows[0].focus()
      }
      return self.clients.openWindow(view ? `/#${view}` : '/')
    })(),
  )
})
