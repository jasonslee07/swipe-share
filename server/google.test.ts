import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createGoogleSignIn } from './google.ts'

const CLIENT_ID = 'client-123.apps.googleusercontent.com'
const CLIENT_SECRET = 'shh'
const REDIRECT = 'https://swipeshare.example/api/auth/google/callback'
const NOW = 1_800_000_000_000

/** A token shaped like Google's. The signature part is junk, as nothing here reads it. */
function idToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`
}

/** Google sign-in with a stand-in for Google's token endpoint. */
function setUp(domains = ['umd.edu', 'terpmail.umd.edu']) {
  const asked: { url: string; body: URLSearchParams }[] = []
  const logged: string[] = []
  let answer: () => Response | Promise<Response> = () => Response.json({ error: 'not_set_up' }, { status: 500 })

  const google = createGoogleSignIn({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    domains,
    now: () => NOW,
    log: (message) => logged.push(message),
    fetch: async (url, init) => {
      asked.push({ url: String(url), body: new URLSearchParams(String(init?.body)) })
      return answer()
    },
  })

  /** Starts a sign-in and returns what the browser would be carrying. */
  function begin() {
    const { url, ticket } = google.begin(REDIRECT)
    const sent = new URL(url).searchParams
    return { url: new URL(url), sent, ticket, state: sent.get('state')!, nonce: sent.get('nonce')! }
  }

  /** What Google would say about an account, for the sign-in that `nonce` belongs to. */
  function claims(nonce: string, overrides: Record<string, unknown> = {}) {
    return {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      exp: NOW / 1000 + 3600,
      nonce,
      email: 'testudo@terpmail.umd.edu',
      email_verified: true,
      hd: 'terpmail.umd.edu',
      ...overrides,
    }
  }

  return {
    google,
    asked,
    logged,
    begin,
    claims,
    /** Google answers the next token request with this account. */
    googleSays(tokenClaims: Record<string, unknown>) {
      answer = () => Response.json({ id_token: idToken(tokenClaims), access_token: 'unused' })
    },
    googleAnswers(next: () => Response | Promise<Response>) {
      answer = next
    },
    /** The browser coming back from Google with a code. */
    comeBack(state: string, extra: Record<string, string> = { code: 'the-code' }) {
      return new URLSearchParams({ state, ...extra })
    },
  }
}

test('the browser is sent to Google with everything the flow needs', () => {
  const { begin } = setUp()
  const { url, sent, ticket, state, nonce } = begin()

  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(sent.get('client_id'), CLIENT_ID)
  assert.equal(sent.get('redirect_uri'), REDIRECT)
  assert.equal(sent.get('response_type'), 'code')
  // Who they are, and nothing else in their account.
  assert.equal(sent.get('scope'), 'openid email')
  assert.equal(sent.get('code_challenge_method'), 'S256')
  assert.equal(sent.get('prompt'), 'select_account')
  assert.ok(state.length >= 32 && nonce.length >= 32)

  // The ticket carries the same state and nonce, plus the secret half of the challenge.
  const [ticketState, ticketNonce, verifier] = ticket.split('.')
  assert.equal(ticketState, state)
  assert.equal(ticketNonce, nonce)
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), sent.get('code_challenge'))
  // Three separate secrets: knowing one says nothing about the others.
  assert.equal(new Set([state, nonce, verifier]).size, 3)

  // Nothing is reused from one sign-in to the next.
  const again = begin()
  assert.notEqual(again.state, state)
  assert.notEqual(again.nonce, nonce)
  assert.notEqual(again.ticket, ticket)
})

test('Google is told which accounts to offer, as far as it can be', () => {
  // One domain can be named. For more than one, the hint is "any organization".
  assert.equal(setUp(['terpmail.umd.edu']).begin().sent.get('hd'), 'terpmail.umd.edu')
  assert.equal(setUp(['umd.edu', 'terpmail.umd.edu']).begin().sent.get('hd'), '*')
})

test('a school account gets through', async () => {
  const { google, begin, claims, googleSays, comeBack, asked } = setUp()
  const { sent, ticket, state, nonce } = begin()
  googleSays(claims(nonce))

  const outcome = await google.finish(comeBack(state), ticket, REDIRECT)

  assert.deepEqual(outcome, { ok: true, email: 'testudo@terpmail.umd.edu' })

  // Google was asked once, with the code, the app's own secret and the proof that this
  // is the browser the challenge was made for.
  assert.equal(asked.length, 1)
  const [{ url, body }] = asked
  assert.equal(url, 'https://oauth2.googleapis.com/token')
  assert.equal(body.get('grant_type'), 'authorization_code')
  assert.equal(body.get('code'), 'the-code')
  assert.equal(body.get('client_id'), CLIENT_ID)
  assert.equal(body.get('client_secret'), CLIENT_SECRET)
  assert.equal(body.get('redirect_uri'), REDIRECT)
  const proof = createHash('sha256').update(body.get('code_verifier')!).digest('base64url')
  assert.equal(proof, sent.get('code_challenge'))
})

test('either of the school’s domains counts, however Google spells it', async () => {
  for (const [hd, email] of [
    ['umd.edu', 'testudo@umd.edu'],
    ['TerpMail.UMD.edu', 'testudo@terpmail.umd.edu'],
  ]) {
    const { google, begin, claims, googleSays, comeBack } = setUp()
    const { ticket, state, nonce } = begin()
    googleSays(claims(nonce, { hd, email }))
    assert.deepEqual(await google.finish(comeBack(state), ticket, REDIRECT), { ok: true, email })
  }
})

test('an account from anywhere else is turned away', async () => {
  // Each with what should be written down about it, if anything.
  const elsewhere: [Record<string, unknown>, RegExp | null][] = [
    // A personal Gmail account doesn't belong to an organization at all.
    [{ hd: undefined, email: 'testudo@gmail.com' }, null],
    [{ hd: 'gmail.com', email: 'testudo@gmail.com' }, null],
    [{ hd: 'towson.edu', email: 'testudo@towson.edu' }, null],
    // The address looks right, but Google doesn't say the account is the school's.
    // If the school's domains were set up wrong, this is what every student
    // would look like, so it's written down for whoever runs the server.
    [{ hd: undefined, email: 'testudo@terpmail.umd.edu' }, /under no organization, not umd\.edu or terpmail\.umd\.edu/],
    [{ hd: 'umd.edu.example.com', email: 'Testudo@TerpMail.UMD.edu' }, /under "umd\.edu\.example\.com", not umd\.edu/],
    [{ hd: 42, email: 'testudo@umd.edu' }, /under no organization/],
  ]
  for (const [overrides, note] of elsewhere) {
    const { google, begin, claims, googleSays, comeBack, logged } = setUp()
    const { ticket, state, nonce } = begin()
    googleSays(claims(nonce, overrides))
    assert.deepEqual(
      await google.finish(comeBack(state), ticket, REDIRECT),
      { ok: false, reason: 'wrong-account' },
      JSON.stringify(overrides),
    )
    if (note) {
      assert.equal(logged.length, 1, JSON.stringify(overrides))
      assert.match(logged[0], note)
      // Which organization, never whose account.
      assert.doesNotMatch(logged[0], /testudo/i)
    } else {
      assert.deepEqual(logged, [], JSON.stringify(overrides))
    }
  }
})

test('an answer that doesn’t belong to this browser is refused without asking Google', async () => {
  const { google, begin, claims, googleSays, comeBack, asked } = setUp()
  const mine = begin()
  const someoneElses = begin()
  googleSays(claims(mine.nonce))

  const failed = { ok: false, reason: 'failed' }
  // The state in the address isn't the one this browser was given.
  assert.deepEqual(await google.finish(comeBack(someoneElses.state), mine.ticket, REDIRECT), failed)
  // No ticket: the cookie expired, or this browser never started a sign-in.
  assert.deepEqual(await google.finish(comeBack(mine.state), null, REDIRECT), failed)
  assert.deepEqual(await google.finish(comeBack(mine.state), '', REDIRECT), failed)
  // A ticket that isn't one.
  assert.deepEqual(await google.finish(comeBack(mine.state), mine.state, REDIRECT), failed)
  // Nothing about state in the address at all.
  assert.deepEqual(await google.finish(new URLSearchParams({ code: 'x' }), mine.ticket, REDIRECT), failed)
  // State, but no code.
  assert.deepEqual(await google.finish(comeBack(mine.state, {}), mine.ticket, REDIRECT), failed)

  assert.equal(asked.length, 0)
})

test('backing out at Google is not treated as a failure', async () => {
  const { google, begin, comeBack, asked, logged } = setUp()
  const { ticket, state } = begin()

  const outcome = await google.finish(comeBack(state, { error: 'access_denied' }), ticket, REDIRECT)

  assert.deepEqual(outcome, { ok: false, reason: 'cancelled' })
  assert.equal(asked.length, 0)
  assert.deepEqual(logged, [])
})

test('any other error Google sends back fails the sign-in and is written down', async () => {
  const { google, begin, comeBack, asked, logged } = setUp()
  const { ticket, state } = begin()
  const failed = { ok: false, reason: 'failed' }

  // Even with a code beside it, an error is an error.
  const back = comeBack(state, { error: 'server_error', code: 'the-code' })
  assert.deepEqual(await google.finish(back, ticket, REDIRECT), failed)
  assert.equal(asked.length, 0)
  assert.deepEqual(logged, ['Google sent a sign-in back with an error: "server_error"'])

  // Only what this browser's own sign-in came back with. Anyone can make up an address.
  const madeUp = comeBack('not-the-state', { error: 'server_error' })
  assert.deepEqual(await google.finish(madeUp, ticket, REDIRECT), failed)
  assert.equal(logged.length, 1)

  // And only so much of it, on one line.
  const long = comeBack(state, { error: `first line\nsecond line ${'x'.repeat(500)}` })
  assert.deepEqual(await google.finish(long, ticket, REDIRECT), failed)
  assert.equal(logged.length, 2)
  assert.ok(logged[1].length < 150 && !logged[1].includes('\n'), logged[1])
})

test('a token that doesn’t check out is refused', async () => {
  const wrong: [string, Record<string, unknown>][] = [
    ['made for another app', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['not from Google', { iss: 'https://accounts.example.com' }],
    ['no issuer', { iss: undefined }],
    ['expired', { exp: NOW / 1000 - 1 }],
    ['no expiry', { exp: undefined }],
    ['for a different sign-in', { nonce: 'not-the-one-that-was-sent' }],
    ['no nonce', { nonce: undefined }],
    ['an address Google hasn’t confirmed', { email_verified: false }],
    ['no address', { email: undefined }],
  ]
  for (const [what, overrides] of wrong) {
    const { google, begin, claims, googleSays, comeBack } = setUp()
    const { ticket, state, nonce } = begin()
    googleSays(claims(nonce, overrides))
    assert.deepEqual(await google.finish(comeBack(state), ticket, REDIRECT), { ok: false, reason: 'failed' }, what)
  }
})

test('an answer from Google that isn’t a token is refused', async () => {
  const garbled: unknown[] = [
    {},
    { id_token: 42 },
    { id_token: 'not-a-token' },
    { id_token: 'a.b.c' },
    { id_token: `x.${Buffer.from('"just a string"').toString('base64url')}.y` },
  ]
  for (const body of garbled) {
    const { google, begin, googleAnswers, comeBack } = setUp()
    const { ticket, state } = begin()
    googleAnswers(() => Response.json(body))
    assert.deepEqual(
      await google.finish(comeBack(state), ticket, REDIRECT),
      { ok: false, reason: 'failed' },
      JSON.stringify(body),
    )
  }
})

test('Google saying no, or not answering, fails the sign-in and is written down', async () => {
  const { google, begin, googleAnswers, comeBack, logged } = setUp()

  // What a wrong client secret or a reused code looks like.
  let attempt = begin()
  googleAnswers(() => Response.json({ error: 'invalid_grant', error_description: 'Bad Request' }, { status: 400 }))
  assert.deepEqual(await google.finish(comeBack(attempt.state), attempt.ticket, REDIRECT), { ok: false, reason: 'failed' })
  assert.match(logged.at(-1) ?? '', /invalid_grant/)

  attempt = begin()
  googleAnswers(() => {
    throw new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com')
  })
  assert.deepEqual(await google.finish(comeBack(attempt.state), attempt.ticket, REDIRECT), { ok: false, reason: 'failed' })
  assert.match(logged.at(-1) ?? '', /ENOTFOUND/)

  attempt = begin()
  googleAnswers(() => new Response('<html>502</html>', { status: 502 }))
  assert.deepEqual(await google.finish(comeBack(attempt.state), attempt.ticket, REDIRECT), { ok: false, reason: 'failed' })

  // The secret never ends up in what's written down.
  assert.equal(logged.length, 3)
  assert.ok(logged.every((line) => !line.includes(CLIENT_SECRET)))
})
