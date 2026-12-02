import type { FormEvent, KeyboardEvent } from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Engagement } from '../../shared/api.ts'
import { MESSAGE_MAX } from '../../shared/rules.ts'
import { Reconnecting, Surface } from '../components/Screen.tsx'
import { clock } from '../copy.ts'
import { useOutbox, useStore } from '../hooks.ts'
import type { Outgoing } from '../outbox.ts'
import { retry, say } from '../outbox.ts'
import { clearNotifications } from '../push.ts'
import { markRead } from '../store.ts'
import * as ui from '../ui.ts'

// What two people on their way to each other say most. One tap sends it.
const QUICK_REPLIES = ['I’m here', 'On my way', 'Running late', 'Where are you?']

/** Messages from one person this close together are shown as one turn. */
const TURN_GAP = 2 * 60_000

/** A message as the conversation shows it: the server's copy, or one still on its way there. */
type Line = {
  /** The sending app's name for it. Two people can pick the same one. */
  key: string
  mine: boolean
  text: string
  at: number
  /** Null until the server has it. */
  id: number | null
  /** Why it didn't send, if it didn't. */
  problem: string | null
}

/** What one person said before the other spoke, under their name once. */
type Turn = { mine: boolean; at: number; lines: Line[] }

function linesOf(engagement: Engagement, outbox: readonly Outgoing[]): Line[] {
  const arrived = new Set(engagement.messages.filter((m) => m.mine).map((m) => m.key))
  const waiting = outbox.filter((o) => o.requestId === engagement.id && !arrived.has(o.key))
  return [
    ...engagement.messages.map((m) => ({
      key: m.key,
      mine: m.mine,
      text: m.text,
      at: m.sentAt,
      id: m.id,
      problem: null,
    })),
    ...waiting.map((o) => ({
      key: o.key,
      mine: true,
      text: o.text,
      at: o.at,
      id: null,
      problem: o.problem,
    })),
  ]
}

function turnsOf(lines: Line[]): Turn[] {
  const turns: Turn[] = []
  for (const line of lines) {
    const turn = turns.at(-1)
    const before = turn?.lines.at(-1)
    if (turn && before && turn.mine === line.mine && line.at - before.at < TURN_GAP) {
      turn.lines.push(line)
    } else {
      turns.push({ mine: line.mine, at: line.at, lines: [line] })
    }
  }
  return turns
}

/** Stays the same when a message on its way becomes the server's copy, so it isn't drawn twice. */
function nameOf(line: Line): string {
  return `${line.mine ? 'mine' : 'theirs'}-${line.key}`
}

function toEnd() {
  window.scrollTo(0, document.documentElement.scrollHeight)
}

/** The bottom of the page is on screen, give or take a line. */
function atEnd(): boolean {
  return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 48
}

