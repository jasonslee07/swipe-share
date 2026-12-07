import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CODE_MAX_TRIES, CODE_RESEND_GAP, CODE_TTL } from '../shared/rules.ts'
import {
  checkCode,
  cleanName,
  createSession,
  endSession,
  findOrCreateUser,
  issueCode,
  parseEmail,
  sessionUser,
} from './auth.ts'
import { openDb } from './db.ts'

const DOMAINS = ['umd.edu', 'terpmail.umd.edu']
const T0 = 1_800_000_000_000

function email(address: string) {
  const parsed = parseEmail(address, DOMAINS)
  assert.ok(parsed)
  return parsed
}

function issue(db: ReturnType<typeof openDb>, account: string, now: number): string {
  const issued = issueCode(db, account, now)
  assert.ok(issued.ok)
  return issued.code
}

test('accepts both UMD domains as the same account', () => {
  const a = parseEmail('testudo@umd.edu', DOMAINS)
  const b = parseEmail('  Testudo@TERPmail.umd.edu ', DOMAINS)
  assert.equal(a?.account, 'testudo@umd.edu')
  assert.equal(b?.account, 'testudo@umd.edu')
  // The code still goes to the address they typed.
  assert.equal(b?.address, 'testudo@terpmail.umd.edu')
})

test('at the school, a +tag does not make a second account', () => {
  const tagged = parseEmail('testudo+two@terpmail.umd.edu', DOMAINS)
  assert.equal(tagged?.account, 'testudo@umd.edu')
  assert.equal(tagged?.address, 'testudo+two@terpmail.umd.edu')
})

test('an address from anywhere else is an account of its own', () => {
  const outside = [
    'testudo@gmail.com',
    'someone.else@towson.edu',
    // Close to the school's domains, but not them, so not folded into a student's account.
    'testudo@cs.umd.edu',
    'testudo@umd.edu.evil.com',
    'testudo@notumd.edu',
    // Rarer characters that mail services do allow.
    "o'brien_42@mail.example.co.uk",
  ]
  for (const address of outside) {
    assert.deepEqual(parseEmail(address, DOMAINS), { account: address, address }, address)
  }
  // Tidied up the same way the school's are.
  assert.deepEqual(parseEmail('  Testudo@Gmail.com ', DOMAINS), {
    account: 'testudo@gmail.com',
    address: 'testudo@gmail.com',
  })
})

test('away from the school, a +tag is a different account', () => {
  // Only some mail services deliver these to the same person, so it isn't assumed.
  const plain = parseEmail('testudo@gmail.com', DOMAINS)
  const tagged = parseEmail('testudo+two@gmail.com', DOMAINS)
  assert.equal(tagged?.account, 'testudo+two@gmail.com')
  assert.notEqual(tagged?.account, plain?.account)
})

test('what is not an email address is refused', () => {
  const rejected = [
    'testudo',
    'testudo@',
    '@gmail.com',
    '@umd.edu',
    'umd.edu',
    'test udo@gmail.com',
    'test udo@umd.edu',
    'testudo@umd.edu@evil.com',
    // Nowhere mail can go: no dot, or a dot in the wrong place.
    'testudo@gmail',
    'testudo@gmail..com',
    'testudo@.gmail.com',
    'testudo@gmail.com.',
    'testudo@-gmail.com',
    // More than an address.
    'Testudo <testudo@gmail.com>',
    'testudo@gmail.com, mallory@example.com',
    'testudo@gmail.com\nBcc: mallory',
    `${'x'.repeat(250)}@gmail.com`,
    // The school's own IDs are plainer than what other places allow.
    "o'brien@umd.edu",
    '',
    null,
    42,
  ]
  for (const input of rejected) {
    assert.equal(parseEmail(input, DOMAINS), null, String(input))
  }
})

test('a code signs in once', () => {
  const db = openDb(':memory:')
  const code = issue(db, 'testudo@umd.edu', T0)
  assert.match(code, /^\d{6}$/)
  assert.equal(checkCode(db, 'testudo@umd.edu', code, T0 + 1000), 'ok')
  assert.equal(checkCode(db, 'testudo@umd.edu', code, T0 + 2000), 'expired')
})

test('a code only works for the account it was sent to', () => {
  const db = openDb(':memory:')
  const code = issue(db, 'testudo@umd.edu', T0)
  issue(db, 'other@umd.edu', T0)
  assert.notEqual(checkCode(db, 'other@umd.edu', code, T0 + 1000), 'ok')
})

test('a code expires', () => {
  const db = openDb(':memory:')
  const code = issue(db, 'testudo@umd.edu', T0)
  assert.equal(checkCode(db, 'testudo@umd.edu', code, T0 + CODE_TTL), 'expired')
})

