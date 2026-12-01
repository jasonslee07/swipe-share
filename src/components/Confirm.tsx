import { useState } from 'react'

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
      <button type="button" className="link" onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }

  return (
    <div className="confirm" role="group" aria-label={question}>
      <p className="label">{question}</p>
      <div className="confirm__choices">
        <button
          type="button"
          className="button button--outline button--compact"
          disabled={pending}
          onClick={onConfirm}
        >
          {yes}
        </button>
        <button type="button" className="link" onClick={() => setAsking(false)}>
          {no}
        </button>
      </div>
    </div>
  )
}
