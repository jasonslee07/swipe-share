// `pnpm dev`: runs the development server and restarts it when server code
// changes. The app itself (src/) is hot-reloaded by Vite and never needs this.
//
// Node's own --watch flag isn't used because it restarts on any file event,
// including a file merely being read. See watch.ts.

import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import { watchForChanges } from './watch.ts'

const WATCHED = ['server', 'shared', 'vite.config.ts']
const SETTLE = 150 // ms; saving several files at once should restart once

let server: ChildProcess | null = null
let restartWanted = false
let stopping = false
let timer: NodeJS.Timeout | undefined

function start() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/dev.ts'], {
    // The extra channel is how the server notices if this process goes away
    // without getting to stop it, so it doesn't linger and hold the port.
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  })
  server.on('exit', (code) => {
    server = null
    if (stopping) process.exit(code ?? 0)
    if (restartWanted) {
      restartWanted = false
      start()
    } else if (code === 0) {
      process.exit(0)
    } else {
      console.log('\n  The server stopped. Save a file in server/ or shared/ to start it again.')
    }
  })
}

function restart(file: string) {
  clearTimeout(timer)
  timer = setTimeout(() => {
    console.log(`\n  ${file} changed. Restarting the server.`)
    if (!server) return start()
    restartWanted = true
    server.kill()
  }, SETTLE)
}

watchForChanges(WATCHED, restart, (file) => !file.endsWith('.ts') || file.endsWith('.test.ts'))

// Ctrl+C reaches the server too, and it shuts itself down. Wait for it.
process.on('SIGINT', () => {
  stopping = true
  if (!server) process.exit(0)
})
process.on('SIGTERM', () => {
  stopping = true
  if (server) server.kill()
  else process.exit(0)
})

start()
