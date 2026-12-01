import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HallId } from '../shared/halls.ts'
import {
  CHECKIN_TTL,
  DONE_GRACE,
  MATCH_TTL,
  NOTE_MAX,
  REQUEST_TTL,
  RESULT_TTL,
} from '../shared/rules.ts'
import { findOrCreateUser, renameUser } from './auth.ts'
import { openDb } from './db.ts'
import { createMatching, MatchError } from './matching.ts'

function setup() {
  let t = 1_800_000_000_000
  const db = openDb(':memory:')
  const matching = createMatching(db, () => t)

  /** Adds a user and returns their id. */
  function user(name: string): string {
    const address = `${name.toLowerCase()}@umd.edu`
    const created = findOrCreateUser(db, { account: address, address }, t)
    renameUser(db, created.id, name)
    return created.id
  }

  return {
    matching,
    user,
    wait(ms: number) {
      t += ms
    },
    state(userId: string) {
      const state = matching.stateFor(userId)
      assert.ok(state)
      return state
    },
    /** The id of the request the user is currently part of. */
    requestOf(userId: string): string {
      const engagement = matching.stateFor(userId)?.engagement
      assert.ok(engagement)
      return engagement.id
    },
    hall(id: HallId) {
      const hall = matching.halls().find((h) => h.id === id)
      assert.ok(hall)
      return hall
    },
  }
}

function fails(code: string, run: () => unknown) {
  assert.throws(run, (error) => error instanceof MatchError && error.code === code)
}

test('a request reaches donors at that hall and nobody else', () => {
  const { matching, user, state } = setup()
  const asker = user('Ada')
  const here = user('Ben')
  const elsewhere = user('Cy')
  const offline = user('Di')
  matching.checkIn(here, 'south')
  matching.checkIn(elsewhere, '251')

  const outcome = matching.createRequest(asker, 'south')

  assert.deepEqual(
    outcome.notices.map((n) => n.userId),
    [here],
  )
  assert.equal(outcome.notices[0].title, 'Ada needs a swipe at South Campus')
  assert.deepEqual(
    state(here).waiting.map((w) => w.name),
    ['Ada'],
  )
  assert.deepEqual(state(elsewhere).waiting, [])
  assert.deepEqual(state(offline).waiting, [])
  assert.equal(state(asker).engagement?.status, 'open')
  assert.equal(state(asker).engagement?.partner, null)
})

test('a donor who checks in later sees a request that is already open', () => {
  const { matching, user, state } = setup()
  const asker = user('Ada')
  const late = user('Ben')
  matching.createRequest(asker, 'yahentamitsi')

  matching.checkIn(late, 'yahentamitsi')

  assert.equal(state(late).waiting.length, 1)
})

test('accepting pairs the two and tells the requester where to meet', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')

  const outcome = matching.accept(donor, requestOf(asker))

  assert.equal(outcome.notices.length, 1)
  assert.equal(outcome.notices[0].userId, asker)
  assert.equal(outcome.notices[0].title, 'Ben is swiping you in')
  assert.match(outcome.notices[0].body, /South Campus/)

  const mine = state(asker).engagement
  assert.equal(mine?.status, 'matched')
  assert.equal(mine?.role, 'requester')
  assert.equal(mine?.partner?.name, 'Ben')

  const theirs = state(donor).engagement
  assert.equal(theirs?.role, 'donor')
  assert.equal(theirs?.partner?.name, 'Ada')
})

test('only the first donor to accept gets the request', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const first = user('Ben')
  const second = user('Cy')
  matching.checkIn(first, 'south')
  matching.checkIn(second, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)

  matching.accept(first, id)

  fails('taken', () => matching.accept(second, id))
  assert.equal(state(asker).engagement?.partner?.name, 'Ben')
  assert.equal(state(second).engagement, null)
  assert.deepEqual(state(second).waiting, [])
})

