import path from 'node:path'

/** Reads .env into process.env if there is one. */
export function loadEnvFile() {
  try {
    process.loadEnvFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export type Config = {
  port: number
  /** Interface to listen on. Undefined means all of them. */
  host: string | undefined
  dbPath: string
  /** Email domains that count as the school. They're treated as one mailbox. */
  emailDomains: string[]
  /** Public origin, e.g. https://swipeshare.example. Null means "whatever Host says". */
  appUrl: string | null
  smtpUrl: string | null
  mailFrom: string
  /** Contact URL or mailto: that push services can reach the operator at. */
  vapidSubject: string
  /**
   * Behind a reverse proxy: the header it puts the visitor's address in, in
   * lower case. Null means no proxy, so the visitor is whoever connected.
   */
  clientIpHeader: string | null
  /** The app’s Google credentials. With them, people sign in through Google; without, by emailed code. */
  google: { clientId: string; clientSecret: string } | null
}

const REPOSITORY = 'https://github.com/jasonslee07/swipe-share'

/**
 * Push services want a way to reach whoever runs the server, and only accept
 * a mailto: address or a public https: URL for it.
 */
function contactFor(appUrl: string | null): string {
  if (!appUrl) return REPOSITORY
  const url = new URL(appUrl)
  return url.protocol === 'https:' && url.hostname !== 'localhost' ? appUrl : REPOSITORY
}

/** TRUST_PROXY is the name of a header. `1` is short for the usual one. */
function proxyHeader(value: string | undefined): string | null {
  const name = value?.trim().toLowerCase()
  if (!name) return null
  return name === '1' ? 'x-forwarded-for' : name
}

/** Half of the Google credentials is a mistake, and quietly using emailed codes instead would hide it. */
function googleClient(env: NodeJS.ProcessEnv) {
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  if (!clientId && !clientSecret) return null
  if (!clientId) throw new Error('GOOGLE_CLIENT_ID is missing. It goes with GOOGLE_CLIENT_SECRET.')
  if (!clientSecret) throw new Error('GOOGLE_CLIENT_SECRET is missing. It goes with GOOGLE_CLIENT_ID.')
  return { clientId, clientSecret }
}

export function loadConfig(
  env: NodeJS.ProcessEnv,
  defaults: { port: number; host: string | undefined },
): Config {
  const appUrl = env.APP_URL ? new URL(env.APP_URL).origin : null
  return {
    port: Number(env.PORT) || defaults.port,
    host: env.HOST || defaults.host,
    dbPath: env.DATABASE_PATH || path.join('data', 'swipeshare.db'),
    emailDomains: (env.EMAIL_DOMAINS || 'umd.edu,terpmail.umd.edu')
      .split(',')
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean),
    appUrl,
    smtpUrl: env.SMTP_URL || null,
    mailFrom: env.MAIL_FROM || 'SwipeShare <no-reply@localhost>',
    vapidSubject: env.VAPID_SUBJECT || contactFor(appUrl),
    clientIpHeader: proxyHeader(env.TRUST_PROXY),
    google: googleClient(env),
  }
}
