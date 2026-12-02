import { useEffect, useState, useSyncExternalStore } from 'react'
import { explain } from './copy.ts'
import type { Nearby } from './geo.ts'
import { getNearby, subscribeNearby } from './geo.ts'
import type { Outgoing } from './outbox.ts'
import { getOutbox, subscribeOutbox } from './outbox.ts'
import type { PushStatus } from './push.ts'
import { getPushStatus, subscribePush } from './push.ts'
import type { Store } from './store.ts'
import { getStore, subscribe } from './store.ts'

export function useStore(): Store {
  return useSyncExternalStore(subscribe, getStore)
}

export function usePush(): PushStatus {
  return useSyncExternalStore(subscribePush, getPushStatus)
}

export function useNearby(): Nearby {
  return useSyncExternalStore(subscribeNearby, getNearby)
}

/** Messages sent from this device that are still on their way, or didn't go. */
export function useOutbox(): readonly Outgoing[] {
  return useSyncExternalStore(subscribeOutbox, getOutbox)
}

/** The server's idea of the current time, refreshed on an interval. */
export function useNow(every: number): number {
  const { skew } = useStore()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), every)
    return () => window.clearInterval(timer)
  }, [every])
  return now + skew
}

/** Runs one async action at a time and keeps what went wrong, in words. */
export function useAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(action: () => Promise<unknown>) {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      await action()
    } catch (problem) {
      setError(explain(problem))
    } finally {
      setPending(false)
    }
  }

  return { pending, error, run, setError }
}

function readHash() {
  return window.location.hash
}

function subscribeHash(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

/** The URL fragment, so the phone's back button works between views. */
export function useHash(): string {
  return useSyncExternalStore(subscribeHash, readHash)
}
