import { generateVAPIDKeys, sendNotification } from 'web-push'
import type { Db } from './db.ts'
import { getMeta, setMeta } from './db.ts'
import type { Notice } from './matching.ts'

export type PushTarget = {
  endpoint: string
  p256dh: string
  auth: string
}

export type Push = {
  /** VAPID public key. Browsers need it to subscribe. */
  publicKey: string
  subscribe(userId: string, target: PushTarget, now: number): void
  unsubscribe(userId: string, endpoint: string): void
  send(notice: Notice): Promise<void>
}

// The server makes a request to whatever endpoint a browser hands it, so only
// real push services are accepted.
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
]

export function parsePushTarget(input: Record<string, unknown>): PushTarget | null {
  const keys = input.keys
  if (typeof input.endpoint !== 'string' || typeof keys !== 'object' || keys === null) return null
  const { p256dh, auth } = keys as Record<string, unknown>
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return null
  if (input.endpoint.length > 1000 || p256dh.length > 200 || auth.length > 100) return null

  let url: URL
  try {
    url = new URL(input.endpoint)
  } catch {
    return null
  }
  const known = PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
  if (url.protocol !== 'https:' || !known) return null

  return { endpoint: input.endpoint, p256dh, auth }
}

/** Hands one encrypted message to a push service. web-push's sendNotification, or a stand-in. */
export type Deliver = typeof sendNotification

export function createPush(db: Db, subject: string, deliver: Deliver = sendNotification): Push {
  let publicKey = getMeta(db, 'vapid_public')
  let privateKey = getMeta(db, 'vapid_private')
  if (!publicKey || !privateKey) {
    // First run. The keys have to stay the same or existing subscriptions stop working.
    const keys = generateVAPIDKeys()
    publicKey = keys.publicKey
    privateKey = keys.privateKey
    setMeta(db, 'vapid_public', publicKey)
    setMeta(db, 'vapid_private', privateKey)
  }
  const vapidDetails = { subject, publicKey, privateKey }

  const forUser = db.prepare(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
  )
  const remove = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?')
  const removeOwn = db.prepare(
    'DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?',
  )
  // A phone belongs to whoever signed in on it last.
  const upsert = db.prepare(
    `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth`,
  )

  return {
    publicKey,

    subscribe(userId, target, now) {
      upsert.run(target.endpoint, userId, target.p256dh, target.auth, now)
    },

    unsubscribe(userId, endpoint) {
      removeOwn.run(endpoint, userId)
    },

    async send(notice) {
      const targets = forUser.all(notice.userId) as PushTarget[]
      const payload = JSON.stringify({
        title: notice.title,
        body: notice.body,
        tag: notice.tag,
        view: notice.view,
      })
      await Promise.all(
        targets.map(async (target) => {
          try {
            await deliver(
              { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
              payload,
              { vapidDetails, TTL: Math.ceil(notice.ttl / 1000), urgency: 'high' },
            )
          } catch (error) {
            const status = (error as { statusCode?: number }).statusCode
            if (status === 404 || status === 410) {
              // The browser dropped the subscription.
              remove.run(target.endpoint)
            } else {
              console.warn(`Push to ${new URL(target.endpoint).hostname} failed:`, status ?? error)
            }
          }
        }),
      )
    },
  }
}
