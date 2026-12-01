import type { Hall, HallId } from './halls.ts'
import { HALLS } from './halls.ts'

/** Close enough to say "you're here". */
export const HERE_METERS = 150

/** Close enough to assume this is the hall you mean. */
export const NEAR_METERS = 500

export type Distances = Record<HallId, number>

/** Great-circle distance in meters. */
export function metersBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radians = Math.PI / 180
  const dLat = (lat2 - lat1) * radians
  const dLng = (lng2 - lng1) * radians
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a))
}

export function distancesFrom(lat: number, lng: number): Distances {
  const entries = HALLS.map((hall) => [hall.id, metersBetween(lat, lng, hall.lat, hall.lng)])
  return Object.fromEntries(entries) as Distances
}

/** The closest hall, if it's close enough to be the one you're at or walking to. */
export function nearestHall(distances: Distances): Hall | null {
  const closest = HALLS.reduce((a, b) => (distances[a.id] <= distances[b.id] ? a : b))
  return distances[closest.id] <= NEAR_METERS ? closest : null
}
