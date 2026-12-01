import type { AppState, Engagement } from '../../shared/api.ts'
import { hallById } from '../../shared/halls.ts'
import { MATCH_TTL } from '../../shared/rules.ts'
import type { Tone } from '../components/Screen.tsx'
import { Headline, Screen } from '../components/Screen.tsx'
import { REQUEST_MINUTES } from '../copy.ts'
import { useAction } from '../hooks.ts'
import { checkIn, dismiss, requestSwipe } from '../store.ts'
import * as ui from '../ui.ts'

type Choice = { label: string; run: () => Promise<unknown> }

type Outcome = {
  tone: Tone
  headline: string
  detail: string
  primary: Choice
  secondary?: Choice
}

/** Works out what to say about a request that's over, for the person looking. */
function describe(state: AppState, engagement: Engagement): Outcome {
  const hall = hallById(engagement.hallId)
  const partner = engagement.partner?.name || 'Someone'
  const close = () => dismiss(engagement.id)

  if (engagement.status === 'completed') {
    if (engagement.role === 'requester') {
      return {
        tone: 'black',
        headline: 'You’re in.',
        detail: `Enjoy your meal. ${partner} used a guest pass for you.`,
        primary: { label: 'Done', run: close },
      }
    }
    const { given } = state.me
    return {
      tone: 'black',
      headline: `${partner} is in.`,
      detail: `Thanks for sharing a swipe. ${given === 1 ? 'That’s your first.' : `That’s ${given} so far.`}`,
      primary: { label: 'Done', run: close },
      secondary: {
        label: `Stay listed at ${hall.short} for another`,
        run: async () => {
          await checkIn(hall.id)
          await close()
        },
      },
    }
  }

  if (engagement.status === 'cancelled') {
    return {
      tone: 'paper',
      headline: `${partner} cancelled.`,
      detail: state.checkin
        ? `They don’t need a swipe anymore. You’re still listed at ${hallById(state.checkin.hallId).short}.`
        : 'They don’t need a swipe anymore.',
      primary: { label: 'OK', run: close },
    }
  }

  // Expired. With a partner, the match ran out; without one, nobody ever accepted.
  if (engagement.partner) {
    return {
      tone: 'paper',
      headline: 'This one timed out.',
      detail: `Neither of you confirmed the swipe within ${Math.round(MATCH_TTL / 60_000)} minutes.`,
      primary: { label: 'OK', run: close },
    }
  }
  return {
    tone: 'paper',
    headline: 'No one picked this up.',
    detail: `No donor at ${hall.short} accepted within ${REQUEST_MINUTES} minutes. It may just be a slow time.`,
    primary: { label: `Ask again at ${hall.short}`, run: () => requestSwipe(hall.id) },
    secondary: { label: 'Not now', run: close },
  }
}

/** How a request ended. Stays until it's dismissed, so nobody misses it. */
export function Result({ state, engagement }: { state: AppState; engagement: Engagement }) {
  const action = useAction()
  const { tone, headline, detail, primary, secondary } = describe(state, engagement)

  return (
    <Screen tone={tone} title={headline}>
      <main className={ui.mainRoomy}>
        <Headline>{headline}</Headline>
        <p className={ui.lead}>{detail}</p>

        <div className={ui.foot}>
          {action.error && (
            <p className={ui.error} role="alert">
              {action.error}
            </p>
          )}
          <button
            type="button"
            className={ui.button}
            disabled={action.pending}
            onClick={() => action.run(primary.run)}
          >
            {primary.label}
          </button>
          {secondary && (
            <button
              type="button"
              className={ui.link}
              disabled={action.pending}
              onClick={() => action.run(secondary.run)}
            >
              {secondary.label}
            </button>
          )}
        </div>
      </main>
    </Screen>
  )
}
