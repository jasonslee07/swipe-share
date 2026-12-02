import type { SQLInputValue, StatementSync } from 'node:sqlite'
import type {
  AppState,
  Engagement,
  ErrorCode,
  HallStatus,
  Message,
  RequestStatus,
  Role,
  WaitingRequest,
} from '../shared/api.ts'
import type { Hall, HallId } from '../shared/halls.ts'
import { HALLS, hallById, isHallId } from '../shared/halls.ts'
import {
  CHECKIN_TTL,
  DONE_GRACE,
  MATCH_TTL,
  MESSAGE_MAX,
  NOTE_MAX,
  REQUEST_TTL,
  RESULT_TTL,
  THREAD_MAX,
} from '../shared/rules.ts'
import type { Db } from './db.ts'
import { transaction } from './db.ts'
import type { Clock } from './util.ts'
import { newId } from './util.ts'

export class MatchError extends Error {
  code: ErrorCode

  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
}

/** A push notification to send. */
export type Notice = {
  userId: string
  title: string
  body: string
  /** Notices with the same tag replace each other on the phone. */
  tag: string
  /** Not worth delivering after this many milliseconds. */
  ttl: number
  /** Tapping it opens the conversation, not just the app. */
  view?: 'chat'
}

/** What a change did, for whoever has to tell people about it. */
export type Outcome = {
  /** Users whose screen is now out of date. */
  affected: string[]
  notices: Notice[]
}

type RequestRow = {
  id: string
  hall_id: HallId
  requester_id: string
  donor_id: string | null
  status: RequestStatus
  created_at: number
  expires_at: number
  matched_at: number | null
  requester_done_at: number | null
  donor_done_at: number | null
  ended_at: number | null
  ended_by: Role | 'timeout' | null
  requester_note: string
  donor_note: string
  requester_seen: number
  donor_seen: number
  reopened: number
  requester_read: number
  donor_read: number
}

type MessageRow = {
  id: number
  sender_id: string
  key: string
  body: string
  created_at: number
}

type Params = SQLInputValue[] | [Record<string, SQLInputValue>]

function one<T>(statement: StatementSync, ...params: Params): T | undefined {
  return statement.get(...(params as SQLInputValue[])) as T | undefined
}

function many<T>(statement: StatementSync, ...params: Params): T[] {
  return statement.all(...(params as SQLInputValue[])) as T[]
}

/** What someone typed, as one tidy line: no control characters, no runs of spaces, no longer than `max`. */
function oneLine(input: string, max: number): string {
  const text = input
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // Counted in whole characters, so an emoji at the limit isn't cut in half.
  return [...text].slice(0, max).join('').trimEnd()
}

/** What an app may call one of its messages. */
const MESSAGE_KEY = /^[\w-]{8,40}$/

const notice = {
  needsSwipe: (name: string, hall: Hall) => ({
    title: `${name} needs a swipe at ${hall.short}`,
    body: 'Open SwipeShare to swipe them in.',
  }),
  accepted: (name: string, hall: Hall) => ({
    title: `${name} is swiping you in`,
    body: `Meet at ${hall.short}. ${hall.meet}.`,
  }),
  backedOut: (name: string) => ({
    title: `${name} had to back out`,
    body: 'Your request is open again.',
  }),
  cancelled: (name: string) => ({
    title: `${name} cancelled`,
    body: 'They don’t need a swipe anymore.',
  }),
  lapsed: (hall: Hall) => ({
    title: 'No one picked up your request',
    body: `No donor at ${hall.short} accepted in time.`,
  }),
  message: (name: string, text: string) => ({
    title: `Message from ${name}`,
    body: text,
  }),
}

export type Matching = ReturnType<typeof createMatching>