test('accepting twice is harmless', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)

  matching.accept(donor, id)
  matching.accept(donor, id)

  assert.equal(state(donor).engagement?.status, 'matched')
})

test('a donor has to be checked in at the hall to accept', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  const elsewhere = user('Ben')
  const nowhere = user('Cy')
  matching.checkIn(elsewhere, '251')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)

  fails('not_here', () => matching.accept(elsewhere, id))
  fails('not_here', () => matching.accept(nowhere, id))
})

test('nobody can accept their own request', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  matching.createRequest(asker, 'south')
  fails('bad_request', () => matching.accept(asker, requestOf(asker)))
})

test('one thing at a time: no second request, no check-in while asking', () => {
  const { matching, user } = setup()
  const asker = user('Ada')
  matching.createRequest(asker, 'south')

  fails('busy', () => matching.createRequest(asker, '251'))
  fails('busy', () => matching.checkIn(asker, 'south'))
})

test('a donor who is mid-swipe is not offered or given another request', () => {
  const { matching, user, state, requestOf, hall } = setup()
  const first = user('Ada')
  const second = user('Eve')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(first, 'south')
  matching.accept(donor, requestOf(first))

  const outcome = matching.createRequest(second, 'south')

  assert.deepEqual(outcome.notices, [])
  assert.equal(hall('south').donors, 0)
  fails('busy', () => matching.accept(donor, requestOf(second)))
  assert.equal(state(second).engagement?.status, 'open')
})

test('asking for a swipe ends your own check-in', () => {
  const { matching, user, state, hall } = setup()
  const person = user('Ada')
  matching.checkIn(person, 'south')
  assert.equal(hall('south').donors, 1)

  matching.createRequest(person, 'south')

  assert.equal(state(person).checkin, null)
  assert.equal(hall('south').donors, 0)
})

test('the swipe is complete once both confirm', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)

  matching.done(donor, id)
  assert.equal(state(asker).engagement?.status, 'matched')
  assert.equal(state(asker).engagement?.partnerDone, true)
  assert.equal(state(donor).engagement?.done, true)

  matching.done(asker, id)
  assert.equal(state(asker).engagement?.status, 'completed')
  assert.equal(state(donor).engagement?.status, 'completed')
  assert.equal(state(donor).me.given, 1)
  assert.equal(state(asker).me.received, 1)
  // A pass was used, so the donor is no longer listed.
  assert.equal(state(donor).checkin, null)
})

test('one confirmation is enough after a few minutes', () => {
  const { matching, user, state, requestOf, wait } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)
  matching.done(asker, id)

  wait(DONE_GRACE - 1000)
  matching.sweep()
  assert.equal(state(donor).engagement?.status, 'matched')

  wait(1000)
  const outcome = matching.sweep()
  assert.equal(state(donor).engagement?.status, 'completed')
  assert.deepEqual(outcome.affected.sort(), [asker, donor].sort())
})

test('a request nobody takes lapses, and the requester is told', () => {
  const { matching, user, state, wait, hall } = setup()
  const asker = user('Ada')
  matching.createRequest(asker, 'south')

  wait(REQUEST_TTL - 1000)
  assert.deepEqual(matching.sweep().affected, [])
  assert.equal(hall('south').waiting, 1)

  wait(1000)
  const outcome = matching.sweep()

  assert.deepEqual(outcome.affected, [asker])
  assert.equal(outcome.notices[0].userId, asker)
  assert.equal(outcome.notices[0].title, 'No one picked up your request')
  assert.equal(hall('south').waiting, 0)
  const engagement = state(asker).engagement
  assert.equal(engagement?.status, 'expired')
  assert.equal(engagement?.endedBy, 'timeout')
})

test('a lapsed request cannot be accepted, even before the sweep runs', () => {
  const { matching, user, requestOf, wait } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  wait(REQUEST_TTL / 2)
  matching.checkIn(donor, 'south')
  wait(REQUEST_TTL / 2)

  fails('gone', () => matching.accept(donor, id))
})

