import { createServer } from 'node:http'
import { createApp } from './app.ts'
import { loadConfig, loadEnvFile } from './config.ts'
import { openDb } from './db.ts'
import { createGoogleSignIn } from './google.ts'
import { consoleMailer, smtpMailer } from './mail.ts'
import { createPush } from './push.ts'
import { createStatic } from './static.ts'

// Production entry: the API and the built app (dist/) on one port.

loadEnvFile()
const config = loadConfig(process.env, { port: 3000, host: undefined })

// People sign in through Google if it’s set up, and with a code sent by email if not.
const google = config.google
  ? createGoogleSignIn({ ...config.google, domains: config.emailDomains })
  : null
const mailer = config.smtpUrl
  ? smtpMailer(config.smtpUrl, config.mailFrom)
  : process.env.MAIL_TO_CONSOLE === '1'
    ? consoleMailer()
    : null
if (!google && !mailer) {
  console.error(
    'Nobody could sign in: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or SMTP_URL. See .env.example.',
  )
  process.exit(1)
}

const db = openDb(config.dbPath)
const app = createApp({ db, config, mailer, google, push: createPush(db, config.vapidSubject) })
const serveStatic = createStatic('dist')

const server = createServer((req, res) => {
  app
    .handle(req, res)
    .then((handled) => (handled ? undefined : serveStatic(req, res)))
    .catch((error) => {
      console.error(error)
      res.destroy()
    })
})

server.listen(config.port, config.host, () => {
  console.log(`SwipeShare is listening on port ${config.port}`)
})

function shutDown() {
  app.close()
  server.close(() => {
    db.close()
    process.exit(0)
  })
  server.closeIdleConnections()
}
process.on('SIGINT', shutDown)
process.on('SIGTERM', shutDown)
