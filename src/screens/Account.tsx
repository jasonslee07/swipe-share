import type { FormEvent } from 'react'
import { useState } from 'react'
import type { AppState } from '../../shared/api.ts'
import { NAME_MAX } from '../../shared/rules.ts'
import { Confirm } from '../components/Confirm.tsx'
import { Screen } from '../components/Screen.tsx'
import { disableLocation, enableLocation } from '../geo.ts'
import { useAction, useNearby, usePush, useStore } from '../hooks.ts'
import { disablePush, enablePush, needsHomeScreen } from '../push.ts'
import { deleteAccount, rename, signOut } from '../store.ts'
import * as ui from '../ui.ts'

// A setting: what it is on the left, the switch for it on the right.
const setting =
  'flex min-h-17 items-center justify-between gap-4 border-t border-ink py-3 last:border-b'
const settingText = 'flex flex-col gap-0.5'
const settingLink = `${ui.link} flex-none`

function NameForm({ current }: { current: string }) {
  const [name, setName] = useState(current)
  const action = useAction()

  function submit(event: FormEvent) {
    event.preventDefault()
    void action.run(() => rename(name))
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label className={ui.label} htmlFor="name">
        First name
      </label>
      <div className="flex gap-2">
        <input
          id="name"
          className={`${ui.input} min-w-0 flex-1`}
          autoComplete="given-name"
          autoCapitalize="words"
          required
          maxLength={NAME_MAX}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          className={ui.buttonOutlineInline}
          disabled={action.pending || name.trim() === current}
        >
          Save
        </button>
      </div>
      {action.error && (
        <p className={ui.error} role="alert">
          {action.error}
        </p>
      )}
    </form>
  )
}

function NotificationSetting() {
  const status = usePush()
  const { pushKey } = useStore()
  const action = useAction()

  const detail = {
    checking: 'Checking…',
    on: 'On for this device.',
    off: 'Off. Turn them on to hear about requests and matches with SwipeShare closed.',
    blocked: 'Blocked for this site. Allow them in your browser settings first.',
    unsupported: needsHomeScreen
      ? 'On an iPhone, add SwipeShare to your Home Screen first: tap Share, then Add to Home Screen.'
      : 'This browser can’t show notifications.',
  }[status]

  return (
    <div className={setting}>
      <div className={settingText}>
        <h2 className={ui.label}>Notifications</h2>
        <p className={ui.small}>{action.error ?? detail}</p>
      </div>
      {(status === 'on' || status === 'off') && (
        <button
          type="button"
          className={settingLink}
          disabled={action.pending}
          onClick={() => action.run(() => (status === 'on' ? disablePush() : enablePush(pushKey)))}
        >
          {status === 'on' ? 'Turn off' : 'Turn on'}
        </button>
      )}
    </div>
  )
}

function LocationSetting() {
  const { status } = useNearby()
  const on = status !== 'off'

  return (
    <div className={setting}>
      <div className={settingText}>
        <h2 className={ui.label}>Location</h2>
        <p className={ui.small}>
          {status === 'blocked'
            ? 'Blocked for this site. Allow it in your browser settings first.'
            : 'Picks the dining hall you’re closest to. Your location stays on this device.'}
        </p>
      </div>
      <button type="button" className={settingLink} onClick={on ? disableLocation : enableLocation}>
        {on ? 'Turn off' : 'Turn on'}
      </button>
    </div>
  )
}

export function Account({ state }: { state: AppState }) {
  const action = useAction()
  const { me } = state

  return (
    <Screen title="Account">
      <main className={ui.main}>
        <div>
          <a className={ui.link} href="#">
            Back
          </a>
          <h1 className={ui.display}>Account</h1>
        </div>

        <NameForm current={me.name} />

        <div>
          <div className={setting}>
            <div className={settingText}>
              <h2 className={ui.label}>Email</h2>
              <p className={ui.small}>{me.email}</p>
            </div>
          </div>
          <NotificationSetting />
          <LocationSetting />
          <div className={setting}>
            <div className={settingText}>
              <h2 className={ui.label}>Swipes</h2>
              <p className={ui.small}>
                {me.given} shared, {me.received} received.
              </p>
            </div>
          </div>
        </div>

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
            onClick={() => action.run(signOut)}
          >
            Sign out
          </button>
          <Confirm
            label="Delete my account"
            question="Delete your account and everything in it?"
            yes="Delete"
            no="Keep it"
            pending={action.pending}
            onConfirm={() => action.run(deleteAccount)}
          />
          <p className={ui.fine}>
            A student project. Not affiliated with the University of Maryland or UMD Dining
            Services.
          </p>
        </div>
      </main>
    </Screen>
  )
}
