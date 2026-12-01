import { useRef, useState } from 'react'
import type { Engagement } from '../../shared/api.ts'
import { NOTE_MAX } from '../../shared/rules.ts'
import { saveNote } from '../store.ts'
import * as ui from '../ui.ts'

const SAVE_AFTER = 800

/** "Red backpack, by the doors." Saves itself; there's no button to forget. */
export function NoteField({ engagement, label }: { engagement: Engagement; label: string }) {
  const [text, setText] = useState(engagement.note)
  const saved = useRef(engagement.note)
  const timer = useRef<number | undefined>(undefined)

  function save(value: string) {
    window.clearTimeout(timer.current)
    const note = value.trim()
    if (note === saved.current) return
    const before = saved.current
    saved.current = note
    saveNote(engagement.id, note).catch(() => {
      // Try again on the next change.
      saved.current = before
    })
  }

  function change(value: string) {
    setText(value)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => save(value), SAVE_AFTER)
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        save(text)
      }}
    >
      <label className={ui.label} htmlFor="note">
        {label}
      </label>
      <input
        id="note"
        className={ui.input}
        value={text}
        maxLength={NOTE_MAX}
        placeholder="Red backpack, by the doors"
        autoComplete="off"
        enterKeyHint="done"
        onChange={(event) => change(event.target.value)}
        onBlur={() => save(text)}
      />
    </form>
  )
}
