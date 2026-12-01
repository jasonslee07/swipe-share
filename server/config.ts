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
  /** Behind a reverse proxy: read the client address from X-Forwarded-For. */
  trustProxy: boolean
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
    vapidSubject: env.VAPID_SUBJECT || appUrl || 'https://github.com/jasonslee07/swipe-share',
    trustProxy: env.TRUST_PROXY === '1',
  }
}
