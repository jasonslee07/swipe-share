import { useAction, usePush, useStore } from '../hooks.ts'
import { enablePush, needsHomeScreen } from '../push.ts'
import * as ui from '../ui.ts'

// Something optional: a line of explanation with its link right under it.
const offer = 'flex flex-col items-start'

/**
 * Offers notifications at the moment they'd help, and says plainly when they
 * can't work. Shows nothing once they're on.
 */
export function Notify({ why }: { why: string }) {
  const status = usePush()
  const { pushKey } = useStore()
  const action = useAction()

  if (status === 'checking' || status === 'on') return null

  if (status === 'unsupported') {
    return (
      <p className={`${offer} ${ui.small}`}>
        {needsHomeScreen
          ? 'To get notifications on an iPhone, add SwipeShare to your Home Screen first: tap Share, then Add to Home Screen.'
          : 'This browser can’t show notifications, so keep SwipeShare open.'}
      </p>
    )
  }

  if (status === 'blocked') {
    return (
      <p className={`${offer} ${ui.small}`}>
        Notifications are blocked for this site. Allow them in your browser settings, or keep
        SwipeShare open.
      </p>
    )
  }

  return (
    <div className={offer}>
      <p className={ui.small}>{action.error ?? why}</p>
      <button
        type="button"
        className={ui.link}
        disabled={action.pending}
        onClick={() => action.run(() => enablePush(pushKey))}
      >
        Turn on notifications
      </button>
    </div>
  )
}
