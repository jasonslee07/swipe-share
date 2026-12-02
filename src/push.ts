import { api } from './api.ts'

export type PushStatus = 'checking' | 'unsupported' | 'off' | 'blocked' | 'on'

const supported =
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

let status: PushStatus = supported ? 'checking' : 'unsupported'
const listeners = new Set<() => void>()

function set(next: PushStatus) {
  if (next === status) return
  status = next
  for (const listener of listeners) listener()
}

export function subscribePush(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPushStatus(): PushStatus {
  return status
}

/** iPhones only allow notifications for sites added to the Home Screen. */
export const needsHomeScreen =
  !supported &&
  /iPad|iPhone|iPod/.test(navigator.userAgent) &&
  !window.matchMedia('(display-mode: standalone)').matches

export function registerWorker() {
  if (!supported) return
  navigator.serviceWorker.register('/sw.js').catch((error) => {
    console.warn('Service worker registration failed:', error)
    set('unsupported')
  })
  // A tapped notification can ask for a view. The one about a message asks for the conversation.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.view === 'chat') window.location.hash = 'chat'
  })
}

/** Takes down the notifications about a request that are still up, once the app has shown what they say. */
export async function clearNotifications(tag: string) {
  if (!supported) return
  try {
    const registration = await navigator.serviceWorker.ready
    for (const notification of await registration.getNotifications({ tag })) notification.close()
  } catch {
    // Not every browser lets a page go through its own notifications. They go when they're tapped.
  }
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replaceAll('-', '+').replaceAll('_', '/')
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey
  if (!current) return false
  const bytes = new Uint8Array(current)
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i])
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.getSubscription()
}

/**
 * Run when someone is signed in. If this browser already has a subscription,
 * it's pointed at them, since they may not be who used this browser last.
 */
export async function syncPush(key: string) {
  if (!supported) return
  if (Notification.permission === 'denied') return set('blocked')
  if (Notification.permission !== 'granted') return set('off')
  try {
    const subscription = await currentSubscription()
    if (!subscription || !sameKey(subscription, keyBytes(key))) return set('off')
    await api('PUT', '/api/push', subscription.toJSON())
    set('on')
  } catch {
    set('off')
  }
}

/** The browser has the notification API but couldn't set a subscription up. */
export class PushUnavailable extends Error {}

/** Has to be called from a tap. Browsers only show the permission prompt then. */
export async function enablePush(key: string) {
  if (!supported) return

  const bytes = keyBytes(key)
  let subscription: PushSubscription | null
  try {
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return set(permission === 'denied' ? 'blocked' : 'off')

    const registration = await navigator.serviceWorker.ready
    subscription = await registration.pushManager.getSubscription()
    if (subscription && !sameKey(subscription, bytes)) {
      // Left over from a server with different keys. It can't be reused.
      await subscription.unsubscribe()
      subscription = null
    }
    subscription ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: bytes,
    })
  } catch {
    // Some browsers have no push service behind the API (embedded ones, or
    // ones with it switched off), and only say so at this point.
    throw new PushUnavailable()
  }
  await api('PUT', '/api/push', subscription.toJSON())
  set('on')
}

export async function disablePush() {
  if (!supported) return
  const subscription = await currentSubscription()
  if (subscription) {
    await api('DELETE', '/api/push', { endpoint: subscription.endpoint }).catch(() => {})
    await subscription.unsubscribe()
  }
  set('off')
}

/** On sign-out: stop sending this browser the account's notifications. */
export async function releasePush() {
  if (!supported || status !== 'on') return
  const subscription = await currentSubscription().catch(() => null)
  if (subscription) {
    await api('DELETE', '/api/push', { endpoint: subscription.endpoint }).catch(() => {})
  }
  set('off')
}
