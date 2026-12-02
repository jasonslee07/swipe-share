import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createSession, findOrCreateUser, sessionUser } from './auth.ts'
import { migrate, MIGRATIONS, openDb } from './db.ts'
import { createMatching } from './matching.ts'

function version(db: DatabaseSync): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
}

test('a new database is at the newest schema', () => {
  const db = openDb(':memory:')
  assert.equal(version(db), MIGRATIONS.length)
})

test('a database from before the address column upgrades in place', () => {
  const db = new DatabaseSync(':memory:')
  migrate(db, 1)
  db.prepare(
    `INSERT INTO users (id, email, name, created_at) VALUES ('u1', 'testudo@umd.edu', 'Testudo', 1)`,
  ).run()

  migrate(db)

  assert.equal(version(db), MIGRATIONS.length)
  const token = createSession(db, 'u1', 1)
  // Nothing was typed since the upgrade, so the account key stands in.
  assert.deepEqual(sessionUser(db, token, 2), {
    id: 'u1',
    email: 'testudo@umd.edu',
    name: 'Testudo',
  })

  const email = { account: 'testudo@umd.edu', address: 'testudo@terpmail.umd.edu' }
  assert.equal(findOrCreateUser(db, email, 3).id, 'u1')
  assert.equal(sessionUser(db, token, 4)?.email, 'testudo@terpmail.umd.edu')
})

test('a database from before messages upgrades in place', () => {
  const db = new DatabaseSync(':memory:')
  migrate(db, 2)
  db.exec(
    `INSERT INTO users (id, email, name, created_at)
       VALUES ('u1', 'ada@umd.edu', 'Ada', 1), ('u2', 'ben@umd.edu', 'Ben', 1);
     INSERT INTO requests (id, hall_id, requester_id, donor_id, status, created_at, expires_at)
       VALUES ('r1', 'south', 'u1', 'u2', 'matched', 1, 1000)`,
  )

  migrate(db)

  assert.equal(version(db), MIGRATIONS.length)
  // A match that was under way during the upgrade carries on, and now the two can talk.
  const matching = createMatching(db, () => 2)
  const before = matching.stateFor('u1')?.engagement
  assert.deepEqual([before?.messages, before?.read, before?.partnerRead], [[], 0, 0])
  matching.say('u2', 'r1', 'first-message', 'On my way')
  assert.equal(matching.stateFor('u1')?.engagement?.messages[0].text, 'On my way')
})

test('reopening a database file keeps what is in it', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'swipeshare-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  // The folder for the file doesn't have to exist yet.
  const file = path.join(folder, 'nested', 'test.db')

  const first = openDb(file)
  const email = { account: 'testudo@umd.edu', address: 'testudo@umd.edu' }
  const user = findOrCreateUser(first, email, 1)
  first.close()

  const second = openDb(file)
  assert.equal(version(second), MIGRATIONS.length)
  assert.equal(findOrCreateUser(second, email, 2).id, user.id)
  second.close()
})
