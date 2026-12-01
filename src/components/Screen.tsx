import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../hooks.ts'

export type Tone = 'paper' | 'gold' | 'red' | 'black'

// Keep in step with tokens.css. This colors the browser's own bars.
const THEME_COLOR: Record<Tone, string> = {
  paper: '#ffffff',
  gold: '#ffd200',
  red: '#e21833',
  black: '#000000',
}

/** A dining card, mid-swipe. Takes its color from the surface it's on. */
function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
      <g transform="rotate(-12 12 12)">
        <rect x="2" y="5.5" width="20" height="13" rx="1.2" fill="currentColor" />
        <rect x="2" y="8.3" width="20" height="3.2" fill="var(--bg)" />
      </g>
    </svg>
  )
}

/** Shown only once the connection has been down long enough to matter. */
function Reconnecting() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), 2500)
    return () => window.clearTimeout(timer)
  }, [])
  if (!shown) return null
  return (
    <p className="strip" role="status">
      Reconnecting…
    </p>
  )
}

/** One full screen in one color, with the wordmark on top. */
export function Screen(props: {
  tone?: Tone
  /** For the browser tab. */
  title?: string
  /** Show the link to the account view. */
  account?: boolean
  children: ReactNode
}) {
  const { tone = 'paper', title, account, children } = props
  const { user, live } = useStore()

  useEffect(() => {
    document.documentElement.dataset.tone = tone
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[tone])
  }, [tone])

  useEffect(() => {
    document.title = title ? `${title} · SwipeShare` : 'SwipeShare'
  }, [title])

  return (
    <div className={`surface surface--${tone}`}>
      {user && !live && <Reconnecting />}
      <div className="column">
        <header className="masthead">
          <a className="wordmark" href="#">
            <Mark />
            SwipeShare
          </a>
          {account && user && (
            <a className="link masthead__account" href="#account">
              {user.name}
            </a>
          )}
        </header>
        {children}
      </div>
    </div>
  )
}

/**
 * The big line on a screen that appeared because something happened (a match,
 * a cancellation). Takes focus so a screen reader says it.
 */
export function Headline({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className="display">
      {children}
    </h1>
  )
}