test('a match nobody confirms times out for both', () => {
  const { matching, user, state, requestOf, wait } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  matching.accept(donor, requestOf(asker))

  wait(MATCH_TTL)
  matching.sweep()

  assert.equal(state(asker).engagement?.status, 'expired')
  assert.equal(state(donor).engagement?.status, 'expired')
  assert.equal(state(donor).me.given, 0)
})

test('cancelling an open request takes it off donors’ lists', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')

  const outcome = matching.cancel(asker, requestOf(asker))

  assert.deepEqual(outcome.notices, [])
  assert.ok(outcome.affected.includes(donor))
  assert.deepEqual(state(donor).waiting, [])
  // They cancelled it themselves, so there's no result screen to show.
  assert.equal(state(asker).engagement, null)
})

test('cancelling after a match tells the donor', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)

  const outcome = matching.cancel(asker, id)

  assert.equal(outcome.notices[0].userId, donor)
  assert.equal(outcome.notices[0].title, 'Ada cancelled')
  const engagement = state(donor).engagement
  assert.equal(engagement?.status, 'cancelled')
  assert.equal(engagement?.endedBy, 'requester')
  // The donor never used a pass, so they're still listed.
  assert.equal(state(donor).checkin?.hallId, 'south')
})

test('only the requester can cancel', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  const stranger = user('Cy')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)

  fails('not_found', () => matching.cancel(donor, id))
  fails('not_found', () => matching.cancel(stranger, id))
  fails('not_found', () => matching.done(stranger, id))
  fails('not_found', () => matching.setNote(stranger, id, 'hi'))
})

test('a request cannot be cancelled once the donor says the swipe happened', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)
  matching.done(donor, id)

  fails('bad_request', () => matching.cancel(asker, id))
})

test('when a donor backs out, the request reopens for everyone else', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const flaky = user('Ben')
  const steady = user('Cy')
  matching.checkIn(flaky, 'south')
  matching.checkIn(steady, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(flaky, id)

  const outcome = matching.release(flaky, id)

  const told = outcome.notices.map((n) => [n.userId, n.title])
  assert.deepEqual(told, [
    [asker, 'Ben had to back out'],
    [steady, 'Ada needs a swipe at South Campus'],
  ])
  const engagement = state(asker).engagement
  assert.equal(engagement?.status, 'open')
  assert.equal(engagement?.reopened, true)
  assert.equal(engagement?.partner, null)
  assert.equal(state(steady).waiting.length, 1)

  // The donor who backed out is off the list and isn't offered it again.
  assert.equal(state(flaky).engagement, null)
  assert.equal(state(flaky).checkin, null)
  matching.checkIn(flaky, 'south')
  assert.deepEqual(state(flaky).waiting, [])
  fails('gone', () => matching.accept(flaky, id))

  matching.accept(steady, id)
  assert.equal(state(asker).engagement?.partner?.name, 'Cy')
})

test('a reopened request gets a fresh window', () => {
  const { matching, user, state, requestOf, wait } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  wait(REQUEST_TTL - 60_000)
  matching.accept(donor, id)
  wait(5 * 60_000)

  matching.release(donor, id)
  wait(REQUEST_TTL - 1000)
  matching.sweep()

  assert.equal(state(asker).engagement?.status, 'open')
})

test('a donor cannot back out once the requester says they are in', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)
  matching.done(asker, id)

  fails('bad_request', () => matching.release(donor, id))
})

test('a check-in lapses on its own', () => {
  const { matching, user, state, wait, hall } = setup()
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  assert.equal(state(donor).checkin?.hallId, 'south')

  wait(CHECKIN_TTL)
  const outcome = matching.sweep()

  assert.deepEqual(outcome.affected, [donor])
  assert.equal(state(donor).checkin, null)
  assert.equal(hall('south').donors, 0)
})

