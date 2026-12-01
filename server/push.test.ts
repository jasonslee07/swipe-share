import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findOrCreateUser } from './auth.ts'
import { openDb } from './db.ts'
import { createPush, parsePushTarget } from './push.ts'

const keys = { p256dh: 'BPublicKey', auth: 'authsecret' }

test('accepts endpoints at the browser push services', () => {
  const endpoints = [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-by3p.notify.windows.com/w/?token=abc',
  ]
  for (const endpoint of endpoints) {
    assert.deepEqual(parsePushTarget({ endpoint, keys }), { endpoint, ...keys }, endpoint)
  }
})

test('refuses endpoints anywhere else', () => {
  const endpoints = [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://localhost/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://fcm.googleapis.com.evil.example/abc',
    'https://evilfcm.googleapis.com.example/abc',
    'https://notfcm.googleapis.com@evil.example/abc',
    'not a url',
  ]
  for (const endpoint of endpoints) {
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
  const first = createPush(db, 'mailto:test@example.com')
  const second = createPush(db, 'mailto:test@example.com')
  assert.ok(first.publicKey.length > 80)
  assert.equal(first.publicKey, second.publicKey)
})

test('a phone belongs to whoever subscribed on it last', () => {
  const db = openDb(':memory:')
  const push = createPush(db, 'mailto:test@example.com')
  const ada = findOrCreateUser(db, { account: 'ada@umd.edu', address: 'ada@umd.edu' }, 1)
  const ben = findOrCreateUser(db, { account: 'ben@umd.edu', address: 'ben@umd.edu' }, 1)
  const target = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', ...keys }
  const owners = () =>
    db.prepare('SELECT user_id FROM push_subscriptions').all().map((row) => row.user_id)

  push.subscribe(ada.id, target, 1)
  push.subscribe(ben.id, target, 2)
  assert.deepEqual(owners(), [ben.id])

  // Someone else can't remove it.
  push.unsubscribe(ada.id, target.endpoint)
  assert.deepEqual(owners(), [ben.id])

  push.unsubscribe(ben.id, target.endpoint)
  assert.deepEqual(owners(), [])
})
