import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { generateRequestDetails } from 'web-push'
import { findOrCreateUser } from './auth.ts'
import type { Db } from './db.ts'
import { openDb } from './db.ts'
import type { Deliver } from './push.ts'
import { createPush, parsePushTarget } from './push.ts'

const keys = { p256dh: 'BPublicKey', auth: 'authsecret' }
const SUBJECT = 'mailto:test@example.com'
const delivered = { statusCode: 201, body: '', headers: {} }

function addUser(db: Db, name: string) {
  const address = `${name}@umd.edu`
  return findOrCreateUser(db, { account: address, address }, 1)
}

function endpoints(db: Db): unknown[] {
  return db
    .prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint')
    .all()
    .map((row) => row.endpoint)
}

/** A browser's half of a push subscription: the keys that can read what's sent to it. */
function browser(endpoint: string) {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16)
  return {
    target: {
      endpoint,
      p256dh: ecdh.getPublicKey('base64url'),
      auth: auth.toString('base64url'),
    },
    /** Decrypts a push message the way a browser does (RFC 8291, aes128gcm). */
    read(message: Buffer): string {
      const salt = message.subarray(0, 16)
      const keyLength = message[20]
      const serverKey = message.subarray(21, 21 + keyLength)
      const sealed = message.subarray(21 + keyLength)

      const shared = ecdh.computeSecret(serverKey)
      const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), serverKey])
      const secret = Buffer.from(hkdfSync('sha256', shared, auth, info, 32))
      const key = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16))
      const nonce = Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12))

      const decipher = createDecipheriv('aes-128-gcm', key, nonce)
      decipher.setAuthTag(sealed.subarray(sealed.length - 16))
      const plain = Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - 16)),
        decipher.final(),
      ])
      // The text is followed by a 0x02 marker and optional padding.
      return plain.subarray(0, plain.lastIndexOf(2)).toString('utf8')
    },
  }
}

test('accepts endpoints at the browser push services', () => {
  const urls = [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=abc',
  ]
  for (const endpoint of urls) {
    assert.deepEqual(parsePushTarget({ endpoint, keys }), { endpoint, ...keys }, endpoint)
  }
})

test('refuses endpoints anywhere else', () => {
  const urls = [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://localhost/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://fcm.googleapis.com.evil.example/abc',
    'https://evilfcm.googleapis.com.example/abc',
    'https://notfcm.googleapis.com@evil.example/abc',
    'not a url',
  ]
  for (const endpoint of urls) {
    assert.equal(parsePushTarget({ endpoint, keys }), null, endpoint)
  }
})

test('refuses subscriptions with missing or oversized parts', () => {
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc'
  assert.equal(parsePushTarget({ endpoint }), null)
  assert.equal(parsePushTarget({ endpoint, keys: { p256dh: 'x' } }), null)
  assert.equal(parsePushTarget({ keys }), null)
  assert.equal(parsePushTarget({ endpoint, keys: { ...keys, auth: 'x'.repeat(500) } }), null)
})

test('the signing keys are made once and then kept', () => {
  const db = openDb(':memory:')
  const first = createPush(db, SUBJECT)
  const second = createPush(db, SUBJECT)
  assert.ok(first.publicKey.length > 80)
  assert.equal(first.publicKey, second.publicKey)
})

test('a phone belongs to whoever subscribed on it last', () => {
  const db = openDb(':memory:')
  const push = createPush(db, SUBJECT)
  const ada = addUser(db, 'ada')
  const ben = addUser(db, 'ben')
  const target = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys }
  const owners = () =>
    db
      .prepare('SELECT user_id FROM push_subscriptions')
      .all()
      .map((row) => row.user_id)

  push.subscribe(ada.id, target, 1)
  push.subscribe(ben.id, target, 2)
  assert.deepEqual(owners(), [ben.id])

  // Someone else can't remove it.
  push.unsubscribe(ada.id, target.endpoint)
  assert.deepEqual(owners(), [ben.id])

  push.unsubscribe(ben.id, target.endpoint)
  assert.deepEqual(owners(), [])
})

