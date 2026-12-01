import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Clock } from './util.ts'

// Signing in with a Google account, kept to the school's Google domains. This is
// the ordinary "authorization code" flow from Google's OpenID Connect guide:
// https://developers.google.com/identity/openid-connect/openid-connect

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const TOKEN_TIMEOUT = 10_000

export type GoogleOutcome =
  | { ok: true; email: string }
  /** They backed out, it wasn't a school account, or something else went wrong. */
  | { ok: false; reason: 'cancelled' | 'wrong-account' | 'failed' }

export type GoogleSignIn = {
  /**
   * Where to send the browser, and a ticket to keep in a cookie until Google
   * sends it back. The ticket ties the answer to the browser that asked.
   */
  begin(redirectUri: string): { url: string; ticket: string }
  /** Checks what Google sent back, and asks it whose account that was. */
  finish(query: URLSearchParams, ticket: string | null, redirectUri: string): Promise<GoogleOutcome>
}

function random(): string {
  return randomBytes(32).toString('base64url')
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** The part of an address after the @, in lower case. */
function domainOf(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase()
}

/** What an ID token says about the account. */
function readClaims(idToken: unknown): Record<string, unknown> | null {
  const payload = typeof idToken === 'string' ? idToken.split('.')[1] : undefined
  if (!payload) return null
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof claims === 'object' && claims !== null ? (claims as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function createGoogleSignIn(options: {
  clientId: string
  clientSecret: string
  /** The Google Workspace domains that count as the school. */
  domains: readonly string[]
  now?: Clock
  /** Stands in for fetch in tests. */
  fetch?: typeof fetch
  /** Where problems worth an operator's attention go. */
  log?: (message: string) => void
}): GoogleSignIn {
  const { clientId, clientSecret, domains } = options
  const now = options.now ?? Date.now
  const request = options.fetch ?? fetch
  const log = options.log ?? console.error
  const failed: GoogleOutcome = { ok: false, reason: 'failed' }

  return {
    begin(redirectUri) {
      const state = random()
      const nonce = random()
      const verifier = random()
      const url = new URL(AUTHORIZE_URL)
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        // Just who they are. No access to anything in the account.
        scope: 'openid email',
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        // A hint about which accounts to offer. Anyone can change it in the
        // address bar, so the check that counts is the one in finish().
        hd: domains.length === 1 ? domains[0] : '*',
        // Always ask which account, so a personal one isn't picked silently.
        prompt: 'select_account',
      }).toString()
      return { url: url.toString(), ticket: [state, nonce, verifier].join('.') }
    },

    async finish(query, ticket, redirectUri) {
      const [state, nonce, verifier] = ticket?.split('.') ?? []
      const returned = query.get('state')
      // Not the browser that started this, or it started too long ago.
      if (!state || !nonce || !verifier || !returned || !same(state, returned)) return failed
      const problem = query.get('error')
      if (problem === 'access_denied') return { ok: false, reason: 'cancelled' }
      if (problem) {
        log(`Google sent a sign-in back with an error: ${JSON.stringify(problem.slice(0, 80))}`)
        return failed
      }
      const code = query.get('code')
      if (!code) return failed

      let reply: Record<string, unknown>
      try {
        const response = await request(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: verifier,
          }).toString(),
          signal: AbortSignal.timeout(TOKEN_TIMEOUT),
        })
        reply = (await response.json()) as Record<string, unknown>
        if (!response.ok) {
          log(`Google turned down a sign-in: ${String(reply.error)} (${String(reply.error_description)})`)
          return failed
        }
      } catch (error) {
        log(`Could not reach Google to finish a sign-in: ${String(error)}`)
        return failed
      }

      // The token came straight from Google over TLS, in answer to a request
      // made with the client secret, so its signature isn't checked: Google's
      // guide says that's sound for this flow. What it says is checked.
      const claims = readClaims(reply.id_token)
      if (
        !claims ||
        typeof claims.iss !== 'string' ||
        !ISSUERS.includes(claims.iss) ||
        claims.aud !== clientId ||
        typeof claims.exp !== 'number' ||
        claims.exp * 1000 <= now() ||
        typeof claims.nonce !== 'string' ||
        !same(claims.nonce, nonce)
      ) {
        return failed
      }

      // Only an account that belongs to an organization has `hd`, and it says
      // which one. A personal Gmail account has none.
      const { hd, email } = claims
      if (typeof hd !== 'string' || !domains.includes(hd.toLowerCase())) {
        // A school address that Google files under some other organization is
        // worth a line. If that's how the school is set up, nobody can get in
        // until that organization is added to the domains.
        if (typeof email === 'string' && domains.includes(domainOf(email))) {
          const organization = typeof hd === 'string' ? JSON.stringify(hd) : 'no organization'
          log(
            `Turned away a Google account with a school address. Google files it under ${organization}, not ${domains.join(' or ')}.`,
          )
        }
        return { ok: false, reason: 'wrong-account' }
      }
      if (claims.email_verified !== true || typeof email !== 'string') return failed
      return { ok: true, email }
    },
  }
}