test('checking in somewhere else moves the donor', () => {
  const { matching, user, hall } = setup()
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.checkIn(donor, '251')

  assert.equal(hall('south').donors, 0)
  assert.equal(hall('251').donors, 1)
})

test('hall counts follow what is happening', () => {
  const { matching, user, requestOf, hall } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  assert.deepEqual(hall('south'), { id: 'south', donors: 0, waiting: 0 })

  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  assert.deepEqual(hall('south'), { id: 'south', donors: 1, waiting: 1 })

  matching.accept(donor, requestOf(asker))
  assert.deepEqual(hall('south'), { id: 'south', donors: 0, waiting: 0 })
  assert.deepEqual(hall('251'), { id: '251', donors: 0, waiting: 0 })
})

test('a result screen stays until dismissed, or for a while', () => {
  const { matching, user, state, requestOf, wait } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(donor, id)
  matching.done(asker, id)
  matching.done(donor, id)

  matching.dismiss(asker, id)
  assert.equal(state(asker).engagement, null)
  assert.equal(state(donor).engagement?.status, 'completed')

  wait(RESULT_TTL)
  assert.equal(state(donor).engagement, null)
})

test('an active request cannot be dismissed', () => {
  const { matching, user, requestOf } = setup()
  const asker = user('Ada')
  matching.createRequest(asker, 'south')
  fails('bad_request', () => matching.dismiss(asker, requestOf(asker)))
})

test('asking again replaces an old result', () => {
  const { matching, user, state, wait } = setup()
  const asker = user('Ada')
  matching.createRequest(asker, 'south')
  wait(REQUEST_TTL)
  matching.sweep()
  assert.equal(state(asker).engagement?.status, 'expired')

  matching.createRequest(asker, '251')

  const engagement = state(asker).engagement
  assert.equal(engagement?.status, 'open')
  assert.equal(engagement?.hallId, '251')
})

test('notes reach the other person, trimmed to size', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)

  matching.setNote(asker, id, '  red   backpack\n')
  matching.accept(donor, id)
  matching.setNote(donor, id, 'x'.repeat(NOTE_MAX + 20))

  assert.equal(state(donor).engagement?.partner?.note, 'red backpack')
  assert.equal(state(asker).engagement?.note, 'red backpack')
  assert.equal(state(asker).engagement?.partner?.note.length, NOTE_MAX)
  fails('bad_request', () => matching.setNote(asker, id, 42))
})

test('a donor’s note does not carry over to the next donor', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const first = user('Ben')
  const second = user('Cy')
  matching.checkIn(first, 'south')
  matching.checkIn(second, 'south')
  matching.createRequest(asker, 'south')
  const id = requestOf(asker)
  matching.accept(first, id)
  matching.setNote(first, id, 'blue hat')
  matching.release(first, id)

  matching.accept(second, id)

  assert.equal(state(asker).engagement?.partner?.note, '')
})

test('unknown halls and requests are refused', () => {
  const { matching, user } = setup()
  const person = user('Ada')
  fails('bad_request', () => matching.createRequest(person, 'the-stamp'))
  fails('bad_request', () => matching.checkIn(person, undefined))
  fails('not_found', () => matching.accept(person, 'missing'))
})

test('withdrawing a requester cancels their match', () => {
  const { matching, user, state, requestOf } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  matching.accept(donor, requestOf(asker))

  const outcome = matching.withdraw(asker)

  assert.ok(outcome.affected.includes(donor))
  assert.equal(state(donor).engagement?.status, 'cancelled')
})

test('withdrawing a donor reopens the request and ends their check-in', () => {
  const { matching, user, state, requestOf, hall } = setup()
  const asker = user('Ada')
  const donor = user('Ben')
  matching.checkIn(donor, 'south')
  matching.createRequest(asker, 'south')
  matching.accept(donor, requestOf(asker))

  matching.withdraw(donor)

  assert.equal(state(asker).engagement?.status, 'open')
  assert.equal(state(donor).checkin, null)
  assert.equal(hall('south').donors, 0)
})
