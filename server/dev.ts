import { createServer } from 'node:http'
import { createServer as createVite } from 'vite'
import viteConfig from '../vite.config.ts'
import { createApp } from './app.ts'
import { loadConfig, loadEnvFile } from './config.ts'
import { openDb } from './db.ts'
import { createGoogleSignIn } from './google.ts'
import { consoleMailer, smtpMailer } from './mail.ts'
import { createPush } from './push.ts'

// Development entry: the API and Vite's dev server on one port, so the app
// runs the same way it does in production (same origin, no proxy).
// `pnpm dev` runs this through scripts/dev.ts, which restarts it when server
// code changes.

loadEnvFile()
const config = loadConfig(process.env, { port: 5173, host: '127.0.0.1' })
const db = openDb(config.dbPath)
const app = createApp({
  db,
  config,
  // Without SMTP set up, sign-in codes are printed in this terminal.
  mailer: config.smtpUrl ? smtpMailer(config.smtpUrl, config.mailFrom) : consoleMailer(),
  // Only if its credentials are in .env. Then it takes the place of the codes, as it does when deployed.
  google: config.google
    ? createGoogleSignIn({ ...config.google, domains: config.emailDomains })
    : null,
  push: createPush(db, config.vapidSubject),
})

const server = createServer()
const vite = await createVite({
  ...viteConfig,
  // The config is imported above rather than found and loaded by Vite, so a
  // change to it restarts this whole process like any other server file.
  configFile: false,
  appType: 'spa',
  server: { middlewareMode: true, hmr: { server } },
})

server.on('request', (req, res) => {
  app
    .handle(req, res)
    .then((handled) => {
      if (!handled) vite.middlewares(req, res)
    })
    .catch((error) => {
      console.error(error)
      res.destroy()
    })
})

server.listen(config.port, config.host, () => {
  console.log(`\n  SwipeShare is running at http://localhost:${config.port}`)
  if (config.google) console.log('  Signing in goes through Google.')
  else if (!config.smtpUrl) console.log('  Sign-in codes will be printed here.')
  console.log()
})

let closing = false

async function shutDown() {
  if (closing) return
  closing = true
  app.close()
  await vite.close()
  server.close()
  server.closeAllConnections()
  db.close()
  process.exit(0)
}
process.on('SIGINT', shutDown)
process.on('SIGTERM', shutDown)
// Started by scripts/dev.ts, and it's gone: nothing would ever stop this otherwise.
process.on('disconnect', shutDown)
