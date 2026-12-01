import { useState } from 'react'
import * as ui from '../ui.ts'

/** A quiet link that asks once more before doing something the other person will feel. */
export function Confirm(props: {
  label: string
  question: string
  yes: string
  no: string
  pending?: boolean
  onConfirm: () => void
}) {
  const { label, question, yes, no, pending, onConfirm } = props
  const [asking, setAsking] = useState(false)

  if (!asking) {
    return (
      <button type="button" className={ui.link} onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-2" role="group" aria-label={question}>
      <p className={ui.label}>{question}</p>
      <div className="flex items-center gap-5">
        <button
          type="button"
          className={ui.buttonOutlineCompact}
          disabled={pending}
          onClick={onConfirm}
        >
          {yes}
        </button>
        <button type="button" className={ui.link} onClick={() => setAsking(false)}>
          {no}
        </button>
      </div>
    </div>
  )
}
