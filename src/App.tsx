import { useEffect } from 'react'
import { Screen } from './components/Screen.tsx'
import { useHash, useStore } from './hooks.ts'
import { Account } from './screens/Account.tsx'
import { Chat } from './screens/Chat.tsx'
import { Home } from './screens/Home.tsx'
import { Matched } from './screens/Matched.tsx'
import { NameStep } from './screens/NameStep.tsx'
import { Result } from './screens/Result.tsx'
import { SignIn } from './screens/SignIn.tsx'
import { Waiting } from './screens/Waiting.tsx'
import * as ui from './ui.ts'

export default function App() {
  const { ready, unreachable, user, state } = useStore()
  const hash = useHash()

  // The conversation ends with the match. Its address is taken down with it, so
  // the next match doesn't open on a conversation nobody has started.
  const matched = state?.engagement?.status === 'matched'
  useEffect(() => {
    if (hash === '#chat' && state && !matched) {
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [hash, state, matched])

  // Still finding out who this is. No spinner: it's almost always instant.
  if (!ready || (user && !state)) {
    return (
      <Screen>
        {unreachable && (
          <main className={ui.mainRoomy}>
            <p className={ui.lead} role="status">
              Can’t reach SwipeShare. Trying again…
            </p>
          </main>
        )}
      </Screen>
    )
  }

  if (!user || !state) return <SignIn />
  if (!user.name) return <NameStep />

  // A request in progress takes over the app until it's over and dismissed.
  const { engagement } = state
  if (engagement) {
    if (engagement.status === 'open') {
      return <Waiting key={engagement.id} state={state} engagement={engagement} />
    }
    if (engagement.status === 'matched') {
      if (hash === '#chat') return <Chat key={engagement.id} engagement={engagement} />
      return <Matched key={engagement.id} engagement={engagement} />
    }
    return <Result key={engagement.id} state={state} engagement={engagement} />
  }

  if (hash === '#account') return <Account state={state} />
  return <Home state={state} />
}
