import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import type { AppState, HallStatus, Session, User } from '../shared/api.ts'
import { CODE_RESEND_GAP } from '../shared/rules.ts'
import { createApp } from './app.ts'
import type { Config } from './config.ts'
import { openDb } from './db.ts'
import type { Notice } from './matching.ts'

const baseConfig: Config = {
  port: 0,
  host: '127.0.0.1',
  dbPath: ':memory:',
  emailDomains: ['umd.edu', 'terpmail.umd.edu'],
  appUrl: null,
  smtpUrl: null,
  mailFrom: 'SwipeShare <test@example.com>',
  vapidSubject: 'mailto:test@example.com',
  clientIpHeader: null,
}

type Reply<T> = { status: number; body: T & { error?: string } }

/** A running API with a mailbox and a push log to look into. Shut down when the test ends. */
async function start(t: TestContext, overrides: Partial<Config> = {}) {
  let now = 1_800_000_000_000
  const db = openDb(':memory:')
  const inbox = new Map<string, string>()
  const pushed: Notice[] = []
  const streams: AbortController[] = []
  const app = createApp({
    db,
    config: { ...baseConfig, ...overrides },
    now: () => now,
    mailer: {
      async sendCode(to, code) {
        inbox.set(to, code)
      },
    },
    push: {
      publicKey: 'test-public-key',
      subscribe() {},
      unsubscribe() {},
      async send(notice) {
        pushed.push(notice)
      },
    },
  })
  const server = createServer((req, res) => {
    void app.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  // Runs whether the test passed or not, so a failure can't leave the server up.
  t.after(async () => {
    for (const stream of streams) stream.abort()
    app.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })

  /** A browser, more or less: remembers its cookie between calls. */
  function client() {
    let cookie = ''
    let setCookie = ''
    return {
      get cookie() {
        return cookie
      },
      /** The last Set-Cookie header the server sent, attributes and all. */
      get setCookie() {
        return setCookie
      },
      async call<T = Record<string, unknown>>(
        method: string,
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
      ): Promise<Reply<T>> {
        const res = await fetch(base + path, {
          method,
          headers: {
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(cookie ? { Cookie: cookie } : {}),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        const header = res.headers.get('set-cookie')
        if (header) {
          setCookie = header
          cookie = header.split(';')[0]
        }
        return { status: res.status, body: (await res.json()) as T & { error?: string } }
      },
    }
  }

  async function signIn(email: string, name: string) {
    const browser = client()
    await browser.call('POST', '/api/auth/code', { email })
    const reply = await browser.call('POST', '/api/auth/verify', { email, code: inbox.get(email) })
    assert.equal(reply.status, 200)
    await browser.call('PATCH', '/api/me', { name })
    return browser
  }

  /** Opens the live stream the way the app does and reads what arrives. */
  async function listen(cookie: string) {
    const abort = new AbortController()
    streams.push(abort)
    const res = await fetch(`${base}/api/events`, { headers: { Cookie: cookie }, signal: abort.signal })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    async function next(): Promise<{ event: string; data: unknown }> {
      for (;;) {
        const end = buffer.indexOf('\n\n')
        if (end !== -1) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const event = /^event: (.*)$/m.exec(block)?.[1]
          const data = /^data: (.*)$/m.exec(block)?.[1]
          if (event && data) return { event, data: JSON.parse(data) }
          continue
        }
        const chunk = await reader.read()
        if (chunk.done) throw new Error('The stream ended')
        buffer += decoder.decode(chunk.value, { stream: true })
      }
    }

    return {
      /** The next event of this type that passes the check. Gives up after two seconds. */
      async until<T>(type: string, check: (data: T) => boolean): Promise<T> {
        let timer: NodeJS.Timeout | undefined
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`No matching "${type}" event arrived`)), 2000)
        })
        try {
          for (;;) {
            const { event, data } = await Promise.race([next(), deadline])
            if (event === type && check(data as T)) return data as T
          }
        } finally {
          clearTimeout(timer)
        }
      },
    }
  }

  return {
    client,
    signIn,
    listen,
    inbox,
    pushed,
    app,
    wait(ms: number) {
      now += ms
    },
  }
}

