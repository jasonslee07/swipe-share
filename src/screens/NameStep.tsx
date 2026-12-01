import type { FormEvent } from 'react'
import { useState } from 'react'
import { NAME_MAX } from '../../shared/rules.ts'
import { Screen } from '../components/Screen.tsx'
import { useAction } from '../hooks.ts'
import { rename } from '../store.ts'
import * as ui from '../ui.ts'

/** Asked once, right after the first sign-in. */
export function NameStep() {
  const [name, setName] = useState('')
  const action = useAction()

  function submit(event: FormEvent) {
    event.preventDefault()
    void action.run(() => rename(name))
  }

  return (
    <Screen title="Your name">
      <main className={ui.mainRoomy}>
        <h1 className={ui.display}>What’s your first name?</h1>
        <p className={ui.lead}>
          It’s what the other person sees when you’re matched, so they know who to look for.
        </p>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="flex flex-col gap-2">
            <label className={ui.label} htmlFor="name">
              First name
            </label>
            <input
              id="name"
              className={ui.input}
              autoComplete="given-name"
              autoCapitalize="words"
              autoFocus
              required
              maxLength={NAME_MAX}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <button className={ui.button} disabled={action.pending}>
            Continue
          </button>
          {action.error && (
            <p className={ui.error} role="alert">
              {action.error}
            </p>
          )}
        </form>
      </main>
    </Screen>
  )
}
