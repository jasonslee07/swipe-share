import type { FormEvent, KeyboardEvent } from 'react'
import { useState } from 'react'
import type { AppState, HallStatus } from '../../shared/api.ts'
import { nearestHall } from '../../shared/geo.ts'
import type { HallId } from '../../shared/halls.ts'
import { hallById, isHallId } from '../../shared/halls.ts'
import { CHECKIN_TTL } from '../../shared/rules.ts'
import { HallPicker } from '../components/HallPicker.tsx'
import { Notify } from '../components/Notify.tsx'
import { Screen } from '../components/Screen.tsx'
import { ago, clock, donorCount, REQUEST_MINUTES, waitingCount } from '../copy.ts'
import { useAction, useNearby, useNow } from '../hooks.ts'
import { readPref, writePref } from '../prefs.ts'
import { accept, checkIn, checkOut, requestSwipe } from '../store.ts'
import * as ui from '../ui.ts'

type Mode = 'need' | 'give'

const TABS: { mode: Mode; label: string }[] = [
  { mode: 'need', label: 'Need a swipe' },
  { mode: 'give', label: 'Give a swipe' },
]

const CHECKIN_MINUTES = Math.round(CHECKIN_TTL / 60_000)

// The two sides of the app. Set like headings, because they are the heading.
const tabButton = [
  '-mb-px border-b-4 border-transparent py-2',
  'text-tab font-extrabold tracking-[-0.02em] whitespace-nowrap text-gray-medium',
  'aria-selected:border-ink aria-selected:text-ink',
].join(' ')

type PanelProps = {
  halls: HallStatus[]
  hall: HallId | null
  onPick: (id: HallId) => void
}

function Need({ halls, hall, onPick }: PanelProps) {
  const action = useAction()
  const chosen = hall ? hallById(hall) : null

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!hall) return action.setError('Pick the dining hall you’re at first.')
    writePref('hall', hall)
    void action.run(() => requestSwipe(hall))
  }

  return (
    <form className="flex flex-col gap-6" onSubmit={submit}>
      <HallPicker
        legend="Which dining hall are you at?"
        value={hall}
        onChange={onPick}
        halls={halls}
        describe={(status) => donorCount(status.donors)}
      />
      <div className="flex flex-col gap-3">
        <button className={ui.button} disabled={action.pending}>
          {chosen ? `Request a swipe at ${chosen.short}` : 'Request a swipe'}
        </button>
        {action.error ? (
          <p className={ui.error} role="alert">
            {action.error}
          </p>
        ) : (
          <p className={ui.small}>
            Donors checked in {chosen ? `at ${chosen.short}` : 'there'} get notified. Your request
            stays open for {REQUEST_MINUTES} minutes.
          </p>
        )}
      </div>
    </form>
  )
}

function Give({ halls, hall, onPick }: PanelProps) {
  const action = useAction()
  const chosen = hall ? hallById(hall) : null

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!hall) return action.setError('Pick the dining hall you’re at first.')
    writePref('hall', hall)
    void action.run(() => checkIn(hall))
  }

  return (
    <form className="flex flex-col gap-6" onSubmit={submit}>
      <HallPicker
        legend="Which dining hall are you at?"
        value={hall}
        onChange={onPick}
        halls={halls}
        describe={(status) => waitingCount(status.waiting)}
      />
      <div className="flex flex-col gap-3">
        <button className={ui.button} disabled={action.pending}>
          {chosen ? `I’m at ${chosen.short}` : 'I’m here'}
        </button>
        {action.error ? (
          <p className={ui.error} role="alert">
            {action.error}
          </p>
        ) : (
          <p className={ui.small}>
            You’ll be listed for {CHECKIN_MINUTES} minutes. People asking see how many donors are
            around, not who.
          </p>
        )}
      </div>
    </form>
  )
}

/** A donor who has checked in: who's waiting here, and a way to leave. */
function Listed({ state }: { state: AppState }) {
  const now = useNow(15_000)
  const action = useAction()
  const checkin = state.checkin!
  const hall = hallById(checkin.hallId)

  return (
    <div className="flex flex-col gap-6">
      {/* A solid band across the screen, for the one thing that's true right now. */}
      <div className="-mx-5 bg-ink px-5 pt-5 pb-5.5 text-surface">
        <p className="text-band/[1.15] font-extrabold tracking-[-0.015em]">
          You’re listed at {hall.short}
        </p>
        <p>Until {clock(checkin.expiresAt)}. Anyone who asks for a swipe here can reach you.</p>
      </div>

      <section className="flex flex-col gap-3">
        <h2 className={ui.label}>Waiting now</h2>
        {state.waiting.length === 0 ? (
          <p>No one yet.</p>
        ) : (
          <ul className={ui.rows}>
            {state.waiting.map((request) => (
              <li key={request.id} className={ui.row}>
                <span className="min-w-0">
                  <span className={`${ui.rowTitle} text-ink`}>{request.name}</span>
                  <span className={ui.rowSub}>Asked {ago(now - request.createdAt)}</span>
                </span>
                <button
                  type="button"
                  className={ui.buttonCompact}
                  disabled={action.pending}
                  onClick={() => action.run(() => accept(request.id))}
                >
                  Swipe in
                </button>
              </li>
            ))}
          </ul>
        )}
        {action.error && (
          <p className={ui.error} role="alert">
            {action.error}
          </p>
        )}
      </section>

      <Notify why="Get a notification when someone asks, even with SwipeShare closed." />

      <button
        type="button"
        className={ui.buttonOutline}
        disabled={action.pending}
        onClick={() => action.run(checkOut)}
      >
        I’ve left
      </button>
    </div>
  )
}

export function Home({ state }: { state: AppState }) {
  const [mode, setMode] = useState<Mode>(() =>
    state.checkin || readPref('mode') === 'give' ? 'give' : 'need',
  )
  // The hall is whichever of these we know, best first: the one picked by
  // hand just now, the one location says is closest, the one used last time.
  const [picked, setPicked] = useState<HallId | null>(null)
  const [remembered] = useState(() => readPref('hall'))
  const { distances } = useNearby()
  const hall =
    picked ??
    (distances && nearestHall(distances)?.id) ??
    (isHallId(remembered) ? remembered : null)

  function show(next: Mode) {
    setMode(next)
    writePref('mode', next)
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const next = mode === 'need' ? 'give' : 'need'
    show(next)
    document.getElementById(`tab-${next}`)?.focus()
  }

  function pick(id: HallId) {
    setPicked(id)
    writePref('hall', id)
  }

  return (
    <Screen account>
      <main className={ui.main}>
        <div
          className="flex gap-[clamp(1rem,5vw,1.5rem)] border-b border-gray-light"
          role="tablist"
          aria-label="What you’re here for"
          onKeyDown={onKeyDown}
        >
          {TABS.map((tab) => (
            <button
              key={tab.mode}
              type="button"
              role="tab"
              id={`tab-${tab.mode}`}
              className={tabButton}
              aria-selected={mode === tab.mode}
              aria-controls="panel"
              tabIndex={mode === tab.mode ? 0 : -1}
              onClick={() => show(tab.mode)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id="panel" aria-labelledby={`tab-${mode}`}>
          {mode === 'need' ? (
            <Need halls={state.halls} hall={hall} onPick={pick} />
          ) : state.checkin ? (
            <Listed state={state} />
          ) : (
            <Give halls={state.halls} hall={hall} onPick={pick} />
          )}
        </div>
      </main>
    </Screen>
  )
}
