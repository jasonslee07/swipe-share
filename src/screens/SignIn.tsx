import type { FormEvent } from 'react'
import { useEffect, useState } from 'react'
import { CODE_LENGTH, CODE_RESEND_GAP } from '../../shared/rules.ts'
import { Screen } from '../components/Screen.tsx'
import { stopwatch } from '../copy.ts'
import { useAction } from '../hooks.ts'
import { sendCode, verifyCode } from '../store.ts'

function EmailStep({ onSent }: { onSent: (email: string) => void }) {
  const [email, setEmail] = useState('')
  const action = useAction()

  function submit(event: FormEvent) {
    event.preventDefault()
    const address = email.trim()
    void action.run(async () => {
      await sendCode(address)
      onSent(address)
    })
  }

  return (
    <main className="main main--roomy">
      <h1 className="display headline">
        <span>Get swiped in.</span>
        <span className="headline__second">Swipe someone in.</span>
      </h1>
      <p className="lead">
        SwipeShare pairs UMD students who need a meal with students at the dining hall who have a
        guest pass to spare.
      </p>

      <form className="form" onSubmit={submit}>
        <div className="field">
          <label className="label" htmlFor="email">
            UMD email
          </label>
          <input
            id="email"
            className="input"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@terpmail.umd.edu"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <button className="button" disabled={action.pending}>
          Email me a code
        </button>
        {action.error ? (
          <p className="error" role="alert">
            {action.error}
          </p>
        ) : (
          <p className="small">No password. We send a {CODE_LENGTH}-digit code to sign you in.</p>
        )}
      </form>

      <p className="fine foot">
        A student project. Not affiliated with the University of Maryland or UMD Dining Services.
      </p>
    </main>
  )
}

function CodeStep({ email, onBack }: { email: string; onBack: () => void }) {
  const [code, setCode] = useState('')
  const [sentAt, setSentAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  const verify = useAction()
  const resend = useAction()

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const wait = sentAt + CODE_RESEND_GAP - now

  function check(value: string) {
    void verify.run(() => verifyCode(email, value))
  }

  function change(value: string) {
    const digits = value.replace(/\D/g, '').slice(0, CODE_LENGTH)
    setCode(digits)
    // The last digit is the submit button.
    if (digits.length === CODE_LENGTH && digits !== code) check(digits)
  }

  function sendAgain() {
    void resend.run(async () => {
      await sendCode(email)
      setSentAt(Date.now())
      setCode('')
      verify.setError(null)
    })
  }

  const error = verify.error ?? resend.error

  return (
    <main className="main main--roomy">
      <h1 className="display">Check your email</h1>
      <p className="lead">
        We sent a {CODE_LENGTH}-digit code to <strong>{email}</strong>.
      </p>

      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault()
          check(code)
        }}
      >
        <div className="field">
          <label className="label" htmlFor="code">
            Code
          </label>
          <input
            id="code"
            className="input input--code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            value={code}
            onChange={(event) => change(event.target.value)}
          />
        </div>
        <button className="button" disabled={verify.pending || code.length < CODE_LENGTH}>
          Sign in
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>

      <div>
        <button
          type="button"
          className="link"
          disabled={wait > 0 || resend.pending}
          onClick={sendAgain}
        >
          {wait > 0 ? `Send a new code in ${stopwatch(wait + 999)}` : 'Send a new code'}
        </button>
        <br />
        <button type="button" className="link" onClick={onBack}>
          Use a different email
        </button>
      </div>
    </main>
  )
}

export function SignIn() {
  const [email, setEmail] = useState<string | null>(null)
  return (
    <Screen title="Sign in">
      {email === null ? (
        <EmailStep onSent={setEmail} />
      ) : (
        <CodeStep email={email} onBack={() => setEmail(null)} />
      )}
    </Screen>
  )
}
