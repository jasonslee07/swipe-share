import type { HallStatus } from '../../shared/api.ts'
import { HERE_METERS } from '../../shared/geo.ts'
import type { HallId } from '../../shared/halls.ts'
import { HALLS } from '../../shared/halls.ts'
import { distance } from '../copy.ts'
import { disableLocation, enableLocation } from '../geo.ts'
import { useNearby } from '../hooks.ts'

/** Optional help picking a hall. The check-in itself is always a tap. */
function LocationAssist() {
  const { status } = useNearby()

  if (status === 'off') {
    return (
      <button type="button" className="link link--quiet small" onClick={enableLocation}>
        Use my location to pick
      </button>
    )
  }
  if (status === 'finding') return <span className="small">Finding you…</span>
  if (status === 'blocked') {
    return (
      <span className="small">
        Location is blocked for this site. You can still pick a hall yourself.
      </span>
    )
  }
  return (
    <>
      <span className="small">
        {status === 'found' ? 'Using your location.' : 'Couldn’t find you.'}
      </span>
      {status === 'failed' && (
        <button type="button" className="link link--quiet small" onClick={enableLocation}>
          Try again
        </button>
      )}
      <button type="button" className="link link--quiet small" onClick={disableLocation}>
        Turn off
      </button>
    </>
  )
}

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
    <fieldset className="picker">
      <legend className="label">{legend}</legend>
      <div className="rows">
        {HALLS.map((hall) => {
          const status = halls.find((entry) => entry.id === hall.id)
          const meters = distances?.[hall.id]
          return (
            <label key={hall.id} className={value === hall.id ? 'row row--picked' : 'row'}>
              <input
                type="radio"
                name="hall"
                className="sr-only"
                checked={value === hall.id}
                onChange={() => onChange(hall.id)}
              />
              <span className="row__main">
                <span className="row__title">{hall.name}</span>
                {meters !== undefined && (
                  <span className="row__sub">
                    {meters <= HERE_METERS ? 'You’re here' : `${distance(meters)} away`}
                  </span>
                )}
              </span>
              {status && <span className="row__side">{describe(status)}</span>}
            </label>
          )
        })}
      </div>
      <div className="picker__assist">
        <LocationAssist />
      </div>
    </fieldset>
  )
}