test('signing in takes a school email and the code sent to it', async (t) => {
  const api = await start(t)
  const browser = api.client()

  const before = await browser.call<Session>('GET', '/api/session')
  assert.equal(before.body.user, null)
  assert.equal(before.body.pushKey, 'test-public-key')

  const sent = await browser.call('POST', '/api/auth/code', { email: 'Testudo@terpmail.umd.edu' })
  assert.equal(sent.status, 200)
  const code = api.inbox.get('testudo@terpmail.umd.edu')
  assert.match(code ?? '', /^\d{6}$/)
  // The code never comes back over the API. It only goes to the inbox.
  assert.doesNotMatch(JSON.stringify(sent.body), /\d{6}/)

  const verified = await browser.call<{ user: User }>('POST', '/api/auth/verify', {
    email: 'testudo@terpmail.umd.edu',
    code,
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.body.user.email, 'testudo@terpmail.umd.edu')
  assert.match(browser.cookie, /^swipeshare_session=.{20,}/)

  const after = await browser.call<Session>('GET', '/api/session')
  assert.equal(after.body.user?.email, 'testudo@terpmail.umd.edu')
})

test('the session cookie is kept away from scripts and other sites', async (t) => {
  const api = await start(t)
  const browser = await api.signIn('ada@umd.edu', 'Ada')
  assert.match(browser.setCookie, /; HttpOnly/)
  assert.match(browser.setCookie, /; SameSite=Lax/)
  assert.match(browser.setCookie, /; Path=\//)
  // Plain http in development, so no Secure flag here.
  assert.doesNotMatch(browser.setCookie, /Secure/)
})

test('the session cookie is HTTPS-only when the app is served over HTTPS', async (t) => {
  const api = await start(t, { appUrl: 'https://swipeshare.example' })
  const browser = await api.signIn('ada@umd.edu', 'Ada')
  assert.match(browser.setCookie, /; Secure/)
})

test('a wrong code is refused', async (t) => {
  const api = await start(t)
  const browser = api.client()
  await browser.call('POST', '/api/auth/code', { email: 'testudo@umd.edu' })
  const code = api.inbox.get('testudo@umd.edu')!
  const wrong = code === '123456' ? '654321' : '123456'

  const reply = await browser.call('POST', '/api/auth/verify', {
    email: 'testudo@umd.edu',
    code: wrong,
  })

  assert.equal(reply.status, 400)
  assert.equal(reply.body.error, 'wrong_code')
  assert.equal(browser.cookie, '')
})

test('emails from anywhere else are turned away', async (t) => {
  const api = await start(t)
  const reply = await api.client().call('POST', '/api/auth/code', { email: 'someone@gmail.com' })
  assert.equal(reply.status, 400)
  assert.equal(reply.body.error, 'bad_email')
  assert.equal(api.inbox.size, 0)
})

test('one address can only be sent so many codes', async (t) => {
  const api = await start(t)
  const browser = api.client()
  const statuses: number[] = []
  for (let i = 0; i < 6; i++) {
    const reply = await browser.call('POST', '/api/auth/code', { email: 'testudo@umd.edu' })
    statuses.push(reply.status)
    api.wait(CODE_RESEND_GAP)
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429])
})

test('behind a proxy, sign-in attempts are counted against the address the proxy reports', async (t) => {
  const api = await start(t, { clientIpHeader: 'fly-client-ip' })
  const attempt = (headers: Record<string, string>) =>
    api.client().call('POST', '/api/auth/verify', { email: 'testudo@umd.edu', code: '000000' }, headers)

  // One visitor, claiming to be someone new each time in a header the proxy doesn't vouch for.
  const statuses: number[] = []
  for (let i = 0; i < 31; i++) {
    const reply = await attempt({ 'Fly-Client-IP': '203.0.113.7', 'X-Forwarded-For': `198.51.100.${i}` })
    statuses.push(reply.status)
  }
  assert.deepEqual(statuses, [...Array<number>(30).fill(400), 429])

  // Someone else isn't held back by them.
  const other = await attempt({ 'Fly-Client-IP': '203.0.113.8' })
  assert.equal(other.status, 400)
})

test('with no proxy, sending those headers doesn’t get around the limit', async (t) => {
  const api = await start(t)
  const statuses: number[] = []
  for (let i = 0; i < 31; i++) {
    const reply = await api
      .client()
      .call(
        'POST',
        '/api/auth/verify',
        { email: 'testudo@umd.edu', code: '000000' },
        { 'Fly-Client-IP': `203.0.113.${i}`, 'X-Forwarded-For': `198.51.100.${i}` },
      )
    statuses.push(reply.status)
  }
  assert.deepEqual(statuses, [...Array<number>(30).fill(400), 429])
})

test('everything past sign-in needs a session', async (t) => {
  const api = await start(t)
  const browser = api.client()
  const calls: [string, string, unknown?][] = [
    ['GET', '/api/state'],
    ['GET', '/api/events'],
    ['POST', '/api/requests', { hallId: 'south' }],
    ['PUT', '/api/checkin', { hallId: 'south' }],
    ['POST', '/api/requests/abc/accept'],
    ['PATCH', '/api/me', { name: 'Mallory' }],
  ]
  for (const [method, path, body] of calls) {
    const reply = await browser.call(method, path, body)
    assert.equal(reply.status, 401, `${method} ${path}`)
    assert.equal(reply.body.error, 'unauthorized')
  }
})

test('requests from another site are refused', async (t) => {
  const api = await start(t)
  const browser = await api.signIn('ada@umd.edu', 'Ada')

  const crossSite = await browser.call('POST', '/api/requests', { hallId: 'south' }, {
    Origin: 'https://evil.example',
  })
  assert.equal(crossSite.status, 403)

  const fetchMetadata = await browser.call('POST', '/api/requests', { hallId: 'south' }, {
    'Sec-Fetch-Site': 'cross-site',
  })
  assert.equal(fetchMetadata.status, 403)

  // Neither attempt created anything.
  const state = await browser.call<AppState>('GET', '/api/state')
  assert.equal(state.body.engagement, null)
})

test('a first name is needed before asking or offering', async (t) => {
  const api = await start(t)
  const browser = api.client()
  await browser.call('POST', '/api/auth/code', { email: 'ada@umd.edu' })
  await browser.call('POST', '/api/auth/verify', {
    email: 'ada@umd.edu',
    code: api.inbox.get('ada@umd.edu'),
  })

  const request = await browser.call('POST', '/api/requests', { hallId: 'south' })
  assert.equal(request.status, 400)
  assert.equal(request.body.error, 'bad_name')

  const bad = await browser.call('PATCH', '/api/me', { name: '<script>' })
  assert.equal(bad.status, 400)

  const named = await browser.call<{ user: User }>('PATCH', '/api/me', { name: ' Ada ' })
  assert.equal(named.body.user.name, 'Ada')
  assert.equal((await browser.call('POST', '/api/requests', { hallId: 'south' })).status, 200)
})

test('a swipe from request to done', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@terpmail.umd.edu', 'Ben')

  const checkedIn = await ben.call<{ state: AppState }>('PUT', '/api/checkin', { hallId: 'south' })
  assert.equal(checkedIn.body.state.checkin?.hallId, 'south')

  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  assert.equal(asked.status, 200)
  const id = asked.body.state.engagement!.id
  assert.deepEqual(
    api.pushed.map((n) => [n.title, n.tag]),
    [['Ada needs a swipe at South Campus', id]],
  )

  const accepted = await ben.call<{ state: AppState }>('POST', `/api/requests/${id}/accept`)
  assert.equal(accepted.body.state.engagement?.partner?.name, 'Ada')
  assert.equal(api.pushed.at(-1)?.title, 'Ben is swiping you in')

  await ada.call('PUT', `/api/requests/${id}/note`, { note: 'red backpack' })
  await ben.call('POST', `/api/requests/${id}/done`)
  const finished = await ada.call<{ state: AppState }>('POST', `/api/requests/${id}/done`)
  assert.equal(finished.body.state.engagement?.status, 'completed')

  const benState = await ben.call<AppState>('GET', '/api/state')
  assert.equal(benState.body.engagement?.status, 'completed')
  assert.equal(benState.body.engagement?.partner?.note, 'red backpack')
  assert.equal(benState.body.me.given, 1)

  await ben.call('POST', `/api/requests/${id}/dismiss`)
  assert.equal((await ben.call<AppState>('GET', '/api/state')).body.engagement, null)
})

