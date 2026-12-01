import assert from 'node:assert/strict'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import { watchForChanges } from './watch.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A folder with one file in it, being watched. */
function setup(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'swipeshare-watch-'))
  mkdirSync(path.join(folder, 'nested'))
  const file = path.join(folder, 'nested', 'code.ts')
  writeFileSync(file, 'export const a = 1\n')

  const changed: string[] = []
  const watcher = watchForChanges(
    [folder],
    (name) => changed.push(path.basename(name)),
    (name) => name.endsWith('.log'),
  )
  t.after(() => {
    watcher.close()
    rmSync(folder, { recursive: true, force: true })
  })

  /** Waits for `count` changes to be reported, then a bit longer for any that shouldn't be. */
  async function settle(count: number) {
    for (let i = 0; i < 100 && changed.length < count; i++) await sleep(10)
    await sleep(150)
  }

  return { folder, file, changed, settle }
}

test('editing a file is a change', async (t) => {
  const { file, changed, settle } = setup(t)
  appendFileSync(file, 'export const b = 2\n')
  await settle(1)
  assert.deepEqual(changed, ['code.ts'])
})

test('a file that was only read or touched, not edited, is not a change', async (t) => {
  const { file, changed, settle } = setup(t)
  // Give the file a modified time in whole seconds, so it can be set again exactly.
  const modified = Math.floor(Date.now() / 1000) - 60
  utimesSync(file, modified, modified)
  await settle(1)
  changed.length = 0

  // Move only the "last accessed" time, three hours back. Every system
  // reports that as a file event.
  utimesSync(file, modified - 3 * 60 * 60, modified)
  // Windows then moves it forward again on the next read, and reports that too.
  readFileSync(file)
  await settle(0)

  assert.deepEqual(changed, [])
})

test('a new file and a deleted file are changes', async (t) => {
  const { folder, file, changed, settle } = setup(t)
  writeFileSync(path.join(folder, 'new.ts'), 'export {}\n')
  await settle(1)
  assert.deepEqual(changed, ['new.ts'])

  rmSync(file)
  await settle(2)
  assert.deepEqual(changed, ['new.ts', 'code.ts'])
})

test('ignored files never count', async (t) => {
  const { folder, changed, settle } = setup(t)
  writeFileSync(path.join(folder, 'debug.log'), 'noise\n')
  await settle(0)
  assert.deepEqual(changed, [])
})
