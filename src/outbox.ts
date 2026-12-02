import { explainUnsent } from './copy.ts'
import { getStore, sendMessage, subscribe } from './store.ts'

/** A message sent from this device that the server hasn't shown back yet. */
export type Outgoing = {
  requestId: string
  /** This app's own name for the message. The server keeps one copy under it, however often it's sent. */
  key: string
  text: string
  at: number
  /** Why it didn't go, in words, once a try at sending it has failed. */
  problem: string | null
}

// A message shows up in the conversation the moment it's sent. It waits here
// until the server's copy of the conversation has it too, and if sending
// fails it stays, so it can be tried again without typing it twice.

let outbox: readonly Outgoing[] = []
const listeners = new Set<() => void>()

function set(next: readonly Outgoing[]) {
  outbox = next
  for (const listener of listeners) listener()
}

export function subscribeOutbox(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getOutbox(): readonly Outgoing[] {
  return outbox
}

/** Works on a page that isn't served over HTTPS too, which crypto.randomUUID doesn't. */
function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// One at a time, so they arrive in the order they were sent.
let line: Promise<void> = Promise.resolve()

function deliver(item: Outgoing) {
  line = line.then(async () => {
    try {
      await sendMessage(item.requestId, item.key, item.text)
    } catch (error) {
      const problem = explainUnsent(error)
      set(outbox.map((other) => (other.key === item.key ? { ...other, problem } : other)))
    }
  })
}

export function say(requestId: string, text: string) {
  const item: Outgoing = {
    requestId,
    key: newKey(),
    text,
    at: Date.now() + getStore().skew,
    problem: null,
  }
  set([...outbox, item])
  deliver(item)
}

/** Another go at a message that didn't send. */
export function retry(key: string) {
  const item = outbox.find((other) => other.key === key)
  if (!item?.problem) return
  const again = { ...item, problem: null }
  set(outbox.map((other) => (other === item ? again : other)))
  deliver(again)
}

// A message leaves the outbox once the conversation from the server has it,
// and everything leaves when the match it was said in is over.
subscribe(() => {
  const engagement = getStore().state?.engagement
  const current = engagement?.status === 'matched' ? engagement : null
  const arrived = new Set(current?.messages.filter((m) => m.mine).map((m) => m.key))
  const waiting = outbox.filter(
    (item) => item.requestId === current?.id && !arrived.has(item.key),
  )
  if (waiting.length !== outbox.length) set(waiting)
})