test('losing the race to accept is reported as taken', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  const cy = await api.signIn('cy@umd.edu', 'Cy')
  await ben.call('PUT', '/api/checkin', { hallId: '251' })
  await cy.call('PUT', '/api/checkin', { hallId: '251' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: '251' })
  const id = asked.body.state.engagement!.id

  const [first, second] = await Promise.all([
    ben.call('POST', `/api/requests/${id}/accept`),
    cy.call('POST', `/api/requests/${id}/accept`),
  ])

  assert.deepEqual([first.status, second.status].sort(), [200, 409])
  const loser = first.status === 409 ? first : second
  assert.equal(loser.body.error, 'taken')
})

test('a donor’s open stream hears about a new request right away', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'yahentamitsi' })
  const stream = await api.listen(ben.cookie)

  // Connecting sends the current state first.
  const initial = await stream.until<AppState>('state', () => true)
  assert.deepEqual(initial.waiting, [])

  await ada.call('POST', '/api/requests', { hallId: 'yahentamitsi' })

  const halls = await stream.until<HallStatus[]>('halls', (list) =>
    list.some((hall) => hall.waiting > 0),
  )
  assert.deepEqual(
    halls.find((hall) => hall.id === 'yahentamitsi'),
    { id: 'yahentamitsi', donors: 1, waiting: 1 },
  )
  const updated = await stream.until<AppState>('state', (state) => state.waiting.length > 0)
  assert.equal(updated.waiting[0].name, 'Ada')
})