test('too many wrong guesses lock the code, even for the right guess', () => {
  const db = openDb(':memory:')
  const code = issue(db, 'testudo@umd.edu', T0)
  const wrong = code === '000000' ? '111111' : '000000'
  for (let i = 1; i < CODE_MAX_TRIES; i++) {
    assert.equal(checkCode(db, 'testudo@umd.edu', wrong, T0 + i), 'wrong')
  }
  assert.equal(checkCode(db, 'testudo@umd.edu', wrong, T0 + 10), 'locked')
  assert.equal(checkCode(db, 'testudo@umd.edu', code, T0 + 11), 'locked')
})

test('a new code replaces the old one and resets the guesses', () => {
  const db = openDb(':memory:')
  const first = issue(db, 'testudo@umd.edu', T0)
  for (let i = 0; i < CODE_MAX_TRIES; i++) checkCode(db, 'testudo@umd.edu', 'nope', T0 + i)

  const second = issue(db, 'testudo@umd.edu', T0 + CODE_RESEND_GAP)
  if (first !== second) {
    assert.notEqual(checkCode(db, 'testudo@umd.edu', first, T0 + CODE_RESEND_GAP + 1), 'ok')
  }
  assert.equal(checkCode(db, 'testudo@umd.edu', second, T0 + CODE_RESEND_GAP + 2), 'ok')
})

test('codes cannot be requested back to back', () => {
  const db = openDb(':memory:')
  issue(db, 'testudo@umd.edu', T0)
  const again = issueCode(db, 'testudo@umd.edu', T0 + 5000)
  assert.deepEqual(again, { ok: false, retryIn: CODE_RESEND_GAP - 5000 })
  assert.ok(issueCode(db, 'testudo@umd.edu', T0 + CODE_RESEND_GAP).ok)
})

test('either address signs in to the same account, and shows the one that was typed', () => {
  const db = openDb(':memory:')
  const first = findOrCreateUser(db, email('testudo@umd.edu'), T0)
  assert.equal(first.name, '')
  assert.equal(first.email, 'testudo@umd.edu')
  const token = createSession(db, first.id, T0)

  const second = findOrCreateUser(db, email('Testudo+dining@terpmail.umd.edu'), T0 + 1000)

  assert.equal(second.id, first.id)
  assert.equal(second.email, 'testudo+dining@terpmail.umd.edu')
  assert.equal(sessionUser(db, token, T0 + 2000)?.email, 'testudo+dining@terpmail.umd.edu')
})

test('someone from outside the school gets an account of their own', () => {
  const db = openDb(':memory:')
  const student = findOrCreateUser(db, email('testudo@umd.edu'), T0)

  const guest = findOrCreateUser(db, email('testudo@gmail.com'), T0)

  assert.notEqual(guest.id, student.id)
  assert.equal(guest.email, 'testudo@gmail.com')
  // And finds it again the next time.
  assert.equal(findOrCreateUser(db, email('Testudo@Gmail.com'), T0 + 1000).id, guest.id)
})

test('a session finds its user until it is ended', () => {
  const db = openDb(':memory:')
  const user = findOrCreateUser(db, email('testudo@umd.edu'), T0)
  const token = createSession(db, user.id, T0)

  assert.equal(sessionUser(db, token, T0 + 1000)?.id, user.id)
  assert.equal(sessionUser(db, 'not-a-token', T0 + 1000), null)

  endSession(db, token)
  assert.equal(sessionUser(db, token, T0 + 2000), null)
})

test('a session expires eventually', () => {
  const db = openDb(':memory:')
  const user = findOrCreateUser(db, email('testudo@umd.edu'), T0)
  const token = createSession(db, user.id, T0)
  const year = 365 * 24 * 60 * 60_000
  assert.equal(sessionUser(db, token, T0 + year), null)
})

test('names are tidied, and junk is refused', () => {
  assert.equal(cleanName('  Jason  '), 'Jason')
  assert.equal(cleanName('Mary  Ann'), 'Mary Ann')
  assert.equal(cleanName("D'Angelo"), "D'Angelo")
  assert.equal(cleanName('José'), 'José')
  assert.equal(cleanName('지훈'), '지훈')
  assert.equal(cleanName(''), null)
  assert.equal(cleanName('   '), null)
  assert.equal(cleanName('x'.repeat(25)), null)
  assert.equal(cleanName('<b>hi</b>'), null)
  assert.equal(cleanName('12345'), null)
  assert.equal(cleanName(undefined), null)
})
