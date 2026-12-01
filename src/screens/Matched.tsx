import type { Engagement } from '../../shared/api.ts'
import { hallById } from '../../shared/halls.ts'
import { Confirm } from '../components/Confirm.tsx'
import { NoteField } from '../components/NoteField.tsx'
import { Headline, Screen } from '../components/Screen.tsx'
import { useAction } from '../hooks.ts'
import { cancel, confirmDone, release } from '../store.ts'

/** Both people see this once a donor accepts. Red means "go". */
export function Matched({ engagement }: { engagement: Engagement }) {
  const action = useAction()
  const hall = hallById(engagement.hallId)
  const asking = engagement.role === 'requester'
  const partner = engagement.partner?.name || 'Someone'
  const theirNote = engagement.partner?.note

  return (
    <Screen tone="red" title={`Meet ${partner}`}>
      <main className="main">
        <Headline>
          {asking ? `${partner} is swiping you in` : `You’re swiping ${partner} in`}
        </Headline>

        <dl className="facts">
          <div className="fact">
            <dt>Meet at</dt>
            <dd>
              <strong>{hall.name}</strong>
              <br />
              {hall.meet}
            </dd>
          </div>
          {theirNote && (
            <div className="fact">
              <dt>How to spot {partner}</dt>
              <dd>{theirNote}</dd>
            </div>
          )}
          {!asking && (
            <div className="fact">
              <dt>At the register</dt>
              <dd>Say you’re using a guest pass for {partner}.</dd>
            </div>
          )}
        </dl>

        <NoteField engagement={engagement} label={`How can ${partner} spot you?`} />

        <div className="foot">
          {action.error && (
            <p className="error" role="alert">
              {action.error}
            </p>
          )}
          {engagement.done ? (
            <p className="label" role="status">
              Waiting for {partner} to confirm.
            </p>
          ) : (
            <>
              {engagement.partnerDone && (
                <p className="label" role="status">
                  {partner} marked it done. {asking ? 'Confirm you got in.' : 'Confirm on your end.'}
                </p>
              )}
              <button
                type="button"
                className="button"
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