test('the requester’s stream hears when a donor accepts', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  const stream = await api.listen(ada.cookie)

  await ben.call('POST', `/api/requests/${asked.body.state.engagement!.id}/accept`)

  const matched = await stream.until<AppState>(
    'state',
    (state) => state.engagement?.status === 'matched',
  )
  assert.equal(matched.engagement?.partner?.name, 'Ben')
})

test('time running out reaches open streams too', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  await ada.call('POST', '/api/requests', { hallId: 'south' })
  const stream = await api.listen(ada.cookie)

  api.wait(60 * 60_000)
  api.app.sweep()

  const lapsed = await stream.until<AppState>(
    'state',
    (state) => state.engagement?.status === 'expired',
  )
  assert.equal(lapsed.engagement?.endedBy, 'timeout')
  assert.equal(api.pushed.at(-1)?.title, 'No one picked up your request')
})

test('signing out ends the session on the server, not just in the browser', async (t) => {
  const api = await start(t)
  const browser = await api.signIn('ada@umd.edu', 'Ada')
  const stolen = browser.cookie
  assert.equal((await browser.call('GET', '/api/state')).status, 200)

  await browser.call('POST', '/api/auth/sign-out')

  assert.match(browser.setCookie, /Max-Age=0/)
  assert.equal((await browser.call('GET', '/api/state')).status, 401)
  // A copy of the old cookie is no good either.
  const replay = await api.client().call('GET', '/api/state', undefined, { Cookie: stolen })
  assert.equal(replay.status, 401)
})

test('deleting an account frees the other person and forgets the user', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  await ben.call('POST', `/api/requests/${asked.body.state.engagement!.id}/accept`)
  const stolen = ben.cookie

  const deleted = await ben.call('DELETE', '/api/me')
  assert.equal(deleted.status, 200)

  const replay = await api.client().call('GET', '/api/state', undefined, { Cookie: stolen })
  assert.equal(replay.status, 401)
  const adaState = await ada.call<AppState>('GET', '/api/state')
  assert.equal(adaState.body.engagement?.status, 'open')
  assert.equal(api.pushed.at(-1)?.title, 'Ben had to back out')

  // Signing in again starts from nothing.
  api.wait(CODE_RESEND_GAP)
  const again = await api.signIn('ben@umd.edu', 'Benny')
  const fresh = await again.call<AppState>('GET', '/api/state')
  assert.equal(fresh.body.me.name, 'Benny')
  assert.equal(fresh.body.checkin, null)
})

test('push subscriptions have to point at a real push service', async (t) => {
  const api = await start(t)
  const browser = await api.signIn('ada@umd.edu', 'Ada')
  const keys = { p256dh: 'BPublicKey', auth: 'authsecret' }

  const internal = await browser.call('PUT', '/api/push', {
    endpoint: 'https://internal.example/hook',
    keys,
  })
  assert.equal(internal.status, 400)

  const real = await browser.call('PUT', '/api/push', {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
    keys,
  })
  assert.equal(real.status, 200)
})

test('bodies have to be small JSON objects', async (t) => {
  const api = await start(t)
  const browser = await api.signIn('ada@umd.edu', 'Ada')

  const huge = await browser.call('PUT', '/api/checkin', {
    hallId: 'south',
    pad: 'x'.repeat(20_000),
  })
  assert.equal(huge.status, 413)

  const array = await browser.call('PUT', '/api/checkin', ['south'])
  assert.equal(array.status, 400)

  const unknown = await browser.call('GET', '/api/nope')
  assert.equal(unknown.status, 404)
})
