import type { HallId } from './halls.ts'

export type User = {
  id: string
  email: string
  /** First name. Empty until the user has set one. */
  name: string
}

export type HallStatus = {
  id: HallId
  /** Donors checked in and free to swipe someone in. */
  donors: number
  /** Open requests. */
  waiting: number
}

export type Checkin = {
  hallId: HallId
  expiresAt: number
}

/** An open request, as a donor at that hall sees it. */
export type WaitingRequest = {
  id: string
  name: string
  createdAt: number
}

export type RequestStatus = 'open' | 'matched' | 'completed' | 'cancelled' | 'expired'

export type Role = 'requester' | 'donor'

/** The one request a user is currently part of, on either side. */
export type Engagement = {
  id: string
  hallId: HallId
  role: Role
  status: RequestStatus
  createdAt: number
  /** While open: when the request lapses. While matched: when the match lapses. */
  expiresAt: number
  /** A donor accepted and then backed out. */
  reopened: boolean
  partner: { name: string; note: string } | null
  note: string
  done: boolean
  partnerDone: boolean
  /** Who ended a cancelled or expired request. */
  endedBy: Role | 'timeout' | null
}

export type AppState = {
  /** Server clock, so countdowns don't depend on the phone's. */
  now: number
  me: User & { given: number; received: number }
  halls: HallStatus[]
  checkin: Checkin | null
  /** Open requests at the hall this user is checked in at. */
  waiting: WaitingRequest[]
  engagement: Engagement | null
}

/** How people sign in here: through Google, or with a code sent by email. */
export type SignInMethod = 'google' | 'code'

export type Session = {
  user: User | null
  /** VAPID public key for push subscriptions. */
  pushKey: string
  signIn: SignInMethod
}

export type ErrorCode =
  | 'bad_request'
  | 'bad_email'
  | 'bad_name'
  | 'too_many_codes'
  | 'mail_failed'
  | 'wrong_code'
  | 'expired_code'
  | 'locked_code'
  | 'unauthorized'
  | 'not_found'
  | 'busy'
  | 'taken'
  | 'gone'
  | 'not_here'
  | 'rate_limited'
  | 'server_error'
