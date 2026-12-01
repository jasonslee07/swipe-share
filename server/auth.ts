import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { User } from '../shared/api.ts'
import {
  CODE_LENGTH,
  CODE_MAX_TRIES,
  CODE_RESEND_GAP,
  CODE_TTL,
  NAME_MAX,
} from '../shared/rules.ts'
import type { Db } from './db.ts'
import { newId, sha256 } from './util.ts'

const SESSION_TTL = 90 * 24 * 60 * 60_000

export type SchoolEmail = {
  /** The account key. One per student, whichever alias they typed. */
  account: string
  /** The address as typed, or as Google gave it. A code goes here. */
  address: string
}

/**
 * Accepts an address at one of the school's domains. The domains are treated
 * as aliases of one mailbox (jdoe@umd.edu and jdoe@terpmail.umd.edu are the
 * same student), and so is anything after a "+".
 */
export function parseSchoolEmail(input: unknown, domains: readonly string[]): SchoolEmail | null {
  if (typeof input !== 'string') return null
  const address = input.trim().toLowerCase()
  if (address.length > 254) return null
  const match = /^([a-z0-9][a-z0-9._-]*)(?:\+[a-z0-9._+-]*)?@([a-z0-9.-]+)$/.exec(address)
  if (!match) return null
  const [, id, domain] = match
  if (!domains.includes(domain)) return null
  return { account: `${id}@${domains[0]}`, address }
}

/** A first name as the user typed it, tidied. Null if it isn't usable. */
export function cleanName(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const name = input.normalize('NFC').replace(/\s+/g, ' ').trim()
  if (name.length === 0 || name.length > NAME_MAX) return null
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(name)) return null
  return name
}

function codeHash(account: string, code: string): string {
  return sha256(`${account}:${code}`)
}

export type IssuedCode = { ok: true; code: string } | { ok: false; retryIn: number }

/** Replaces any earlier code for the account. */
export function issueCode(db: Db, account: string, now: number): IssuedCode {
  const last = db.prepare('SELECT sent_at FROM login_codes WHERE email = ?').get(account) as
    | { sent_at: number }
    | undefined
  if (last && now - last.sent_at < CODE_RESEND_GAP) {
    return { ok: false, retryIn: CODE_RESEND_GAP - (now - last.sent_at) }
  }
  const code = String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0')
  db.prepare(
    `INSERT INTO login_codes (email, code_hash, tries, sent_at, expires_at)
     VALUES (?, ?, 0, ?, ?)
     ON CONFLICT (email) DO UPDATE SET
       code_hash = excluded.code_hash,
       tries = 0,
       sent_at = excluded.sent_at,
       expires_at = excluded.expires_at`,
  ).run(account, codeHash(account, code), now, now + CODE_TTL)
  return { ok: true, code }
}

export type CodeCheck = 'ok' | 'wrong' | 'expired' | 'locked'

/** Drops a code that never reached its inbox, so the next one isn't held back. */
export function forgetCode(db: Db, account: string) {
  db.prepare('DELETE FROM login_codes WHERE email = ?').run(account)
}

/** A code works once. After CODE_MAX_TRIES wrong guesses it stops working at all. */
export function checkCode(db: Db, account: string, code: string, now: number): CodeCheck {
  const row = db
    .prepare('SELECT code_hash, tries, expires_at FROM login_codes WHERE email = ?')
    .get(account) as { code_hash: string; tries: number; expires_at: number } | undefined
  if (!row || row.expires_at <= now) return 'expired'
  if (row.tries >= CODE_MAX_TRIES) return 'locked'

  const given = Buffer.from(codeHash(account, code))
  const expected = Buffer.from(row.code_hash)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    db.prepare('UPDATE login_codes SET tries = tries + 1 WHERE email = ?').run(account)
    return row.tries + 1 >= CODE_MAX_TRIES ? 'locked' : 'wrong'
  }

  db.prepare('DELETE FROM login_codes WHERE email = ?').run(account)
  return 'ok'
}

type UserRow = { id: string; email: string; name: string }

// What a user sees as "their email" is the address they signed in with, not the account key.
const USER_COLUMNS = `users.id, COALESCE(NULLIF(users.address, ''), users.email) AS email, users.name`

/** Finds the account for a school email, making it on first sign-in. */
export function findOrCreateUser(db: Db, email: SchoolEmail, now: number): User {
  const existing = db.prepare('SELECT id, name FROM users WHERE email = ?').get(email.account) as
    | { id: string; name: string }
    | undefined
  if (existing) {
    db.prepare('UPDATE users SET address = ? WHERE id = ?').run(email.address, existing.id)
    return { id: existing.id, email: email.address, name: existing.name }
  }
  const user: User = { id: newId(), email: email.address, name: '' }
  db.prepare(
    'INSERT INTO users (id, email, address, name, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(user.id, email.account, email.address, user.name, now)
  return user
}

export function renameUser(db: Db, userId: string, name: string) {
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, userId)
}

export function deleteUser(db: Db, userId: string) {
  db.prepare('DELETE FROM users WHERE id = ?').run(userId)
}

/** Returns the token to put in the cookie. Only its hash is stored. */
export function createSession(db: Db, userId: string, now: number): string {
  const token = randomBytes(32).toString('base64url')
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
  ).run(sha256(token), userId, now, now + SESSION_TTL)
  return token
}

export function sessionUser(db: Db, token: string, now: number): User | null {
  const row = db
    .prepare(
      `SELECT ${USER_COLUMNS}
       FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
    )
    .get(sha256(token), now) as UserRow | undefined
  return row ? { ...row } : null
}

export function endSession(db: Db, token: string) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token))
}

export function pruneAuth(db: Db, now: number) {
  db.prepare('DELETE FROM login_codes WHERE expires_at <= ?').run(now)
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now)
}
