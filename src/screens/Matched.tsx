import type { Engagement } from '../../shared/api.ts'
import { hallById } from '../../shared/halls.ts'
import { Confirm } from '../components/Confirm.tsx'
import { NoteField } from '../components/NoteField.tsx'
import { Headline, Screen } from '../components/Screen.tsx'
import { useAction } from '../hooks.ts'
import { cancel, confirmDone, release } from '../store.ts'
import * as ui from '../ui.ts'

// Who, where: the facts of a match, one ruled line each.
const fact = 'border-t border-ink pt-3 pb-3.5 last:border-b'
const factName = 'text-small font-bold'
const factValue = 'text-fact/[1.3] wrap-anywhere'

/** Both people see this once a donor accepts. Red means "go". */
export function Matched({ engagement }: { engagement: Engagement }) {
  const action = useAction()
  const hall = hallById(engagement.hallId)
  const asking = engagement.role === 'requester'
  const partner = engagement.partner?.name || 'Someone'
  const theirNote = engagement.partner?.note

  return (
    <Screen tone="red" title={`Meet ${partner}`}>
      <main className={ui.main}>
        <Headline>
          {asking ? `${partner} is swiping you in` : `You’re swiping ${partner} in`}
        </Headline>

        <dl className="flex flex-col">
          <div className={fact}>
            <dt className={factName}>Meet at</dt>
            <dd className={factValue}>
              <strong>{hall.name}</strong>
              <br />
              {hall.meet}
            </dd>
          </div>
          {theirNote && (
            <div className={fact}>
              <dt className={factName}>How to spot {partner}</dt>
              <dd className={factValue}>{theirNote}</dd>
            </div>
          )}
          {!asking && (
            <div className={fact}>
              <dt className={factName}>At the register</dt>
              <dd className={factValue}>Say you’re using a guest pass for {partner}.</dd>
            </div>
          )}
        </dl>

        <NoteField engagement={engagement} label={`How can ${partner} spot you?`} />

        <div className={ui.foot}>
          {action.error && (
            <p className={ui.error} role="alert">
              {action.error}
            </p>
          )}
          {engagement.done ? (
            <p className={ui.label} role="status">
              Waiting for {partner} to confirm.
            </p>
          ) : (
            <>
              {engagement.partnerDone && (
                <p className={ui.label} role="status">
                  {partner} marked it done. {asking ? 'Confirm you got in.' : 'Confirm on your end.'}
                </p>
              )}
              <button
                type="button"
                className={ui.button}
                disabled={action.pending}
                onClick={() => action.run(() => confirmDone(engagement.id))}
              >
                {asking ? 'I’m in' : 'Done, they’re in'}
              </button>
              {!engagement.partnerDone &&
                (asking ? (
                  <Confirm
                    label="Cancel request"
                    question={`Cancel and let ${partner} know?`}
                    yes="Cancel request"
                    no="Keep it"
                    pending={action.pending}
                    onConfirm={() => action.run(() => cancel(engagement.id))}
                  />
                ) : (
                  <Confirm
                    label="I can’t make it"
                    question={`Back out and let ${partner} know?`}
                    yes="Back out"
                    no="Never mind"
                    pending={action.pending}
                    onConfirm={() => action.run(() => release(engagement.id))}
                  />
                ))}
            </>
          )}
        </div>
      </main>
    </Screen>
  )
}