export function createMatching(db: Db, now: Clock) {
  const sql = {
    user: db.prepare(
      `SELECT id, COALESCE(NULLIF(address, ''), email) AS email, name FROM users WHERE id = ?`,
    ),
    totals: db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM requests WHERE donor_id = :user AND status = 'completed') AS given,
         (SELECT COUNT(*) FROM requests WHERE requester_id = :user AND status = 'completed') AS received`,
    ),
    request: db.prepare('SELECT * FROM requests WHERE id = ?'),
    asRequester: db.prepare(
      `SELECT * FROM requests WHERE requester_id = ? AND status IN ('open', 'matched')`,
    ),
    asDonor: db.prepare(`SELECT * FROM requests WHERE donor_id = ? AND status = 'matched'`),
    engagement: db.prepare(
      `SELECT * FROM requests
       WHERE ((requester_id = :user AND requester_seen = 0) OR (donor_id = :user AND donor_seen = 0))
         AND (status IN ('open', 'matched') OR ended_at > :since)
       ORDER BY status IN ('open', 'matched') DESC, created_at DESC
       LIMIT 1`,
    ),
    waiting: db.prepare(
      `SELECT r.id, u.name, r.created_at AS createdAt
       FROM requests r JOIN users u ON u.id = r.requester_id
       WHERE r.hall_id = :hall AND r.status = 'open' AND r.expires_at > :now
         AND r.requester_id != :user
         AND NOT EXISTS (SELECT 1 FROM passes p WHERE p.request_id = r.id AND p.user_id = :user)
       ORDER BY r.created_at`,
    ),
    checkin: db.prepare(
      'SELECT hall_id, expires_at FROM checkins WHERE user_id = ? AND expires_at > ?',
    ),
    usersAt: db.prepare('SELECT user_id FROM checkins WHERE hall_id = ? AND expires_at > ?'),
    // Donors at the hall who could take this request: not busy with another
    // one, and haven't already backed out of this one.
    donorsFor: db.prepare(
      `SELECT c.user_id FROM checkins c
       WHERE c.hall_id = :hall AND c.expires_at > :now AND c.user_id != :requester
         AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.donor_id = c.user_id AND r.status = 'matched')
         AND NOT EXISTS (SELECT 1 FROM passes p WHERE p.user_id = c.user_id AND p.request_id = :request)`,
    ),
    hallDonors: db.prepare(
      `SELECT c.hall_id, COUNT(*) AS n FROM checkins c
       WHERE c.expires_at > ?
         AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.donor_id = c.user_id AND r.status = 'matched')
       GROUP BY c.hall_id`,
    ),
    hallWaiting: db.prepare(
      `SELECT hall_id, COUNT(*) AS n FROM requests
       WHERE status = 'open' AND expires_at > ? GROUP BY hall_id`,
    ),
    passed: db.prepare('SELECT 1 AS yes FROM passes WHERE request_id = ? AND user_id = ?'),
    // Newest first, so the limit keeps the newest ones. They're turned around before they're shown.
    thread: db.prepare(
      `SELECT id, sender_id, key, body, created_at FROM messages
       WHERE request_id = ? ORDER BY id DESC LIMIT ?`,
    ),
    newestFrom: db.prepare(
      'SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE request_id = ? AND sender_id = ?',
    ),

    insert: db.prepare(
      `INSERT INTO requests (id, hall_id, requester_id, status, created_at, expires_at)
       VALUES (?, ?, ?, 'open', ?, ?)`,
    ),
    match: db.prepare(
      `UPDATE requests SET status = 'matched', donor_id = ?, matched_at = ?, expires_at = ?
       WHERE id = ? AND status = 'open'`,
    ),
    reopen: db.prepare(
      `UPDATE requests SET status = 'open', donor_id = NULL, matched_at = NULL,
         donor_done_at = NULL, donor_note = '', requester_read = 0, donor_read = 0,
         expires_at = ?, reopened = reopened + 1
       WHERE id = ?`,
    ),
    end: db.prepare('UPDATE requests SET status = ?, ended_at = ?, ended_by = ? WHERE id = ?'),
    requesterDone: db.prepare('UPDATE requests SET requester_done_at = ? WHERE id = ?'),
    donorDone: db.prepare('UPDATE requests SET donor_done_at = ? WHERE id = ?'),
    requesterNote: db.prepare('UPDATE requests SET requester_note = ? WHERE id = ?'),
    donorNote: db.prepare('UPDATE requests SET donor_note = ? WHERE id = ?'),
    requesterSeen: db.prepare('UPDATE requests SET requester_seen = 1 WHERE id = ?'),
    donorSeen: db.prepare('UPDATE requests SET donor_seen = 1 WHERE id = ?'),
    seenAllAsRequester: db.prepare(
      `UPDATE requests SET requester_seen = 1
       WHERE requester_id = ? AND status NOT IN ('open', 'matched')`,
    ),
    seenAllAsDonor: db.prepare(
      `UPDATE requests SET donor_seen = 1 WHERE donor_id = ? AND status NOT IN ('open', 'matched')`,
    ),
    pass: db.prepare('INSERT OR IGNORE INTO passes (request_id, user_id) VALUES (?, ?)'),
    putCheckin: db.prepare(
      `INSERT INTO checkins (user_id, hall_id, created_at, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         hall_id = excluded.hall_id,
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`,
    ),
    dropCheckin: db.prepare('DELETE FROM checkins WHERE user_id = ?'),
    // The same message sent twice is the app trying again, so the second one changes nothing.
    say: db.prepare(
      `INSERT INTO messages (request_id, sender_id, key, body, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (request_id, sender_id, key) DO NOTHING`,
    ),
    requesterRead: db.prepare('UPDATE requests SET requester_read = ? WHERE id = ?'),
    donorRead: db.prepare('UPDATE requests SET donor_read = ? WHERE id = ?'),
    dropMessages: db.prepare('DELETE FROM messages WHERE request_id = ?'),

    lapsedOpen: db.prepare(`SELECT * FROM requests WHERE status = 'open' AND expires_at <= ?`),
    staleMatches: db.prepare(
      `SELECT * FROM requests WHERE status = 'matched' AND (
         expires_at <= :now
         OR (requester_done_at IS NOT NULL AND requester_done_at <= :grace)
         OR (donor_done_at IS NOT NULL AND donor_done_at <= :grace)
       )`,
    ),
    lapsedCheckins: db.prepare('SELECT user_id FROM checkins WHERE expires_at <= ?'),
    dropLapsedCheckins: db.prepare('DELETE FROM checkins WHERE expires_at <= ?'),
  }

  function nameOf(userId: string): string {
    return one<{ name: string }>(sql.user, userId)?.name ?? ''
  }

  function getRequest(requestId: string): RequestRow | undefined {
    return one<RequestRow>(sql.request, requestId)
  }

  function isBusy(userId: string): boolean {
    return Boolean(sql.asRequester.get(userId) || sql.asDonor.get(userId))
  }

  function usersAt(hallId: HallId, t: number): string[] {
    return many<{ user_id: string }>(sql.usersAt, hallId, t).map((row) => row.user_id)
  }

  function donorsFor(request: RequestRow, t: number): string[] {
    return many<{ user_id: string }>(sql.donorsFor, {
      hall: request.hall_id,
      now: t,
      requester: request.requester_id,
      request: request.id,
    }).map((row) => row.user_id)
  }

  /** Closes a request for good. What the two said to each other isn't kept. */
  function end(requestId: string, status: RequestStatus, t: number, by: Role | 'timeout' | null) {
    sql.end.run(status, t, by, requestId)
    sql.dropMessages.run(requestId)
  }

  function complete(request: RequestRow, t: number) {
    end(request.id, 'completed', t, null)
    // One guest pass, one check-in. The donor can check in again for another.
    if (request.donor_id) sql.dropCheckin.run(request.donor_id)
  }

  /** Moves everything that ran out of time to its final state. */
  function sweepAt(t: number): Outcome {
    const out: Outcome = { affected: [], notices: [] }

    for (const request of many<RequestRow>(sql.lapsedOpen, t)) {
      end(request.id, 'expired', t, 'timeout')
      out.affected.push(request.requester_id, ...usersAt(request.hall_id, t))
      out.notices.push({
        userId: request.requester_id,
        ...notice.lapsed(hallById(request.hall_id)),
        tag: request.id,
        ttl: RESULT_TTL,
      })
    }

    for (const request of many<RequestRow>(sql.staleMatches, { now: t, grace: t - DONE_GRACE })) {
      // If either of them said it happened, it happened.
      if (request.requester_done_at !== null || request.donor_done_at !== null) {
        complete(request, t)
      } else {
        end(request.id, 'expired', t, 'timeout')
      }
      out.affected.push(request.requester_id)
      if (request.donor_id) out.affected.push(request.donor_id)
    }

    const lapsed = many<{ user_id: string }>(sql.lapsedCheckins, t)
    if (lapsed.length > 0) {
      sql.dropLapsedCheckins.run(t)
      out.affected.push(...lapsed.map((row) => row.user_id))
    }

    return out
  }

  /** Runs a change against up-to-date rows, all or nothing. */
  function mutate(change: (t: number) => Outcome): Outcome {
    return transaction(db, () => {
      const t = now()
      const swept = sweepAt(t)
      const changed = change(t)
      return {
        affected: [...new Set([...swept.affected, ...changed.affected])],
        notices: [...swept.notices, ...changed.notices],
      }
    })
  }

  function sweep(): Outcome {
    return mutate(() => ({ affected: [], notices: [] }))
  }

  function checkIn(userId: string, hallId: unknown): Outcome {
    if (!isHallId(hallId)) throw new MatchError('bad_request')
    return mutate((t) => {
      if (isBusy(userId)) throw new MatchError('busy')
      sql.putCheckin.run(userId, hallId, t, t + CHECKIN_TTL)
      return { affected: [userId], notices: [] }
    })
  }

  function checkOut(userId: string): Outcome {
    return mutate(() => {
      sql.dropCheckin.run(userId)
      return { affected: [userId], notices: [] }
    })
  }

  function createRequest(userId: string, hallId: unknown): Outcome {
    if (!isHallId(hallId)) throw new MatchError('bad_request')
    return mutate((t) => {
      if (isBusy(userId)) throw new MatchError('busy')
      // Asking for a swipe means you aren't offering one.
      sql.dropCheckin.run(userId)
      // Starting over clears any result screen still waiting to be dismissed.
      sql.seenAllAsRequester.run(userId)
      sql.seenAllAsDonor.run(userId)

      const id = newId()
      sql.insert.run(id, hallId, userId, t, t + REQUEST_TTL)
      const request = getRequest(id)!
      const hall = hallById(hallId)
      const name = nameOf(userId)
      return {
        affected: [userId, ...usersAt(hallId, t)],
        notices: donorsFor(request, t).map((donorId) => ({
          userId: donorId,
          ...notice.needsSwipe(name, hall),
          tag: id,
          ttl: REQUEST_TTL,
        })),
      }
    })
  }

  function accept(donorId: string, requestId: string): Outcome {
    return mutate((t) => {
      const request = getRequest(requestId)
      if (!request) throw new MatchError('not_found')
      if (request.requester_id === donorId) throw new MatchError('bad_request')
      if (request.status === 'matched') {
        // A second tap from the donor who already has it.
        if (request.donor_id === donorId) return { affected: [donorId], notices: [] }
        throw new MatchError('taken')
      }
      if (request.status !== 'open') throw new MatchError('gone')
      if (isBusy(donorId)) throw new MatchError('busy')
      const checkin = one<{ hall_id: HallId }>(sql.checkin, donorId, t)
      if (!checkin || checkin.hall_id !== request.hall_id) throw new MatchError('not_here')
      if (sql.passed.get(requestId, donorId)) throw new MatchError('gone')

      sql.match.run(donorId, t, t + MATCH_TTL, requestId)
      return {
        affected: [request.requester_id, donorId, ...usersAt(request.hall_id, t)],
        notices: [
          {
            userId: request.requester_id,
            ...notice.accepted(nameOf(donorId), hallById(request.hall_id)),
            tag: requestId,
            ttl: MATCH_TTL,
          },
        ],
      }
    })
  }

  /** The requester calls it off. */
  function cancel(userId: string, requestId: string): Outcome {
    return mutate((t) => {
      const request = getRequest(requestId)
      if (!request || request.requester_id !== userId) throw new MatchError('not_found')
      if (request.status === 'cancelled') return { affected: [userId], notices: [] }
      if (request.status !== 'open' && request.status !== 'matched') throw new MatchError('gone')
      // The donor already said the swipe happened.
      if (request.donor_done_at !== null) throw new MatchError('bad_request')

      end(requestId, 'cancelled', t, 'requester')
      sql.requesterSeen.run(requestId)
      const out: Outcome = { affected: [userId, ...usersAt(request.hall_id, t)], notices: [] }
      if (request.donor_id) {
        out.affected.push(request.donor_id)
        out.notices.push({
          userId: request.donor_id,
          ...notice.cancelled(nameOf(userId)),
          tag: requestId,
          ttl: RESULT_TTL,
        })
      }
      return out
    })
  }

  /** The donor backs out. The request goes back to waiting for someone else. */
  function release(userId: string, requestId: string): Outcome {
    return mutate((t) => {
      const request = getRequest(requestId)
      if (!request || request.donor_id !== userId) throw new MatchError('not_found')
      if (request.status !== 'matched') throw new MatchError('gone')
      // The requester already said they're in.
      if (request.requester_done_at !== null) throw new MatchError('bad_request')

      sql.reopen.run(t + REQUEST_TTL, requestId)
      // Whoever accepts next starts a conversation of their own.
      sql.dropMessages.run(requestId)
      sql.pass.run(requestId, userId)
      sql.dropCheckin.run(userId)

      const hall = hallById(request.hall_id)
      const requesterName = nameOf(request.requester_id)
      const others = donorsFor(request, t)
      return {
        affected: [request.requester_id, userId, ...usersAt(request.hall_id, t)],
        notices: [
          {
            userId: request.requester_id,
            ...notice.backedOut(nameOf(userId)),
            tag: requestId,
            ttl: REQUEST_TTL,
          },
          ...others.map((donorId) => ({
            userId: donorId,
            ...notice.needsSwipe(requesterName, hall),
            tag: requestId,
            ttl: REQUEST_TTL,
          })),
        ],
      }
    })
  }

  /** Either side confirms the swipe happened. Done when both have. */
  function done(userId: string, requestId: string): Outcome {
    return mutate((t) => {
      const request = getRequest(requestId)
      if (!request || (request.requester_id !== userId && request.donor_id !== userId)) {
        throw new MatchError('not_found')
      }
      // A second tap, or the other side's confirmation already closed it.
      if (request.status === 'completed') return { affected: [userId], notices: [] }
      if (request.status !== 'matched') throw new MatchError('gone')

      const asRequester = request.requester_id === userId
      if (asRequester) sql.requesterDone.run(t, requestId)
      else sql.donorDone.run(t, requestId)

      const otherDone = asRequester ? request.donor_done_at : request.requester_done_at
      if (otherDone !== null) complete(request, t)

      return { affected: [request.requester_id, request.donor_id!], notices: [] }
    })
  }

  /** Clears a finished request's result screen for one side. */
  function dismiss(userId: string, requestId: string): Outcome {
    return mutate(() => {
      const request = getRequest(requestId)
      if (!request || (request.requester_id !== userId && request.donor_id !== userId)) {
        throw new MatchError('not_found')
      }
      if (request.status === 'open' || request.status === 'matched') {
        throw new MatchError('bad_request')
      }
      if (request.requester_id === userId) sql.requesterSeen.run(requestId)
      else sql.donorSeen.run(requestId)
      return { affected: [userId], notices: [] }
    })
  }

  /** A short "how to spot me" line shown to the other person. */
  function setNote(userId: string, requestId: string, input: unknown): Outcome {
    if (typeof input !== 'string') throw new MatchError('bad_request')
    const note = oneLine(input, NOTE_MAX)
    return mutate(() => {
      const request = getRequest(requestId)
      if (!request || (request.requester_id !== userId && request.donor_id !== userId)) {
        throw new MatchError('not_found')
      }
      if (request.status !== 'open' && request.status !== 'matched') throw new MatchError('gone')
      if (request.requester_id === userId) sql.requesterNote.run(note, requestId)
      else sql.donorNote.run(note, requestId)
      const out: Outcome = { affected: [request.requester_id], notices: [] }
      if (request.donor_id) out.affected.push(request.donor_id)
      return out
    })
  }

  /**
   * One message to the other person in a match. `key` is the sending app's own
   * name for it: when the app sends it again because the answer never arrived,
   * the message is still only there once.
   */
  function say(userId: string, requestId: string, key: unknown, input: unknown): Outcome {
    if (typeof key !== 'string' || !MESSAGE_KEY.test(key)) throw new MatchError('bad_request')
    if (typeof input !== 'string') throw new MatchError('bad_request')
    const text = oneLine(input, MESSAGE_MAX)
    if (!text) throw new MatchError('bad_request')
    return mutate((t) => {
      const request = getRequest(requestId)
      if (!request || (request.requester_id !== userId && request.donor_id !== userId)) {
        throw new MatchError('not_found')
      }
      if (request.status !== 'matched') throw new MatchError('gone')

      const { changes } = sql.say.run(requestId, userId, key, text, t)
      if (changes === 0) return { affected: [userId], notices: [] }
      const partnerId = request.requester_id === userId ? request.donor_id! : request.requester_id
      return {
        affected: [userId, partnerId],
        notices: [
          {
            userId: partnerId,
            ...notice.message(nameOf(userId), text),
            tag: requestId,
            // No use once the match itself has run out.
            ttl: request.expires_at - t,
            view: 'chat',
          },
        ],
      }
    })
  }

  /** This user has seen the other person's messages, up to and including the one with this id. */
  function markRead(userId: string, requestId: string, upTo: unknown): Outcome {
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo < 0) {
      throw new MatchError('bad_request')
    }
    return mutate(() => {
      const request = getRequest(requestId)
      if (!request || (request.requester_id !== userId && request.donor_id !== userId)) {
        throw new MatchError('not_found')
      }
      // The match can end while this is on its way. Then there's nothing left to mark.
      if (request.status !== 'matched') return { affected: [userId], notices: [] }

      const asRequester = request.requester_id === userId
      const partnerId = asRequester ? request.donor_id! : request.requester_id
      const before = asRequester ? request.requester_read : request.donor_read
      // Never past what the other person has sent, and never backwards.
      const newest = one<{ id: number }>(sql.newestFrom, requestId, partnerId)!.id
      const read = Math.max(before, Math.min(upTo, newest))
      if (read === before) return { affected: [userId], notices: [] }

      if (asRequester) sql.requesterRead.run(read, requestId)
      else sql.donorRead.run(read, requestId)
      return { affected: [userId, partnerId], notices: [] }
    })
  }

  /** Gets a user out of everything they're part of, before their account goes away. */
  function withdraw(userId: string): Outcome {
    const parts: Outcome[] = []
    const mine = one<RequestRow>(sql.asRequester, userId)
    if (mine) {
      // If the donor already confirmed, the swipe happened; close it rather than cancel.
      parts.push(mine.donor_done_at === null ? cancel(userId, mine.id) : done(userId, mine.id))
    }
    const theirs = one<RequestRow>(sql.asDonor, userId)
    if (theirs) {
      parts.push(
        theirs.requester_done_at === null ? release(userId, theirs.id) : done(userId, theirs.id),
      )
    }
    parts.push(checkOut(userId))
    return {
      affected: [...new Set(parts.flatMap((part) => part.affected))],
      notices: parts.flatMap((part) => part.notices),
    }
  }

  /** Everyone who can currently see this user's name. */
  function audienceOf(userId: string): string[] {
    const t = now()
    const ids: string[] = []
    const mine = one<RequestRow>(sql.asRequester, userId)
    if (mine) {
      if (mine.donor_id) ids.push(mine.donor_id)
      else ids.push(...usersAt(mine.hall_id, t))
    }
    const theirs = one<RequestRow>(sql.asDonor, userId)
    if (theirs) ids.push(theirs.requester_id)
    return ids
  }

  function halls(): HallStatus[] {
    const t = now()
    const donors = new Map(
      many<{ hall_id: string; n: number }>(sql.hallDonors, t).map((row) => [row.hall_id, row.n]),
    )
    const waiting = new Map(
      many<{ hall_id: string; n: number }>(sql.hallWaiting, t).map((row) => [row.hall_id, row.n]),
    )
    return HALLS.map((hall) => ({
      id: hall.id,
      donors: donors.get(hall.id) ?? 0,
      waiting: waiting.get(hall.id) ?? 0,
    }))
  }

  /** The conversation in a match, as one of the two sees it. */
  function thread(requestId: string, userId: string): Message[] {
    return many<MessageRow>(sql.thread, requestId, THREAD_MAX)
      .reverse()
      .map((row) => ({
        id: row.id,
        key: row.key,
        mine: row.sender_id === userId,
        text: row.body,
        sentAt: row.created_at,
      }))
  }

  function toEngagement(request: RequestRow, userId: string): Engagement {
    const asRequester = request.requester_id === userId
    const partnerId = asRequester ? request.donor_id : request.requester_id
    const myDoneAt = asRequester ? request.requester_done_at : request.donor_done_at
    const theirDoneAt = asRequester ? request.donor_done_at : request.requester_done_at
    const matched = request.status === 'matched'
    return {
      id: request.id,
      hallId: request.hall_id,
      role: asRequester ? 'requester' : 'donor',
      status: request.status,
      createdAt: request.created_at,
      expiresAt: request.expires_at,
      reopened: request.reopened > 0,
      partner: partnerId
        ? {
            name: nameOf(partnerId),
            note: asRequester ? request.donor_note : request.requester_note,
          }
        : null,
      note: asRequester ? request.requester_note : request.donor_note,
      done: myDoneAt !== null,
      partnerDone: theirDoneAt !== null,
      endedBy: request.ended_by,
      messages: matched ? thread(request.id, userId) : [],
      read: matched ? (asRequester ? request.requester_read : request.donor_read) : 0,
      partnerRead: matched ? (asRequester ? request.donor_read : request.requester_read) : 0,
    }
  }

  function stateFor(userId: string): AppState | null {
    const t = now()
    const user = one<{ id: string; email: string; name: string }>(sql.user, userId)
    if (!user) return null
    const totals = one<{ given: number; received: number }>(sql.totals, { user: userId })!
    const checkin = one<{ hall_id: HallId; expires_at: number }>(sql.checkin, userId, t)
    const request = one<RequestRow>(sql.engagement, { user: userId, since: t - RESULT_TTL })
    return {
      now: t,
      me: { id: user.id, email: user.email, name: user.name, ...totals },
      halls: halls(),
      checkin: checkin ? { hallId: checkin.hall_id, expiresAt: checkin.expires_at } : null,
      waiting: checkin
        ? many<WaitingRequest>(sql.waiting, { hall: checkin.hall_id, now: t, user: userId }).map(
            (row) => ({ ...row }),
          )
        : [],
      engagement: request ? toEngagement(request, userId) : null,
    }
  }

  return {
    sweep,
    checkIn,
    checkOut,
    createRequest,
    accept,
    cancel,
    release,
    done,
    dismiss,
    setNote,
    say,
    markRead,
    withdraw,
    audienceOf,
    halls,
    stateFor,
  }
}
