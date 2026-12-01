export type HallId = '251' | 'south' | 'yahentamitsi'

export type Hall = {
  id: HallId
  /** Full name, used in lists. */
  name: string
  /** Used mid-sentence: "a swipe at South Campus". */
  short: string
  /** Where the two students find each other. */
  meet: string
  lat: number
  lng: number
}

// Coordinates are the building centers from OpenStreetMap.
export const HALLS: readonly Hall[] = [
  {
    id: '251',
    name: '251 North',
    short: '251 North',
    meet: 'Front entrance, before the registers',
    lat: 38.9925,
    lng: -76.94958,
  },
  {
    id: 'south',
    name: 'South Campus Dining Hall',
    short: 'South Campus',
    meet: 'Front entrance, before the registers',
    lat: 38.98309,
    lng: -76.94368,
  },
  {
    id: 'yahentamitsi',
    name: 'Yahentamitsi Dining Hall',
    short: 'Yahentamitsi',
    meet: 'Front entrance, before the registers',
    lat: 38.991,
    lng: -76.94474,
  },
]

export function isHallId(value: unknown): value is HallId {
  return HALLS.some((hall) => hall.id === value)
}

export function hallById(id: HallId): Hall {
  const hall = HALLS.find((h) => h.id === id)
  if (!hall) throw new Error(`Unknown hall: ${id}`)
  return hall
}
