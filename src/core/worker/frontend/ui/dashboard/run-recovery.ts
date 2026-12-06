import type { View } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Kit widgets are exported only from effect/ui/kit.
import { Button } from 'effect/ui/kit'

import { runRecoveryAction } from '@/core/worker/frontend/feature/presentation'
import type { Run } from '@/core/worker/frontend/feature/view-model'

import { resumeRunPath } from './paths.ts'
import type { HtmlView } from './view.ts'

const recoveryHeading = 'run-recovery-heading'
const recoveryDescription = 'run-recovery-description'

export const RunRecovery = <Message>(html: HtmlView<Message>, run: Run): View.Content<Message> | undefined => {
  const action = runRecoveryAction(run.status)
  if (!action) {
    return undefined
  }

  const isResume = action === 'resume'
  const heading = html.h2
    .id(recoveryHeading)
    .class('text-sm font-semibold')
    .children(isResume ? 'Waiting for an explicit resume' : 'Recover from committed state')
  const version = run.workflowVersion
  const description = html.p
    .id(recoveryDescription)
    .class('mt-1 text-xs text-muted-foreground')
    .children(
      isResume
        ? `The committed state is retained. Resume continues this run with ${version}.`
        : `If execution was interrupted, recover this run with ${version}. Review its committed state and events first.`,
    )
  const submit = Button(html, { props: { type: 'submit' } })
    .attr('aria-describedby', recoveryDescription)
    .class(
      'min-h-9 shrink-0 rounded-md bg-primary px-3.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90',
    )
    .children(isResume ? 'Resume run' : 'Recover run')

  return html.form
    .attrs({ action: resumeRunPath(run.runId), 'aria-labelledby': recoveryHeading, method: 'post' })
    .class('mb-5 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-4')
    .children(html.div(heading, description), submit)
}