test('a notice goes to every device the person has, and nobody else’s', async () => {
  const db = openDb(':memory:')
  const sent: Parameters<Deliver>[] = []
  const push = createPush(db, SUBJECT, async (...args) => {
    sent.push(args)
    return delivered
  })
  const ada = addUser(db, 'ada')
  const ben = addUser(db, 'ben')
  push.subscribe(ada.id, { endpoint: 'https://fcm.googleapis.com/fcm/send/ada-phone', ...keys }, 1)
  push.subscribe(ada.id, { endpoint: 'https://web.push.apple.com/ada-laptop', ...keys }, 1)
  push.subscribe(ben.id, { endpoint: 'https://fcm.googleapis.com/fcm/send/ben-phone', ...keys }, 1)

  await push.send({
    userId: ada.id,
    title: 'Ben is swiping you in',
    body: 'Meet at South Campus.',
    tag: 'request-1',
    ttl: 90_500,
  })

  assert.deepEqual(sent.map(([subscription]) => subscription.endpoint).sort(), [
    'https://fcm.googleapis.com/fcm/send/ada-phone',
    'https://web.push.apple.com/ada-laptop',
  ])
  const [, payload, options] = sent[0]
  assert.deepEqual(JSON.parse(String(payload)), {
    title: 'Ben is swiping you in',
    body: 'Meet at South Campus.',
    tag: 'request-1',
  })
  // Not worth delivering late: the push service drops it after this many seconds.
  assert.equal(options?.TTL, 91)
  assert.equal(options?.urgency, 'high')
})

test('a notice about a message says to open the conversation', async () => {
  const db = openDb(':memory:')
  const sent: Parameters<Deliver>[] = []
  const push = createPush(db, SUBJECT, async (...args) => {
    sent.push(args)
    return delivered
  })
  const ada = addUser(db, 'ada')
  push.subscribe(ada.id, { endpoint: 'https://fcm.googleapis.com/fcm/send/ada-phone', ...keys }, 1)

  await push.send({
    userId: ada.id,
    title: 'Message from Ben',
    body: 'On my way',
    tag: 'request-1',
    ttl: 60_000,
    view: 'chat',
  })

  assert.deepEqual(JSON.parse(String(sent[0][1])), {
    title: 'Message from Ben',
    body: 'On my way',
    tag: 'request-1',
    view: 'chat',
  })
})

test('a subscription the browser dropped is forgotten; a passing failure is not', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const db = openDb(':memory:')
  const gone = 'https://fcm.googleapis.com/fcm/send/uninstalled'
  const flaky = 'https://fcm.googleapis.com/fcm/send/no-signal'
  const fine = 'https://fcm.googleapis.com/fcm/send/fine'
  const push = createPush(db, SUBJECT, async (subscription) => {
    if (subscription.endpoint === gone) throw Object.assign(new Error('Gone'), { statusCode: 410 })
    if (subscription.endpoint === flaky) throw new Error('socket hang up')
    return delivered
  })
  const ada = addUser(db, 'ada')
  for (const endpoint of [gone, flaky, fine]) push.subscribe(ada.id, { endpoint, ...keys }, 1)

  // One bad phone doesn't stop the others, and nothing is thrown at the caller.
  await push.send({ userId: ada.id, title: 'Hi', body: '', tag: 'r', ttl: 1000 })

  assert.deepEqual(endpoints(db), [fine, flaky].sort())
  assert.equal(warn.mock.callCount(), 1)
})

test('what is sent can be read with that browser’s keys, and not without them', async () => {
  const db = openDb(':memory:')
  let request: Parameters<Deliver> | undefined
  const push = createPush(db, SUBJECT, async (...args) => {
    request = args
    return delivered
  })
  const ada = addUser(db, 'ada')
  const phone = browser('https://fcm.googleapis.com/fcm/send/ada-phone')
  push.subscribe(ada.id, phone.target, 1)

  await push.send({
    userId: ada.id,
    title: 'Ben needs a swipe at 251 North',
    body: 'Open SwipeShare to swipe them in.',
    tag: 'request-2',
    ttl: 15 * 60_000,
  })
  assert.ok(request)

  // Build the real request the way web-push would, without sending it.
  const [subscription, payload, options] = request
  const details = generateRequestDetails(subscription, String(payload), options)

  assert.equal(details.endpoint, 'https://fcm.googleapis.com/fcm/send/ada-phone')
  assert.equal(details.headers['Content-Encoding'], 'aes128gcm')
  assert.equal(String(details.headers.TTL), '900')
  assert.equal(details.headers.Urgency, 'high')

  // Signed as this server, addressed to that push service.
  const authorization = /^vapid t=([^,]+), k=(.+)$/.exec(details.headers.Authorization)
  assert.ok(authorization)
  assert.equal(authorization[2], push.publicKey)
  const claims = JSON.parse(Buffer.from(authorization[1].split('.')[1], 'base64url').toString())
  assert.equal(claims.aud, 'https://fcm.googleapis.com')
  assert.equal(claims.sub, SUBJECT)

  assert.ok(details.body)
  assert.doesNotMatch(details.body.toString('latin1'), /swipe/i)
  assert.deepEqual(JSON.parse(phone.read(details.body)), {
    title: 'Ben needs a swipe at 251 North',
    body: 'Open SwipeShare to swipe them in.',
    tag: 'request-2',
  })
  const stranger = browser('https://fcm.googleapis.com/fcm/send/someone-else')
  assert.throws(() => stranger.read(details.body!))
})
