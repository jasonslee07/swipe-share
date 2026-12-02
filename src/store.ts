import type { AppState, HallStatus, Session, SignInMethod, User } from '../shared/api.ts'
import type { HallId } from '../shared/halls.ts'
import { api, ApiError } from './api.ts'
import { releasePush, syncPush } from './push.ts'

export type Store = {
  /** False until the first session check has come back. */
  ready: boolean
  /** The last attempt to reach the server failed. */
  unreachable: boolean
  user: User | null
  /** How people sign in on this server: through Google, or with an emailed code. */
  signIn: SignInMethod
  /** Why the last try at signing in through Google didn’t work, if it didn’t. */
  signInProblem: string | null
  /** VAPID public key, for push subscriptions. */
  pushKey: string
  state: AppState | null
  /** Server clock minus this device's clock, in milliseconds. */
  skew: number
  /** The live stream is connected. */
  live: boolean
}

let store: Store = {
  ready: false,
  unreachable: false,
  user: null,
  signIn: 'code',
  signInProblem: null,
  pushKey: '',
  state: null,
  skew: 0,
  live: false,
}
const listeners = new Set<() => void>()

function update(patch: Partial<Store>) {
  store = { ...store, ...patch }
  for (const listener of listeners) listener()
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getStore(): Store {
  return store
}

function takeState(state: AppState) {
  const { id, email, name } = state.me
  update({ state, user: { id, email, name }, skew: state.now - Date.now() })
}

// The live stream. The server pushes a full copy of this user's state whenever
// anything about it changes, so there is nothing to merge, only to replace.

const RETRY_AFTER = 3000
/** A tab hidden longer than this gets a fresh stream when it comes back. */
const STALE_AFTER = 30_000

let stream: EventSource | null = null
let retry: number | undefined
let hiddenAt = 0

function closeStream() {
  window.clearTimeout(retry)
  stream?.close()
  stream = null
}

function openStream() {
  closeStream()
  const source = new EventSource('/api/events')
  stream = source
  source.addEventListener('open', () => update({ live: true, unreachable: false }))
  source.addEventListener('state', (event) => takeState(JSON.parse(event.data) as AppState))
  source.addEventListener('halls', (event) => {
    if (!store.state) return
    update({ state: { ...store.state, halls: JSON.parse(event.data) as HallStatus[] } })
  })
  source.addEventListener('error', () => {
    update({ live: false })
    // The browser reconnects by itself unless the server turned the request
    // down, which means the session ended or the server is restarting.
    if (source.readyState === EventSource.CLOSED) {
      retry = window.setTimeout(() => void checkSession(), RETRY_AFTER)
    }
  })
}

function signedOut() {
  closeStream()
  update({ user: null, state: null, live: false })
  // Don't come back to the account view the next time someone signs in here.
  if (window.location.hash) window.history.replaceState(null, '', window.location.pathname)
}

async function checkSession() {
  try {
    const session = await api<Session>('GET', '/api/session')
    update({
      ready: true,
      unreachable: false,
      pushKey: session.pushKey,
      signIn: session.signIn,
    })
    if (!session.user) return signedOut()
    update({ user: session.user })
    openStream()
    void syncPush(session.pushKey)
  } catch {
    update({ unreachable: true })
    retry = window.setTimeout(() => void checkSession(), RETRY_AFTER)
  }
}

/**
 * Google sends people back to the front page. When that didn’t end in being
 * signed in, the reason comes along in the address, which is then tidied up.
 */
function takeSignInProblem() {
  const problem = /^#signin=([a-z-]+)$/.exec(window.location.hash)?.[1]
  if (!problem) return
  update({ signInProblem: problem })
  window.history.replaceState(null, '', window.location.pathname)
}

export function start() {
  takeSignInProblem()
  void checkSession()

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now()
      return
    }
    if (!store.user) return
    // Phones freeze background tabs. The stream can look open and be dead.
    const stale = Date.now() - hiddenAt > STALE_AFTER
    if (stale || stream?.readyState !== EventSource.OPEN) openStream()
  })

  window.addEventListener('online', () => {
    if (store.user && stream?.readyState !== EventSource.OPEN) openStream()
  })
}

async function refresh() {
  try {
    takeState(await api<AppState>('GET', '/api/state'))
  } catch {
    // The stream will catch up.
  }
}

/** A change that answers with this user's new state. */
async function send(method: string, path: string, body?: unknown) {
  try {
    const reply = await api<{ state: AppState }>(method, path, body)
    takeState(reply.state)
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'unauthorized') signedOut()
      // Someone else changed things first. Show what's true now.
      else if (['busy', 'taken', 'gone', 'not_found', 'not_here'].includes(error.code)) {
        void refresh()
      }
    }
    throw error
  }
}

/** Leaves for Google’s sign-in page. The server brings the browser back, signed in or not. */
export function signInWithGoogle() {
  window.location.assign('/api/auth/google')
}

export async function sendCode(email: string) {
  await api('POST', '/api/auth/code', { email })
}

export async function verifyCode(email: string, code: string) {
  const { user } = await api<{ user: User }>('POST', '/api/auth/verify', { email, code })
  update({ user })
  openStream()
  void syncPush(store.pushKey)
}

export async function rename(name: string) {
  const reply = await api<{ state: AppState }>('PATCH', '/api/me', { name })
  takeState(reply.state)
}

export async function signOut() {
  await releasePush()
  await api('POST', '/api/auth/sign-out').catch(() => {})
  signedOut()
}

export async function deleteAccount() {
  await api('DELETE', '/api/me')
  signedOut()
}

export const requestSwipe = (hallId: HallId) => send('POST', '/api/requests', { hallId })
export const checkIn = (hallId: HallId) => send('PUT', '/api/checkin', { hallId })
export const checkOut = () => send('DELETE', '/api/checkin')
export const accept = (id: string) => send('POST', `/api/requests/${id}/accept`)
export const cancel = (id: string) => send('POST', `/api/requests/${id}/cancel`)
export const release = (id: string) => send('POST', `/api/requests/${id}/release`)
export const confirmDone = (id: string) => send('POST', `/api/requests/${id}/done`)
export const dismiss = (id: string) => send('POST', `/api/requests/${id}/dismiss`)
export const saveNote = (id: string, note: string) =>
  send('PUT', `/api/requests/${id}/note`, { note })
/** `key` is this app's own name for the message. Sending it again under the same one is safe. */
export const sendMessage = (id: string, key: string, text: string) =>
  send('POST', `/api/requests/${id}/messages`, { key, text })
export const markRead = (id: string, upTo: number) =>
  send('PUT', `/api/requests/${id}/read`, { upTo })
