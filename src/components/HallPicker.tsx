import type { HallStatus } from '../../shared/api.ts'
import { HERE_METERS } from '../../shared/geo.ts'
import type { HallId } from '../../shared/halls.ts'
import { HALLS } from '../../shared/halls.ts'
import { distance } from '../copy.ts'
import { disableLocation, enableLocation } from '../geo.ts'
import { useNearby } from '../hooks.ts'
import * as ui from '../ui.ts'

/** Optional help picking a hall. The check-in itself is always a tap. */
function LocationAssist() {
  const { status } = useNearby()

  if (status === 'off') {
    return (
      <button type="button" className={ui.linkQuiet} onClick={enableLocation}>
        Use my location to pick
      </button>
    )
  }
  if (status === 'finding') return <span className={ui.small}>Finding you…</span>
  if (status === 'blocked') {
    return (
      <span className={ui.small}>
        Location is blocked for this site. You can still pick a hall yourself.
      </span>
    )
  }
  return (
    <>
      <span className={ui.small}>
        {status === 'found' ? 'Using your location.' : 'Couldn’t find you.'}
      </span>
      {status === 'failed' && (
        <button type="button" className={ui.linkQuiet} onClick={enableLocation}>
          Try again
        </button>
      )}
      <button type="button" className={ui.linkQuiet} onClick={disableLocation}>
        Turn off
      </button>
    </>
  )
}

const hallRow = `${ui.row} cursor-pointer`
// The chosen hall is the whole row turned inside out.
const pickedRow = `${hallRow} bg-ink text-surface`

export function HallPicker(props: {
  legend: string
  value: HallId | null
  onChange: (id: HallId) => void
  halls: HallStatus[]
  /** The text on the right of each row: who's there, or who's waiting. */
  describe: (status: HallStatus) => string
}) {
  const { legend, value, onChange, halls, describe } = props
  const { distances } = useNearby()

  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className={ui.label}>{legend}</legend>
      <div className={ui.rows}>
        {HALLS.map((hall) => {
          const status = halls.find((entry) => entry.id === hall.id)
          const meters = distances?.[hall.id]
          const picked = value === hall.id
          return (
            <label key={hall.id} className={picked ? pickedRow : hallRow}>
              <input
                type="radio"
                name="hall"
                className="sr-only"
                checked={picked}
                onChange={() => onChange(hall.id)}
              />
              <span className="min-w-0">
                <span className={`${ui.rowTitle} ${picked ? 'text-surface' : 'text-ink'}`}>
                  {hall.name}
                </span>
                {meters !== undefined && (
                  <span className={ui.rowSub}>
                    {meters <= HERE_METERS ? 'You’re here' : `${distance(meters)} away`}
                  </span>
                )}
              </span>
              {status && (
                <span className="flex-none text-right text-small tabular-nums">
                  {describe(status)}
                </span>
              )}
            </label>
          )
        })}
      </div>
      <div className="flex min-h-11 items-center gap-2">
        <LocationAssist />
      </div>
    </fieldset>
  )
}
