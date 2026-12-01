import type { FormEvent, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { CODE_LENGTH, CODE_RESEND_GAP } from '../../shared/rules.ts'
import { Screen } from '../components/Screen.tsx'
import { explainSignIn, stopwatch } from '../copy.ts'
import { useAction, useStore } from '../hooks.ts'
import { sendCode, signInWithGoogle, verifyCode } from '../store.ts'
import * as ui from '../ui.ts'

/** The front door: what this is, a way in, and the small print. */
function Welcome({ children }: { children: ReactNode }) {
  return (
    <main className={ui.mainRoomy}>
      <h1 className={`${ui.display} flex flex-col`}>
        <span>Get swiped in.</span>
        <span className="text-red">Swipe someone in.</span>
      </h1>
      <p className={ui.lead}>
        SwipeShare pairs UMD students who need a meal with students at the dining hall who have a
        guest pass to spare.
      </p>

      {children}

      <p className={`${ui.fine} ${ui.foot}`}>
        A student project. Not affiliated with the University of Maryland or UMD Dining Services.
      </p>
    </main>
  )
}

/** One button. Google does the rest, and the server checks it was a UMD account. */
function GoogleStep() {
  const { signInProblem } = useStore()

  return (
    <Welcome>
      <div className="flex flex-col gap-4">
        <button type="button" className={ui.button} onClick={signInWithGoogle}>
          Sign in with Google
        </button>
        {signInProblem ? (
          <p className={ui.error} role="alert">
            {explainSignIn(signInProblem)}
          </p>
        ) : (
          <p className={ui.small}>Use your UMD account, the one that ends in @terpmail.umd.edu.</p>
        )}
      </div>
    </Welcome>
  )
}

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
    <Welcome>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <div className="flex flex-col gap-2">
          <label className={ui.label} htmlFor="email">
            UMD email
          </label>
          <input
            id="email"
            className={ui.input}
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
        <button className={ui.button} disabled={action.pending}>
          Email me a code
        </button>
        {action.error ? (
          <p className={ui.error} role="alert">
            {action.error}
          </p>
        ) : (
          <p className={ui.small}>
            No password. We send a {CODE_LENGTH}-digit code to sign you in.
          </p>
        )}
      </form>
    </Welcome>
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
    <main className={ui.mainRoomy}>
      <h1 className={ui.display}>Check your email</h1>
      <p className={ui.lead}>
        We sent a {CODE_LENGTH}-digit code to <strong>{email}</strong>.
      </p>

      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          check(code)
        }}
      >
        <div className="flex flex-col gap-2">
          <label className={ui.label} htmlFor="code">
            Code
          </label>
          {/* Big, evenly spaced digits in one ordinary field, so paste and the
              keyboard's code suggestion both work. */}
          <input
            id="code"
            className={`${ui.input} text-code font-bold tracking-[0.3em] tabular-nums`}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            value={code}
            onChange={(event) => change(event.target.value)}
          />
        </div>
        <button className={ui.button} disabled={verify.pending || code.length < CODE_LENGTH}>
          Sign in
        </button>
        {error && (
          <p className={ui.error} role="alert">
            {error}
          </p>
        )}
      </form>

      <div>
        <button
          type="button"
          className={ui.link}
          disabled={wait > 0 || resend.pending}
          onClick={sendAgain}
        >
          {wait > 0 ? `Send a new code in ${stopwatch(wait + 999)}` : 'Send a new code'}
        </button>
        <br />
        <button type="button" className={ui.link} onClick={onBack}>
          Use a different email
        </button>
      </div>
    </main>
  )
}

export function SignIn() {
  const { signIn } = useStore()
  const [email, setEmail] = useState<string | null>(null)
  return (
    <Screen title="Sign in">
      {signIn === 'google' ? (
        <GoogleStep />
      ) : email === null ? (
        <EmailStep onSent={setEmail} />
      ) : (
        <CodeStep email={email} onBack={() => setEmail(null)} />
      )}
    </Screen>
  )
}
