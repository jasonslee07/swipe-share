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
import { createGoogleSignIn } from './google.ts'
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
  google: null,
}

const GOOGLE_CLIENT = 'test-client.apps.googleusercontent.com'

/** What Google says about a school account, for the sign-in that began with a redirect to `location`. */
function googleAccount(location: string, overrides: Record<string, unknown> = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: GOOGLE_CLIENT,
    exp: 1_800_000_000 + 3600,
    nonce: new URL(location).searchParams.get('nonce'),
    email: 'testudo@terpmail.umd.edu',
    email_verified: true,
    hd: 'terpmail.umd.edu',
    ...overrides,
  }
}

type Reply<T> = { status: number; body: T & { error?: string } }

/** A running API with a mailbox and a push log to look into. Shut down when the test ends. */
async function start(
  t: TestContext,
  overrides: Partial<Config> = {},
  /** `google` signs people in through a stand-in for Google instead of emailed codes. */
  options: { google?: boolean } = {},
) {
  let now = 1_800_000_000_000
  const db = openDb(':memory:')
  const config = { ...baseConfig, ...overrides }
  const inbox = new Map<string, string>()
  const pushed: Notice[] = []
  const streams: AbortController[] = []

  // The account Google's token endpoint reports the next time it's asked, and how often it was.
  let googleAnswer: Record<string, unknown> | null = null
  let googleAsked = 0
  const google = options.google
    ? createGoogleSignIn({
        clientId: GOOGLE_CLIENT,
        clientSecret: 'not-a-real-secret',
        now: () => now,
        log: () => {},
        fetch: async () => {
          googleAsked += 1
          if (!googleAnswer) return Response.json({ error: 'invalid_grant' }, { status: 400 })
          const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
          return Response.json({ id_token: `${part({})}.${part(googleAnswer)}.sig` })
        },
      })
    : null

  const app = createApp({
    db,
    config,
    google,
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

  /**
   * A browser on its way through Google and back. It keeps every cookie it is
   * given and doesn't follow redirects by itself, so each step can be looked at.
   */
  function visitor() {
    const jar = new Map<string, string>()
    return {
      jar,
      async get(path: string) {
        const cookies = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
        const res = await fetch(base + path, {
          redirect: 'manual',
          headers: cookies ? { Cookie: cookies } : {},
        })
        const set = res.headers.getSetCookie()
        for (const line of set) {
          const [pair] = line.split(';')
          const name = pair.slice(0, pair.indexOf('='))
          if (/; Max-Age=0\b/.test(line)) jar.delete(name)
          else jar.set(name, pair.slice(pair.indexOf('=') + 1))
        }
        return { status: res.status, location: res.headers.get('location'), set, body: await res.text() }
      },
      /** The whole trip: leaves for Google, signs in there as `account`, and comes back. */
      async throughGoogle(account: Record<string, unknown> = {}) {
        const begun = await this.get('/api/auth/google')
        const state = new URL(begun.location!).searchParams.get('state')
        googleAnswer = googleAccount(begun.location!, account)
        return this.get(`/api/auth/google/callback?state=${state}&code=a-code`)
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
    visitor,
    /** How many times Google was asked who someone is. */
    get googleAsked() {
      return googleAsked
    },
    /** Who Google says the next person is. Null: it refuses, as it does for a made-up or reused code. */
    googleSays(account: Record<string, unknown> | null) {
      googleAnswer = account
    },
    wait(ms: number) {
      now += ms
    },
  }
}

test('signing in takes an email address and the code sent to it', async (t) => {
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

test('an address from outside the school signs in the same way, to an account of its own', async (t) => {
  const api = await start(t)
  const student = await api.signIn('testudo@umd.edu', 'Testudo')
  const guest = await api.signIn('testudo@gmail.com', 'Tess')

  const me = async (browser: typeof guest) =>
    (await browser.call<AppState>('GET', '/api/state')).body.me
  assert.equal((await me(guest)).email, 'testudo@gmail.com')
  assert.equal((await me(guest)).name, 'Tess')
  assert.notEqual((await me(guest)).id, (await me(student)).id)
})

test('what isn’t an email address is turned away', async (t) => {
  const api = await start(t)
  for (const email of ['someone', 'someone@gmail', 'some one@gmail.com', 42]) {
    const reply = await api.client().call('POST', '/api/auth/code', { email })
    assert.equal(reply.status, 400, String(email))
    assert.equal(reply.body.error, 'bad_email')
  }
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

test('the app says which way people sign in, and only that way is open', async (t) => {
  const codes = await start(t)
  const withCodes = await codes.client().call<Session>('GET', '/api/session')
  assert.equal(withCodes.body.signIn, 'code')
  assert.equal((await codes.visitor().get('/api/auth/google')).status, 404)
  assert.equal((await codes.visitor().get('/api/auth/google/callback?state=x&code=y')).status, 404)

  const google = await start(t, {}, { google: true })
  const withGoogle = await google.client().call<Session>('GET', '/api/session')
  assert.equal(withGoogle.body.signIn, 'google')
  const code = await google.client().call('POST', '/api/auth/code', { email: 'testudo@umd.edu' })
  assert.equal(code.status, 404)
  assert.equal(google.inbox.size, 0)
  const verify = await google.client().call('POST', '/api/auth/verify', {
    email: 'testudo@umd.edu',
    code: '123456',
  })
  assert.equal(verify.status, 404)
})

test('signing in with Google: out to Google, and back in with a session', async (t) => {
  const api = await start(t, {}, { google: true })
  const browser = api.visitor()

  const begun = await browser.get('/api/auth/google')
  assert.equal(begun.status, 302)
  const to = new URL(begun.location!)
  assert.equal(to.origin, 'https://accounts.google.com')
  assert.equal(to.searchParams.get('client_id'), GOOGLE_CLIENT)
  // With no public address set, Google is told to come back to wherever the browser reached the app.
  assert.match(
    to.searchParams.get('redirect_uri')!,
    /^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/google\/callback$/,
  )
  // The ticket for the trip is a cookie scripts can’t read, and it doesn’t last long.
  assert.equal(begun.set.length, 1)
  assert.match(
    begun.set[0],
    /^swipeshare_signin=[\w.-]{100,}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600$/,
  )

  // At Google they pick their school account, and Google sends them back with a code.
  api.googleSays(googleAccount(begun.location!, { email: 'Testudo@terpmail.umd.edu' }))
  const state = to.searchParams.get('state')
  const back = await browser.get(`/api/auth/google/callback?state=${state}&code=a-code`)

  assert.equal(back.status, 302)
  assert.equal(back.location, '/')
  assert.equal(back.body, '')
  // The ticket is used up and the session begins, with the same care as the emailed-code one.
  const session = back.set.find((line) => line.startsWith('swipeshare_session='))
  assert.match(
    session ?? '',
    /^swipeshare_session=.{20,}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000$/,
  )
  assert.ok(back.set.some((line) => /^swipeshare_signin=; .*Max-Age=0$/.test(line)))
  assert.deepEqual([...browser.jar.keys()], ['swipeshare_session'])

  const after = await browser.get('/api/session')
  assert.equal((JSON.parse(after.body) as Session).user?.email, 'testudo@terpmail.umd.edu')
  assert.equal(api.googleAsked, 1)
})

test('a first Google sign-in makes the account, and later ones find it again', async (t) => {
  const api = await start(t, {}, { google: true })
  const user = async (account: Record<string, unknown>) => {
    const browser = api.visitor()
    assert.equal((await browser.throughGoogle(account)).location, '/')
    return (JSON.parse((await browser.get('/api/session')).body) as Session).user!
  }

  const first = await user({ email: 'testudo@terpmail.umd.edu' })
  assert.equal(first.name, '')
  const again = await user({ email: 'testudo@terpmail.umd.edu' })
  assert.equal(again.id, first.id)
  // The same person at the school’s other domain is the same account.
  const alias = await user({ email: 'testudo@umd.edu', hd: 'umd.edu' })
  assert.equal(alias.id, first.id)
  const someoneElse = await user({ email: 'someone.else@terpmail.umd.edu' })
  assert.notEqual(someoneElse.id, first.id)
})

test('with a public address set, Google comes back to it and the cookies are HTTPS-only', async (t) => {
  const api = await start(t, { appUrl: 'https://swipeshare.example' }, { google: true })
  const browser = api.visitor()

  const begun = await browser.get('/api/auth/google')
  assert.equal(
    new URL(begun.location!).searchParams.get('redirect_uri'),
    'https://swipeshare.example/api/auth/google/callback',
  )
  assert.match(begun.set[0], /; Secure$/)

  const back = await browser.throughGoogle()
  assert.equal(back.set.length, 2)
  assert.ok(back.set.every((line) => /; Secure$/.test(line)))
})

test('a Google account from outside the school gets in too, as an account of its own', async (t) => {
  const api = await start(t, {}, { google: true })
  const user = async (account: Record<string, unknown>) => {
    const browser = api.visitor()
    const back = await browser.throughGoogle(account)
    assert.equal(back.location, '/', JSON.stringify(account))
    return (JSON.parse((await browser.get('/api/session')).body) as Session).user!
  }

  const student = await user({ email: 'testudo@terpmail.umd.edu' })
  // A personal Gmail account, which belongs to no organization, and another school’s.
  const gmail = await user({ email: 'testudo@gmail.com', hd: undefined })
  const towson = await user({ email: 'testudo@towson.edu', hd: 'towson.edu' })
  // Google files this one under the school, but the address isn’t one of the school’s.
  const alumni = await user({ email: 'testudo@alumni.example.com', hd: 'umd.edu' })

  assert.equal(gmail.email, 'testudo@gmail.com')
  assert.equal(new Set([student.id, gmail.id, towson.id, alumni.id]).size, 4)
  // The next time, the same account is there, however the address is spelled.
  assert.equal((await user({ email: 'Testudo@Gmail.com', hd: undefined })).id, gmail.id)
})

test('a Google account with an address that can’t be used is sent back, without a session', async (t) => {
  const api = await start(t, {}, { google: true })
  const browser = api.visitor()

  const back = await browser.throughGoogle({ email: 'testudo@localhost' })

  assert.deepEqual([back.status, back.location], [302, '/#signin=failed'])
  assert.equal(browser.jar.size, 0)
  assert.equal((JSON.parse((await browser.get('/api/session')).body) as Session).user, null)
})

test('coming back from Google only works for the browser that left, and only once', async (t) => {
  const api = await start(t, {}, { google: true })

  // Someone handed a finished link, who never started a sign-in here.
  const stranger = api.visitor()
  const cold = await stranger.get('/api/auth/google/callback?state=anything&code=a-code')
  assert.deepEqual([cold.status, cold.location], [302, '/#signin=failed'])
  assert.equal(stranger.jar.size, 0)

  // One browser’s answer, tried in another that has also started a sign-in.
  const one = api.visitor()
  const other = api.visitor()
  const begun = await one.get('/api/auth/google')
  await other.get('/api/auth/google')
  api.googleSays(googleAccount(begun.location!))
  const state = new URL(begun.location!).searchParams.get('state')
  const link = `/api/auth/google/callback?state=${state}&code=a-code`
  const swapped = await other.get(link)
  assert.equal(swapped.location, '/#signin=failed')
  assert.equal(other.jar.has('swipeshare_session'), false)
  assert.equal(api.googleAsked, 0)

  // The browser it was meant for gets in. After that the link is spent, even there.
  const back = await one.get(link)
  assert.equal(back.location, '/')
  assert.equal(one.jar.has('swipeshare_session'), true)
  one.jar.delete('swipeshare_session')
  const replay = await one.get(link)
  assert.equal(replay.location, '/#signin=failed')
  assert.equal(one.jar.has('swipeshare_session'), false)
  assert.equal(api.googleAsked, 1)
})

test('backing out at Google, or Google refusing, leaves the person signed out', async (t) => {
  const api = await start(t, {}, { google: true })

  const browser = api.visitor()
  const begun = await browser.get('/api/auth/google')
  const state = new URL(begun.location!).searchParams.get('state')
  const cancelled = await browser.get(`/api/auth/google/callback?state=${state}&error=access_denied`)
  // Changing your mind isn’t an error, so there’s no message to show.
  assert.deepEqual([cancelled.status, cancelled.location], [302, '/'])
  assert.equal(browser.jar.size, 0)

  const unlucky = api.visitor()
  const again = await unlucky.get('/api/auth/google')
  api.googleSays(null)
  const code = new URL(again.location!).searchParams.get('state')
  const refused = await unlucky.get(`/api/auth/google/callback?state=${code}&code=a-code`)
  assert.deepEqual([refused.status, refused.location], [302, '/#signin=failed'])
  assert.equal(unlucky.jar.size, 0)
  assert.equal(api.googleAsked, 1)
})

test('one address can only come back from Google so many times', async (t) => {
  const api = await start(t, {}, { google: true })
  for (let i = 0; i < 30; i++) {
    await api.visitor().get('/api/auth/google/callback?state=guess&code=guess')
  }

  // Even a sign-in that would have worked is turned back, and Google isn’t troubled with it.
  const browser = api.visitor()
  const back = await browser.throughGoogle()
  assert.equal(back.location, '/#signin=failed')
  assert.equal(browser.jar.size, 0)
  assert.equal(api.googleAsked, 0)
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
    ['POST', '/api/requests/abc/messages', { key: 'message-one', text: 'Hello' }],
    ['PUT', '/api/requests/abc/read', { upTo: 1 }],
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

test('a message reaches the other person’s open app and their phone', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  const id = asked.body.state.engagement!.id
  const accepted = await ben.call<{ state: AppState }>('POST', `/api/requests/${id}/accept`)
  const stream = await api.listen(ben.cookie)

  const sent = await ada.call<{ state: AppState }>('POST', `/api/requests/${id}/messages`, {
    key: 'message-one',
    text: 'I’m by the doors',
  })

  // The sender gets their own copy back, under the key their app gave it.
  assert.equal(sent.status, 200)
  assert.deepEqual(
    sent.body.state.engagement?.messages.map((m) => [m.mine, m.key, m.text]),
    [[true, 'message-one', 'I’m by the doors']],
  )
  const heard = await stream.until<AppState>(
    'state',
    (state) => state.engagement?.messages.length === 1,
  )
  assert.deepEqual(
    heard.engagement?.messages.map((m) => [m.mine, m.text]),
    [[false, 'I’m by the doors']],
  )
  const notice = api.pushed.at(-1)
  assert.deepEqual(
    [notice?.userId, notice?.title, notice?.body, notice?.tag, notice?.view],
    [accepted.body.state.me.id, 'Message from Ada', 'I’m by the doors', id, 'chat'],
  )
})

test('the sender’s open app hears when their message has been read', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  const id = asked.body.state.engagement!.id
  await ben.call('POST', `/api/requests/${id}/accept`)
  const sent = await ada.call<{ state: AppState }>('POST', `/api/requests/${id}/messages`, {
    key: 'message-one',
    text: 'On my way',
  })
  const message = sent.body.state.engagement!.messages[0]
  assert.equal(sent.body.state.engagement?.partnerRead, 0)
  const stream = await api.listen(ada.cookie)
  const pushes = api.pushed.length

  const read = await ben.call<{ state: AppState }>('PUT', `/api/requests/${id}/read`, {
    upTo: message.id,
  })

  assert.equal(read.status, 200)
  assert.equal(read.body.state.engagement?.read, message.id)
  const told = await stream.until<AppState>(
    'state',
    (state) => state.engagement?.partnerRead === message.id,
  )
  assert.equal(told.engagement?.messages.length, 1)
  // Reading is quiet: nobody's phone buzzes over it.
  assert.equal(api.pushed.length, pushes)
})

test('messages can only be sent so fast', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  const id = asked.body.state.engagement!.id
  await ben.call('POST', `/api/requests/${id}/accept`)
  const say = (n: number) =>
    ada.call<{ state: AppState }>('POST', `/api/requests/${id}/messages`, {
      key: `message-${n}`,
      text: `Message ${n}`,
    })

  const statuses: number[] = []
  for (let n = 1; n <= 20; n++) statuses.push((await say(n)).status)
  const tooFast = await say(21)

  assert.deepEqual(statuses, Array<number>(20).fill(200))
  assert.equal(tooFast.status, 429)
  assert.equal(tooFast.body.error, 'too_many_messages')
  // The other person isn't held back by it, and a minute later neither is the sender.
  const reply = await ben.call('POST', `/api/requests/${id}/messages`, {
    key: 'a-reply-key',
    text: 'Slow down',
  })
  assert.equal(reply.status, 200)
  api.wait(60_000)
  const later = await say(22)
  assert.equal(later.status, 200)
  assert.equal(later.body.state.engagement?.messages.length, 22)
})

test('messages that can’t be sent are refused, each for its own reason', async (t) => {
  const api = await start(t)
  const ada = await api.signIn('ada@umd.edu', 'Ada')
  const ben = await api.signIn('ben@umd.edu', 'Ben')
  const cy = await api.signIn('cy@umd.edu', 'Cy')
  await ben.call('PUT', '/api/checkin', { hallId: 'south' })
  const asked = await ada.call<{ state: AppState }>('POST', '/api/requests', { hallId: 'south' })
  const id = asked.body.state.engagement!.id
  const message = { key: 'message-one', text: 'Hello' }

  // Nobody has accepted yet.
  const early = await ada.call('POST', `/api/requests/${id}/messages`, message)
  assert.deepEqual([early.status, early.body.error], [409, 'gone'])

  await ben.call('POST', `/api/requests/${id}/accept`)
  const stranger = await cy.call('POST', `/api/requests/${id}/messages`, message)
  assert.deepEqual([stranger.status, stranger.body.error], [404, 'not_found'])
  const peeking = await cy.call('PUT', `/api/requests/${id}/read`, { upTo: 1 })
  assert.deepEqual([peeking.status, peeking.body.error], [404, 'not_found'])
  const empty = await ada.call('POST', `/api/requests/${id}/messages`, { ...message, text: '  ' })
  assert.deepEqual([empty.status, empty.body.error], [400, 'bad_request'])
  const unnamed = await ada.call('POST', `/api/requests/${id}/messages`, { text: 'Hello' })
  assert.deepEqual([unnamed.status, unnamed.body.error], [400, 'bad_request'])
  const nowhere = await ada.call('PUT', `/api/requests/${id}/read`, { upTo: 'all' })
  assert.deepEqual([nowhere.status, nowhere.body.error], [400, 'bad_request'])

  // None of that said anything to anyone.
  const state = await ben.call<AppState>('GET', '/api/state')
  assert.deepEqual(state.body.engagement?.messages, [])
  assert.equal(api.pushed.at(-1)?.title, 'Ben is swiping you in')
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
