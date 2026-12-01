import type { FormEvent } from 'react'
import { useState } from 'react'
import { NAME_MAX } from '../../shared/rules.ts'
import { Screen } from '../components/Screen.tsx'
import { useAction } from '../hooks.ts'
import { rename } from '../store.ts'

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
      <main className="main main--roomy">
        <h1 className="display">What’s your first name?</h1>
        <p className="lead">
          It’s what the other person sees when you’re matched, so they know who to look for.
        </p>
        <form className="form" onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="name">
              First name
            </label>
            <input
              id="name"
              className="input"
              autoComplete="given-name"
              autoCapitalize="words"
              autoFocus
              required
              maxLength={NAME_MAX}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <button className="button" disabled={action.pending}>
            Continue
          </button>
          {action.error && (
            <p className="error" role="alert">
              {action.error}
            </p>
          )}
        </form>
      </main>
    </Screen>
  )
}
