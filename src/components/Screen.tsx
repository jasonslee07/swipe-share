import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../hooks.ts'
import * as ui from '../ui.ts'

export type Tone = 'paper' | 'gold' | 'red' | 'black'

// Keep in step with the colors in index.css. This colors the browser's own bars.
const THEME_COLOR: Record<Tone, string> = {
  paper: '#ffffff',
  gold: '#ffd200',
  red: '#e21833',
  black: '#000000',
}

// Each of these sets the colors everything on the screen reads. They're written
// out in full so Tailwind finds them.
const SURFACE: Record<Tone, string> = {
  paper: 'surface-paper',
  gold: 'surface-gold',
  red: 'surface-red',
  black: 'surface-black',
}

/** A dining card, mid-swipe. Takes its color from the surface it's on. */
function Mark() {
  return (
    <svg className="size-6 text-mark" viewBox="0 0 24 24" aria-hidden="true">
      <g transform="rotate(-12 12 12)">
        <rect x="2" y="5.5" width="20" height="13" rx="1.2" fill="currentColor" />
        <rect x="2" y="8.3" width="20" height="3.2" fill="var(--bg)" />
      </g>
    </svg>
  )
}

/** Shown only once the connection has been down long enough to matter. */
function ReconnectingBar() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), 2500)
    return () => window.clearTimeout(timer)
  }, [])
  if (!shown) return null
  // The top padding keeps it clear of the notch when the app is running from the Home Screen.
  return (
    <p
      className="bg-black px-5 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5 text-center text-fine font-bold text-white"
      role="status"
    >
      Reconnecting…
    </p>
  )
}

/** Goes at the top of a screen. Nothing is there unless someone is signed in and cut off. */
export function Reconnecting() {
  const { user, live } = useStore()
  return user && !live ? <ReconnectingBar /> : null
}

/**
 * One full screen in one color. It colors the browser's own bars to match and
 * names the tab. What goes on it, and where, is up to whatever is inside.
 */
export function Surface(props: {
  tone?: Tone
  /** For the browser tab. */
  title?: string
  children: ReactNode
}) {
  const { tone = 'paper', title, children } = props

  useEffect(() => {
    document.documentElement.dataset.tone = tone
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[tone])
  }, [tone])

  useEffect(() => {
    document.title = title ? `${title} · SwipeShare` : 'SwipeShare'
  }, [title])

  return (
    <div className={`${SURFACE[tone]} flex min-h-dvh flex-col bg-surface text-copy`}>
      {children}
    </div>
  )
}

/** A surface set out the usual way: the wordmark on top, one column under it. */
export function Screen(props: {
  tone?: Tone
  /** For the browser tab. */
  title?: string
  /** Show the link to the account view. */
  account?: boolean
  children: ReactNode
}) {
  const { tone, title, account, children } = props
  const { user } = useStore()

  return (
    <Surface tone={tone} title={title}>
      <Reconnecting />
      <div
        className={`${ui.column} pt-[env(safe-area-inset-top)] pb-[max(1.5rem,env(safe-area-inset-bottom))]`}
      >
        <header className="flex min-h-14 items-center justify-between gap-4">
          <a
            className="inline-flex flex-none items-center gap-2 text-wordmark font-extrabold tracking-[-0.02em] text-ink"
            href="#"
          >
            <Mark />
            SwipeShare
          </a>
          {account && user && (
            <a className={`${ui.link} min-w-0 truncate`} href="#account">
              {user.name}
            </a>
          )}
        </header>
        {children}
      </div>
    </Surface>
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
    <h1 ref={ref} tabIndex={-1} className={ui.display}>
      {children}
    </h1>
  )
}
