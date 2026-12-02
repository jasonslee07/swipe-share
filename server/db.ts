import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

// Append only. Each entry runs once, in order; the index is stored in user_version.
export const MIGRATIONS = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE login_codes (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    sent_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE checkins (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    hall_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE requests (
    id TEXT PRIMARY KEY,
    hall_id TEXT NOT NULL,
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    donor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    matched_at INTEGER,
    requester_done_at INTEGER,
    donor_done_at INTEGER,
    ended_at INTEGER,
    ended_by TEXT,
    requester_note TEXT NOT NULL DEFAULT '',
    donor_note TEXT NOT NULL DEFAULT '',
    requester_seen INTEGER NOT NULL DEFAULT 0,
    donor_seen INTEGER NOT NULL DEFAULT 0,
    reopened INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX requests_by_hall ON requests (hall_id, status);
  CREATE INDEX requests_by_requester ON requests (requester_id, status);
  CREATE INDEX requests_by_donor ON requests (donor_id, status);

  -- Donors who accepted a request and then backed out. They aren't offered it again.
  CREATE TABLE passes (
    request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (request_id, user_id)
  ) STRICT;

  CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX push_by_user ON push_subscriptions (user_id);

  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  `,
  `
  -- users.email is the account key (jdoe@umd.edu). This is the address the
  -- person actually typed the last time they signed in, to show back to them.
  ALTER TABLE users ADD COLUMN address TEXT NOT NULL DEFAULT '';
  `,
  `
  -- What a matched pair say to each other. Deleted when the match ends.
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- Made up by the sender's app. Sending the same one again stores nothing new.
    key TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (request_id, sender_id, key)
  ) STRICT;

  -- The newest message from the other person that each side has seen.
  ALTER TABLE requests ADD COLUMN requester_read INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE requests ADD COLUMN donor_read INTEGER NOT NULL DEFAULT 0;
  `,
]

export function openDb(file: string): Db {
  if (file !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  }
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 3000')
  migrate(db)
  return db
}

/** Brings a database up to the newest schema, or to `target` if given. */
export function migrate(db: Db, target = MIGRATIONS.length) {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  for (let version = row.user_version; version < target; version++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[version])
      db.exec(`PRAGMA user_version = ${version + 1}`)
    })
  }
}

export function transaction<T>(db: Db, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row ? row.value : null
}

export function setMeta(db: Db, key: string, value: string) {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}
