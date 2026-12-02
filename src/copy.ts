import { NAME_MAX, REQUEST_TTL } from '../shared/rules.ts'
import { ApiError } from './api.ts'
import { PushUnavailable } from './push.ts'

const MESSAGES: Record<string, string> = {
  offline: 'Can’t reach SwipeShare. Check your connection and try again.',
  bad_email: 'Use your UMD email. It ends in @umd.edu or @terpmail.umd.edu.',
  bad_name: `Enter a first name, up to ${NAME_MAX} letters.`,
  too_many_codes: 'That’s a lot of codes. Wait a minute, then try again.',
  mail_failed: 'The email didn’t send. Try again.',
  wrong_code: 'That code isn’t right.',
  expired_code: 'That code expired. Send a new one.',
  locked_code: 'Too many wrong tries. Send a new code.',
  busy: 'You already have a swipe in progress.',
  taken: 'Someone else got to that one first.',
  gone: 'That request isn’t open anymore.',
  not_here: 'Check in at that hall first.',
  too_many_messages: 'That’s a lot of messages. Wait a minute, then try again.',
  rate_limited: 'Too many tries. Wait a bit, then try again.',
}

/** A sentence for the person looking at the screen. */
export function explain(error: unknown): string {
  if (error instanceof PushUnavailable) {
    return 'This browser couldn’t set up notifications. Keep SwipeShare open instead.'
  }
  const code = error instanceof ApiError ? error.code : ''
  return MESSAGES[code] ?? 'Something went wrong. Try again.'
}

/** Why a message didn’t go, kept short: it sits under the message, next to the way to try again. */
export function explainUnsent(error: unknown): string {
  const code = error instanceof ApiError ? error.code : ''
  if (code === 'offline') return 'Not sent. Check your connection.'
  if (code === 'too_many_messages') return 'Not sent. That’s a lot of messages. Wait a minute.'
  return 'Not sent.'
}

/** Why coming back from Google didn’t end in being signed in. */
export function explainSignIn(problem: string): string {
  if (problem === 'wrong-account') {
    return 'That wasn’t a UMD account. Pick the Google account that ends in @terpmail.umd.edu.'
  }
  return 'Signing in with Google didn’t work. Try again.'
}

/** "7:42 PM" */
export function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** "2:07" */
export function stopwatch(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** "just now", "1 min ago", "12 min ago" */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 1 ? 'just now' : `${minutes} min ago`
}

/** "350 ft", "0.4 mi" */
export function distance(meters: number): string {
  const feet = meters * 3.28084
  if (feet < 500) return `${Math.max(50, Math.round(feet / 50) * 50)} ft`
  return `${(feet / 5280).toFixed(1)} mi`
}

export function donorCount(count: number): string {
  if (count === 0) return 'No donors yet'
  return count === 1 ? '1 donor here' : `${count} donors here`
}

export function waitingCount(count: number): string {
  return count === 0 ? 'No one waiting' : `${count} waiting`
}

export const REQUEST_MINUTES = Math.round(REQUEST_TTL / 60_000)
