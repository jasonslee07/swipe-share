import type { AppState, Engagement } from '../../shared/api.ts'
import { hallById } from '../../shared/halls.ts'
import { NoteField } from '../components/NoteField.tsx'
import { Notify } from '../components/Notify.tsx'
import { Headline, Screen } from '../components/Screen.tsx'
import { clock, stopwatch } from '../copy.ts'
import { useAction, useNow } from '../hooks.ts'
import { cancel } from '../store.ts'
import * as ui from '../ui.ts'

/** The requester's screen while the request is open. Gold means "hold on". */
export function Waiting({ state, engagement }: { state: AppState; engagement: Engagement }) {
  const now = useNow(1000)
  const action = useAction()
  const hall = hallById(engagement.hallId)
  const donors = state.halls.find((entry) => entry.id === hall.id)?.donors ?? 0

  return (
    <Screen tone="gold" title="Looking for a swipe">
      <main className={ui.main}>
        <Headline>Looking for a swipe at {hall.short}</Headline>

        <p
          className="text-timer/[0.9] font-extrabold tracking-[-0.04em] text-ink tabular-nums"
          role="timer"
          aria-label="Time since you asked"
        >
          {stopwatch(now - engagement.createdAt)}
        </p>

        <div className="flex flex-col gap-3">
          {engagement.reopened && (
            <p>
              <strong>The donor who accepted had to back out.</strong> Your request is open again.
            </p>
          )}
          <p>
            {donors === 0
              ? `No donors are checked in at ${hall.short} right now. Anyone who checks in will see your request.`
              : donors === 1
                ? `1 donor is checked in at ${hall.short} and can see your request.`
                : `${donors} donors are checked in at ${hall.short} and can see your request.`}
          </p>
          <p>It stays open until {clock(engagement.expiresAt)}.</p>
        </div>

        <NoteField engagement={engagement} label="How will they spot you?" />

        <Notify why="Putting your phone away? Get a notification when someone accepts." />

        <div className={ui.foot}>
          {action.error && (
            <p className={ui.error} role="alert">
              {action.error}
            </p>
          )}
          <button
            type="button"
            className={ui.buttonOutline}
            disabled={action.pending}
            onClick={() => action.run(() => cancel(engagement.id))}
          >
            Cancel request
          </button>
        </div>
      </main>
    </Screen>
  )
}
