import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { loadConfig } from './config.ts'

const defaults = { port: 5173, host: '127.0.0.1' }

test('with nothing set, everything has a workable default', () => {
  const config = loadConfig({}, defaults)
  assert.equal(config.port, 5173)
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.dbPath, path.join('data', 'swipeshare.db'))
  assert.deepEqual(config.emailDomains, ['umd.edu', 'terpmail.umd.edu'])
  assert.equal(config.appUrl, null)
  assert.equal(config.smtpUrl, null)
  assert.equal(config.clientIpHeader, null)
  assert.equal(config.google, null)
})

test('settings override the defaults', () => {
  const config = loadConfig(
    {
      PORT: '8080',
      HOST: '0.0.0.0',
      APP_URL: 'https://swipeshare.example/some/path',
      EMAIL_DOMAINS: ' UMD.edu , terpmail.umd.edu,, ',
      SMTP_URL: 'smtps://user:pass@smtp.example.com',
      TRUST_PROXY: '1',
    },
    defaults,
  )
  assert.equal(config.port, 8080)
  assert.equal(config.host, '0.0.0.0')
  // Only the origin matters; a pasted path is dropped.
  assert.equal(config.appUrl, 'https://swipeshare.example')
  assert.deepEqual(config.emailDomains, ['umd.edu', 'terpmail.umd.edu'])
  assert.equal(config.smtpUrl, 'smtps://user:pass@smtp.example.com')
  assert.equal(config.clientIpHeader, 'x-forwarded-for')
})

test('behind a proxy, TRUST_PROXY names the header that carries the visitor’s address', () => {
  const header = (value: string) => loadConfig({ TRUST_PROXY: value }, defaults).clientIpHeader

  // Node hands over header names in lower case, so that's how the setting is kept.
  assert.equal(header('Fly-Client-IP'), 'fly-client-ip')
  assert.equal(header(' X-Real-IP '), 'x-real-ip')
  // The short form, for a proxy that fills in the usual header.
  assert.equal(header('1'), 'x-forwarded-for')
  assert.equal(header(''), null)
})

test('Google sign-in needs both halves of its credentials', () => {
  const google = (env: NodeJS.ProcessEnv) => loadConfig(env, defaults).google

  assert.deepEqual(google({ GOOGLE_CLIENT_ID: ' id-123 ', GOOGLE_CLIENT_SECRET: ' shh ' }), {
    clientId: 'id-123',
    clientSecret: 'shh',
  })
  assert.equal(google({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }), null)

  // One without the other is a mistake, and falling back to emailed codes would hide it.
  assert.throws(() => google({ GOOGLE_CLIENT_ID: 'id-123' }), /GOOGLE_CLIENT_SECRET is missing/)
  assert.throws(() => google({ GOOGLE_CLIENT_SECRET: 'shh' }), /GOOGLE_CLIENT_ID is missing/)
})

test('the contact given to push services is always one they accept', () => {
  const subject = (env: NodeJS.ProcessEnv) => loadConfig(env, defaults).vapidSubject

  assert.equal(subject({ APP_URL: 'https://swipeshare.example' }), 'https://swipeshare.example')
  assert.equal(subject({ VAPID_SUBJECT: 'mailto:me@umd.edu' }), 'mailto:me@umd.edu')

  // A local address is no use to them, so fall back to the project's page.
  for (const env of [{}, { APP_URL: 'http://localhost:3000' }, { APP_URL: 'https://localhost' }]) {
    const fallback = new URL(subject(env))
    assert.equal(fallback.protocol, 'https:')
    assert.notEqual(fallback.hostname, 'localhost')
  }
})
