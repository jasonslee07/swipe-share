import type { Distances } from '../shared/geo.ts'
import { distancesFrom } from '../shared/geo.ts'
import { readPref, writePref } from './prefs.ts'

export type Nearby = {
  status: 'off' | 'finding' | 'found' | 'blocked' | 'failed'
  /** Meters from here to each hall. Worked out on this device and never sent anywhere. */
  distances: Distances | null
}

let nearby: Nearby = { status: 'off', distances: null }
const listeners = new Set<() => void>()

function set(next: Nearby) {
  nearby = next
  for (const listener of listeners) listener()
}

export function subscribeNearby(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getNearby(): Nearby {
  return nearby
}

function locate() {
  if (!('geolocation' in navigator)) {
    set({ status: 'failed', distances: null })
    return
  }
  if (nearby.status !== 'found') set({ status: 'finding', distances: null })
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      set({ status: 'found', distances: distancesFrom(coords.latitude, coords.longitude) })
    },
    (error) => {
      const blocked = error.code === error.PERMISSION_DENIED
      set({ status: blocked ? 'blocked' : 'failed', distances: null })
    },
    { maximumAge: 60_000, timeout: 10_000 },
  )
}

/** Turned on by a tap, since the browser asks for permission the first time. */
export function enableLocation() {
  writePref('location', 'on')
  locate()
}

export function disableLocation() {
  writePref('location', null)
  set({ status: 'off', distances: null })
}

/** Looks again if location was turned on earlier. */
export function refreshLocation() {
  if (readPref('location') === 'on') locate()
}
