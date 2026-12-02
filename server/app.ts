import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ErrorCode, Session, User } from '../shared/api.ts'
import {
  checkCode,
  cleanName,
  createSession,
  deleteUser,
  endSession,
  findOrCreateUser,
  forgetCode,
  issueCode,
  parseSchoolEmail,
  pruneAuth,
  renameUser,
  sessionUser,
} from './auth.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { GoogleSignIn } from './google.ts'
import {
  clientIp,
  cookie,
  createLimiter,
  HttpError,
  readCookie,
  readJson,
  sendJson,
  sendRedirect,
} from './http.ts'
import { createHub } from './hub.ts'
import type { Mailer } from './mail.ts'
import type { Outcome } from './matching.ts'
import { createMatching, MatchError } from './matching.ts'
import type { Push } from './push.ts'
import { parsePushTarget } from './push.ts'
import type { Clock } from './util.ts'

const MINUTE = 60_000
const COOKIE = 'swipeshare_session'
const COOKIE_MAX_AGE = 90 * 24 * 60 * 60
/** Holds the ticket for a trip to Google’s sign-in page and back. */
const TICKET = 'swipeshare_signin'
const TICKET_MAX_AGE = 10 * 60
const SWEEP_EVERY = 5_000
const TIDY_EVERY = 10 * MINUTE

/** Returned by a handler that keeps the response open itself. */
const STREAM = Symbol('stream')
/** Returned by a handler that has already answered, by sending the browser somewhere else. */
const REDIRECTED = Symbol('redirected')

const CODE_ERRORS = {
  wrong: 'wrong_code',
  expired: 'expired_code',
  locked: 'locked_code',
} as const

type Context = {
  req: IncomingMessage
  res: ServerResponse
  params: string[]
  token: string | null
}

type Route = {
  method: string
  path: RegExp
  /** Without a signed-in user. */
  open?: (ctx: Context, user: User | null) => unknown
  /** Signed in. */
  run?: (ctx: Context, user: User) => unknown
}

export type App = ReturnType<typeof createApp>

