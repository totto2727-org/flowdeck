import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

const implementation = Machine.state({
  states: {
    completed: { type: 'final' },
    implement: {
      annotations: { description: 'task', title: 'Implement task' },
      states: {
        accepted: { type: 'final' },
        // oxlint-disable-next-line rules/no-empty-object -- This nested invoke leaf has no state data; the graph derives its label from the native path.
        submit: {},
      },
    },
    verify: { annotations: { description: 'task', title: 'Verify task' } },
  },
})

type Execute = (phase: string) => void

export const executableGraph = Effect.fn('flowdeck.test.prepareExecutableGraph')((execute: Execute) =>
  Effect.sync(() =>
    Machine.make({
      effects: {
        implement: Effect.sync(() => {
          execute('implement')
        }),
        verify: Effect.sync(() => {
          execute('verify')
        }),
      },
      events: Machine.eventsFromSchemas(),
      id: 'executable-graph',
      root: implementation,
    }).handle({
      initial: { target: 'implement' },
      states: {
        implement: {
          initial: { target: 'implement.submit' },
          onDone: { target: 'verify' },
          states: {
            submit: { invoke: { onDone: { target: 'implement.accepted' }, src: 'implement' } },
          },
        },
        verify: { invoke: { onDone: { target: 'completed' }, src: 'verify' } },
      },
    }),
  ),
)

const allocation = Machine.state({
  states: {
    // oxlint-disable-next-line rules/no-empty-object -- The allocation invoke has no state-local data or graph annotations.
    allocate: {},
    approval: { annotations: { description: 'checkpoint', title: 'Approval' } },
    completed: { type: 'final' },
    publish: { annotations: { description: 'task', title: 'Publish' } },
  },
})

// oxlint-disable-next-line rules/no-empty-object -- This graph fixture models a public Resume event with no payload schema.
const Resume = Schema.TaggedStruct('Resume', {})
// oxlint-disable-next-line rules/no-empty-object -- The tag-only Resume event has no input fields but its Schema constructor requires an argument.
export const resume = Resume.make({})
// oxlint-disable-next-line rules/no-empty-object -- This second graph edge is triggered by a tag-only approval event.
const Approve = Schema.TaggedStruct('Approve', {})

export const allocationGraph = Effect.fn('flowdeck.test.prepareAllocationGraph')((allocate: () => void) =>
  Effect.sync(() =>
    Machine.make({
      effects: { allocate: Effect.sync(allocate), publish: Effect.void },
      events: Machine.eventsFromSchemas(Resume),
      root: allocation,
    }).handle({
      initial: { target: 'approval' },
      states: {
        allocate: { invoke: { onDone: { target: 'publish' }, src: 'allocate' } },
        approval: { on: { Resume: { target: 'allocate' } } },
        publish: { invoke: { onDone: { target: 'completed' }, src: 'publish' } },
      },
    }),
  ),
)

const alternatives = Machine.state({
  states: {
    approval: { annotations: { description: 'checkpoint', title: 'Approval' } },
    completed: { type: 'final' },
    publish: { annotations: { description: 'task', title: 'Publish' } },
  },
})

export const alternativeGraph = Machine.make({
  events: Machine.eventsFromSchemas(Approve, Resume),
  root: alternatives,
}).handle({
  initial: { target: 'approval' },
  states: {
    approval: {
      // oxlint-disable-next-line eslint/sort-keys -- The native on map orders the combined edge label and needs literal event keys for type checking.
      on: { Resume: { target: 'publish' }, Approve: { target: 'publish' } },
    },
  },
})