/** The field, the button, and the things to say without typing. */
function Composer({ partner, onSend }: { partner: string; onSend: (text: string) => void }) {
  const [draft, setDraft] = useState('')
  /** The field has the keyboard. */
  const [typing, setTyping] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)

  // The field is as tall as what's typed in it: one line to start, like every
  // other field, then up to a few more.
  useLayoutEffect(() => {
    const box = field.current
    if (!box) return
    box.style.height = 'auto'
    box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`
  }, [draft])

  function submit(event?: FormEvent) {
    event?.preventDefault()
    const text = draft.trim()
    if (!text) return
    onSend(text)
    setDraft('')
  }

  // Enter sends: a message is one line, so there's no second line to start.
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    submit()
  }

  // A phone's keyboard doesn't always say which key was pressed, so the new
  // line itself is caught too, whichever way it comes. Pasting several lines
  // isn't typing one, and is left alone.
  useEffect(() => {
    const box = field.current
    if (!box) return
    function onBeforeInput(event: InputEvent) {
      const newLine =
        event.inputType === 'insertLineBreak' ||
        event.inputType === 'insertParagraph' ||
        (event.inputType === 'insertText' && event.data === '\n')
      if (!newLine) return
      event.preventDefault()
      submit()
    }
    box.addEventListener('beforeinput', onBeforeInput)
    return () => box.removeEventListener('beforeinput', onBeforeInput)
  })

  return (
    <>
      {/* Out of the way while typing: a phone's keyboard leaves little room. */}
      {!typing && !draft.trim() && (
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Quick replies">
          {QUICK_REPLIES.map((reply) => (
            <button
              key={reply}
              type="button"
              className={ui.buttonOutlineCompact}
              onClick={() => onSend(reply)}
            >
              {reply}
            </button>
          ))}
        </div>
      )}
      <form className="flex items-end gap-2" onSubmit={submit}>
        <textarea
          ref={field}
          className={`${ui.input} max-h-[8.25rem] min-h-14 min-w-0 flex-1 resize-none py-[0.8125rem]`}
          rows={1}
          maxLength={MESSAGE_MAX}
          // An example, like the other fields have. A name here can be too long for one line.
          placeholder="I’m by the side door"
          aria-label={`Message ${partner}`}
          enterKeyHint="send"
          value={draft}
          // Nothing but spaces, or a new line that slipped through, is an empty field.
          onChange={(event) => setDraft(event.target.value.trim() ? event.target.value : '')}
          onKeyDown={onKeyDown}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
        />
        {/* Pressing Send leaves the keyboard up, ready for the next message. */}
        <button
          className={ui.buttonOutlineInline}
          disabled={!draft.trim()}
          onMouseDown={(event) => event.preventDefault()}
        >
          Send
        </button>
      </form>
      {draft.length >= MESSAGE_MAX && (
        <p className={ui.small}>That’s as long as one message can be.</p>
      )}
    </>
  )
}

/**
 * The conversation between a matched pair. It's part of the match, so it's red
 * too. Set as a ruled log like every other list here: who, when, what.
 */
export function Chat({ engagement }: { engagement: Engagement }) {
  const partner = engagement.partner?.name || 'Someone'
  const outbox = useOutbox()
  const { live } = useStore()
  const lines = linesOf(engagement, outbox)
  const last = lines.at(-1)

  const heading = useRef<HTMLHeadingElement>(null)
  const page = useRef<HTMLElement>(null)
  /** The newest message is on screen, and should stay there as more arrive. */
  const pinned = useRef(true)
  /** A message came in while an older part of the conversation was on screen. */
  const [below, setBelow] = useState(false)

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])

  // Opens on the newest message, before anything is drawn, so it doesn't jump there.
  useLayoutEffect(toEnd, [])

  useEffect(() => {
    function onScroll() {
      pinned.current = atEnd()
      if (pinned.current) setBelow(false)
    }
    // Whatever makes the page taller (a message, a longer draft, the quick
    // replies coming back) would push the newest message out of sight.
    const observer = new ResizeObserver(() => {
      if (pinned.current) toEnd()
    })
    observer.observe(page.current!)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', onScroll)
    }
  }, [])

  const count = lines.length
  const counted = useRef(count)
  useEffect(() => {
    if (count > counted.current && !pinned.current) setBelow(true)
    counted.current = count
  }, [count])

  // Read means it was on screen: the app in front, and the conversation not
  // scrolled back to something older while a new message waits below.
  const newest = engagement.messages.findLast((message) => !message.mine)?.id ?? 0
  useEffect(() => {
    if (newest <= engagement.read) return
    function mark() {
      if (document.visibilityState !== 'visible' || !pinned.current) return
      // If this doesn't get through, the next message or the connection coming back tries again.
      markRead(engagement.id, newest).catch(() => {})
      // The notification about it has nothing left to say.
      void clearNotifications(engagement.id)
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [engagement.id, engagement.read, newest, live, below])

  function send(text: string) {
    // Sending from further up the conversation comes back down to it.
    pinned.current = true
    setBelow(false)
    toEnd()
    say(engagement.id, text)
  }

  return (
    <Surface tone="red" title={`Messages with ${partner}`}>
      <header className="sticky top-0 bg-surface">
        <Reconnecting />
        <div className="mx-auto w-full max-w-[30rem] border-b-2 border-ink pt-[env(safe-area-inset-top)]">
          <div className="flex min-h-14 items-center gap-4 px-5">
            <a className={`${ui.link} flex-none`} href="#">
              Back
            </a>
            <h1
              ref={heading}
              tabIndex={-1}
              className="min-w-0 truncate text-wordmark font-extrabold tracking-[-0.02em] text-ink focus:outline-none"
            >
              Messages with {partner}
            </h1>
          </div>
        </div>
      </header>

      <main ref={page} className={ui.column}>
        {/* The conversation sits at the bottom, next to the field, where a thumb and the keyboard are. */}
        <div className="mt-auto pt-8">
          <p className={`${ui.small} pb-4`}>
            These go to {partner} and nobody else. They’re deleted when the swipe is over.
          </p>
          <div role="log" aria-label={`Messages with ${partner}`}>
            <ol className="-mx-5">
              {turnsOf(lines).map((turn) => (
                <li key={nameOf(turn.lines[0])} className="border-t border-ink px-5 pt-3 pb-3.5">
                  <p className="flex items-baseline justify-between gap-4 text-small">
                    <span className="min-w-0 truncate font-bold">
                      {turn.mine ? 'You' : partner}
                    </span>
                    <time
                      className="flex-none tabular-nums"
                      dateTime={new Date(turn.at).toISOString()}
                    >
                      {clock(turn.at)}
                    </time>
                  </p>
                  <div className="flex flex-col gap-2">
                    {turn.lines.map((line) => (
                      <div key={nameOf(line)}>
                        <p className="text-fact/[1.3] wrap-anywhere">{line.text}</p>
                        {line.problem ? (
                          <p className="flex flex-wrap items-center gap-x-3">
                            <span className={`${ui.error} text-small`}>{line.problem}</span>
                            <button
                              type="button"
                              className={ui.link}
                              onClick={() => retry(line.key)}
                            >
                              Try again
                            </button>
                          </p>
                        ) : line.id === null ? (
                          <p className="text-small">Sending…</p>
                        ) : (
                          // Only under the last thing said, and only if this person said it:
                          // a reply is its own proof the message was read.
                          line === last &&
                          line.mine && (
                            <p className="text-small">
                              {line.id <= engagement.partnerRead ? 'Read' : 'Sent'}
                            </p>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="sticky bottom-0 -mx-5 flex flex-col gap-3 border-t-2 border-ink bg-surface px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {below && (
            <button type="button" className={`${ui.link} self-start`} onClick={toEnd}>
              New message below
            </button>
          )}
          <Composer partner={partner} onSend={send} />
        </div>
      </main>
    </Surface>
  )
}