export function createApp(deps: {
  db: Db
  config: Config
  /** Sends sign-in codes. Not needed when people sign in through Google. */
  mailer: Mailer | null
  /** Signs people in with their Google account, in place of emailed codes. */
  google?: GoogleSignIn | null
  push: Push
  now?: Clock
}) {
  const { db, config, mailer, push } = deps
  const google = deps.google ?? null
  const now = deps.now ?? Date.now
  const matching = createMatching(db, now)
  const hub = createHub()
  const limiter = createLimiter(now)
  const secureCookies = config.appUrl?.startsWith('https:') ?? false
  let lastHalls = ''

  /** Tells everyone a change touched: open streams get fresh state, phones get a push. */
  function publish(outcome: Outcome) {
    const halls = matching.halls()
    const serialized = JSON.stringify(halls)
    if (serialized !== lastHalls) {
      lastHalls = serialized
      hub.broadcast('halls', halls)
    }
    for (const userId of outcome.affected) {
      if (!hub.isOnline(userId)) continue
      const state = matching.stateFor(userId)
      if (state) hub.send(userId, 'state', state)
    }
    for (const notice of outcome.notices) {
      push.send(notice).catch((error) => console.error('Push failed:', error))
    }
  }

  function sweep() {
    publish(matching.sweep())
  }

  const sweeper = setInterval(() => {
    try {
      sweep()
    } catch (error) {
      console.error('Sweep failed:', error)
    }
  }, SWEEP_EVERY)
  sweeper.unref()

  const tidier = setInterval(() => {
    pruneAuth(db, now())
    limiter.prune()
  }, TIDY_EVERY)
  tidier.unref()

  /** Runs a matching change, publishes it, and answers with the caller's new state. */
  function change(user: User, run: () => Outcome) {
    let outcome: Outcome
    try {
      outcome = run()
    } catch (error) {
      if (!(error instanceof MatchError)) throw error
      const status = error.code === 'bad_request' ? 400 : error.code === 'not_found' ? 404 : 409
      throw new HttpError(status, error.code)
    }
    publish(outcome)
    return { state: matching.stateFor(user.id) }
  }

  function requireName(user: User) {
    if (!user.name) throw new HttpError(400, 'bad_name')
  }

  /** The emailed-code way in. It’s shut while people sign in through Google. */
  function codeMailer(): Mailer {
    if (google || !mailer) throw new HttpError(404, 'not_found')
    return mailer
  }

  /** Where Google sends people back to. It has to be one of the addresses registered with Google. */
  function googleCallback(req: IncomingMessage): string {
    return `${config.appUrl ?? `http://${req.headers.host}`}/api/auth/google/callback`
  }

  /** Answers a page load by sending the browser on. */
  function redirect(res: ServerResponse, location: string, cookies: string[] = []) {
    sendRedirect(res, location, cookies)
    return REDIRECTED
  }

  const routes: Route[] = [
    {
      method: 'GET',
      path: /^\/api\/session$/,
      open: (_ctx, user): Session => ({
        user,
        pushKey: push.publicKey,
        signIn: google ? 'google' : 'code',
      }),
    },
    {
      method: 'POST',
      path: /^\/api\/auth\/code$/,
      open: async ({ req }) => {
        const post = codeMailer()
        const body = await readJson(req)
        const email = parseSchoolEmail(body.email, config.emailDomains)
        if (!email) throw new HttpError(400, 'bad_email')

        const ip = clientIp(req, config.clientIpHeader)
        const allowed =
          limiter.allow(`code:ip:${ip}`, 20, 15 * MINUTE) &&
          limiter.allow(`code:to:${email.account}`, 5, 15 * MINUTE)
        if (!allowed) throw new HttpError(429, 'too_many_codes')

        const issued = issueCode(db, email.account, now())
        if (!issued.ok) throw new HttpError(429, 'too_many_codes')
        try {
          await post.sendCode(email.address, issued.code)
        } catch (error) {
          console.error('Could not send the sign-in email:', error)
          forgetCode(db, email.account)
          throw new HttpError(502, 'mail_failed')
        }
        return { ok: true }
      },
    },
    {
      method: 'POST',
      path: /^\/api\/auth\/verify$/,
      open: async ({ req, res }) => {
        codeMailer()
        const body = await readJson(req)
        const email = parseSchoolEmail(body.email, config.emailDomains)
        if (!email) throw new HttpError(400, 'bad_email')
        const ip = clientIp(req, config.clientIpHeader)
        if (!limiter.allow(`verify:ip:${ip}`, 30, 15 * MINUTE)) {
          throw new HttpError(429, 'rate_limited')
        }

        const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '') : ''
        const result = checkCode(db, email.account, code, now())
        if (result !== 'ok') throw new HttpError(400, CODE_ERRORS[result])

        const user = findOrCreateUser(db, email, now())
        const token = createSession(db, user.id, now())
        res.setHeader('Set-Cookie', cookie(COOKIE, token, COOKIE_MAX_AGE, secureCookies))
        return { user }
      },
    },
    {
      // A page load, not a fetch: from here the browser goes to Google.
      method: 'GET',
      path: /^\/api\/auth\/google$/,
      open: ({ req, res }) => {
        if (!google) throw new HttpError(404, 'not_found')
        const { url, ticket } = google.begin(googleCallback(req))
        return redirect(res, url, [cookie(TICKET, ticket, TICKET_MAX_AGE, secureCookies)])
      },
    },
    {
      // Where Google sends the browser back to. Whatever happens, the answer is
      // a page to go to, with the reason in its address if it didn’t work.
      method: 'GET',
      path: /^\/api\/auth\/google\/callback$/,
      open: async ({ req, res }) => {
        if (!google) throw new HttpError(404, 'not_found')
        const spent = cookie(TICKET, '', 0, secureCookies)
        const turnBack = (problem: 'wrong-account' | 'failed') =>
          redirect(res, `/#signin=${problem}`, [spent])
        try {
          const ip = clientIp(req, config.clientIpHeader)
          if (!limiter.allow(`google:ip:${ip}`, 30, 15 * MINUTE)) return turnBack('failed')

          const { searchParams } = new URL(req.url ?? '/', 'http://localhost')
          const ticket = readCookie(req, TICKET)
          const outcome = await google.finish(searchParams, ticket, googleCallback(req))
          if (!outcome.ok) {
            // Changing your mind at Google isn’t a problem to report.
            if (outcome.reason === 'cancelled') return redirect(res, '/', [spent])
            return turnBack(outcome.reason)
          }
          const email = parseSchoolEmail(outcome.email, config.emailDomains)
          if (!email) return turnBack('wrong-account')

          const user = findOrCreateUser(db, email, now())
          const token = createSession(db, user.id, now())
          return redirect(res, '/', [spent, cookie(COOKIE, token, COOKIE_MAX_AGE, secureCookies)])
        } catch (error) {
          console.error(error)
          return turnBack('failed')
        }
      },
    },
    {
      method: 'POST',
      path: /^\/api\/auth\/sign-out$/,
      open: ({ res, token }, user) => {
        if (token) endSession(db, token)
        if (user) hub.drop(user.id)
        res.setHeader('Set-Cookie', cookie(COOKIE, '', 0, secureCookies))
        return { ok: true }
      },
    },
    {
      method: 'PATCH',
      path: /^\/api\/me$/,
      run: async ({ req }, user) => {
        const body = await readJson(req)
        const name = cleanName(body.name)
        if (!name) throw new HttpError(400, 'bad_name')
        renameUser(db, user.id, name)
        publish({ affected: [user.id, ...matching.audienceOf(user.id)], notices: [] })
        return { user: { ...user, name }, state: matching.stateFor(user.id) }
      },
    },
    {
      method: 'DELETE',
      path: /^\/api\/me$/,
      run: ({ res }, user) => {
        const outcome = matching.withdraw(user.id)
        deleteUser(db, user.id)
        hub.drop(user.id)
        publish(outcome)
        res.setHeader('Set-Cookie', cookie(COOKIE, '', 0, secureCookies))
        return { ok: true }
      },
    },
    {
      method: 'GET',
      path: /^\/api\/state$/,
      run: (_ctx, user) => matching.stateFor(user.id),
    },
    {
      method: 'GET',
      path: /^\/api\/events$/,
      run: ({ res }, user) => {
        hub.open(user.id, res)
        hub.send(user.id, 'state', matching.stateFor(user.id))
        return STREAM
      },
    },
    {
      method: 'PUT',
      path: /^\/api\/checkin$/,
      run: async ({ req }, user) => {
        requireName(user)
        const body = await readJson(req)
        return change(user, () => matching.checkIn(user.id, body.hallId))
      },
    },
    {
      method: 'DELETE',
      path: /^\/api\/checkin$/,
      run: (_ctx, user) => change(user, () => matching.checkOut(user.id)),
    },
    {
      method: 'POST',
      path: /^\/api\/requests$/,
      run: async ({ req }, user) => {
        requireName(user)
        const body = await readJson(req)
        if (!limiter.allow(`request:${user.id}`, 10, 60 * MINUTE)) {
          throw new HttpError(429, 'rate_limited')
        }
        return change(user, () => matching.createRequest(user.id, body.hallId))
      },
    },
    {
      method: 'POST',
      path: /^\/api\/requests\/([\w-]+)\/(accept|cancel|release|done|dismiss)$/,
      run: ({ params: [id, action] }, user) =>
        change(user, () => {
          switch (action) {
            case 'accept':
              return matching.accept(user.id, id)
            case 'cancel':
              return matching.cancel(user.id, id)
            case 'release':
              return matching.release(user.id, id)
            case 'done':
              return matching.done(user.id, id)
            default:
              return matching.dismiss(user.id, id)
          }
        }),
    },
    {
      method: 'PUT',
      path: /^\/api\/requests\/([\w-]+)\/note$/,
      run: async ({ req, params: [id] }, user) => {
        const body = await readJson(req)
        return change(user, () => matching.setNote(user.id, id, body.note))
      },
    },
    {
      method: 'POST',
      path: /^\/api\/requests\/([\w-]+)\/messages$/,
      run: async ({ req, params: [id] }, user) => {
        const body = await readJson(req)
        if (!limiter.allow(`message:${user.id}`, 20, MINUTE)) {
          throw new HttpError(429, 'too_many_messages')
        }
        return change(user, () => matching.say(user.id, id, body.key, body.text))
      },
    },
    {
      method: 'PUT',
      path: /^\/api\/requests\/([\w-]+)\/read$/,
      run: async ({ req, params: [id] }, user) => {
        const body = await readJson(req)
        return change(user, () => matching.markRead(user.id, id, body.upTo))
      },
    },
    {
      method: 'PUT',
      path: /^\/api\/push$/,
      run: async ({ req }, user) => {
        const target = parsePushTarget(await readJson(req))
        if (!target) throw new HttpError(400, 'bad_request')
        push.subscribe(user.id, target, now())
        return { ok: true }
      },
    },
    {
      method: 'DELETE',
      path: /^\/api\/push$/,
      run: async ({ req }, user) => {
        const body = await readJson(req)
        if (typeof body.endpoint !== 'string') throw new HttpError(400, 'bad_request')
        push.unsubscribe(user.id, body.endpoint)
        return { ok: true }
      },
    },
  ]

  /**
   * Cookies are SameSite=Lax, which already keeps other sites from making
   * these requests in a browser. This is the second lock on that door.
   */
  function checkOrigin(req: IncomingMessage) {
    const site = req.headers['sec-fetch-site']
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      throw new HttpError(403, 'bad_request')
    }
    const origin = req.headers.origin
    if (typeof origin !== 'string') return
    const expected = config.appUrl ? new URL(config.appUrl).host : req.headers.host
    if (URL.parse(origin)?.host !== expected) throw new HttpError(403, 'bad_request')
  }

  async function respond(req: IncomingMessage, res: ServerResponse, pathname: string) {
    const method = req.method ?? 'GET'
    for (const route of routes) {
      const match = route.method === method ? route.path.exec(pathname) : null
      if (!match) continue

      if (method !== 'GET') checkOrigin(req)
      const token = readCookie(req, COOKIE)
      const user = token ? sessionUser(db, token, now()) : null
      const ctx: Context = { req, res, params: match.slice(1), token }

      if (route.open) return route.open(ctx, user)
      if (!user) throw new HttpError(401, 'unauthorized')
      return route.run!(ctx, user)
    }
    throw new HttpError(404, 'not_found')
  }

  return {
    /** Answers API requests. Resolves to false for anything that isn't one. */
    async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
      const { pathname } = new URL(req.url ?? '/', 'http://localhost')
      if (!pathname.startsWith('/api/')) return false
      try {
        const result = await respond(req, res, pathname)
        if (result !== STREAM && result !== REDIRECTED) sendJson(res, 200, result)
      } catch (error) {
        let status = 500
        let code: ErrorCode = 'server_error'
        if (error instanceof HttpError) {
          status = error.status
          code = error.code
        } else {
          console.error(error)
        }
        if (res.headersSent) res.end()
        else sendJson(res, status, { error: code })
      }
      return true
    },

    sweep,

    close() {
      clearInterval(sweeper)
      clearInterval(tidier)
      hub.close()
    },
  }
}
