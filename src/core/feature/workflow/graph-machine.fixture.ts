import { Machine } from '@typeonce/effect-machine'
import { Effect, Schema } from 'effect'

const implementation = Machine.state({
  states: {
    completed: { type: 'final' },
    implement: {
      annotations: { description: 'task', title: 'Implement task' },
      // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
      states: { accepted: { type: 'final' }, submit: {} },
    },
    verify: { annotations: { description: 'task', title: 'Verify task' } },
  },
})

type Execute = (phase: string) => void

export const executableGraph = Effect.fn('flowdeck.test.prepareExecutableGraph')((execute: Execute) =>
  Effect.sync(() =>
    Machine.make({
      branches: { handoff: { verify: { target: 'verify', title: 'implementation complete' } } },
      effects: {
        implement: Effect.sync(() => {
          execute('implement')
        }),
        verify: Effect.sync(() => {
          execute('verify')
        }),
      },
      // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
      events: Machine.events({}),
      id: 'executable-graph',
      root: implementation,
    }).handle({
      initial: { target: 'implement' },
      states: {
        // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
        completed: {},
        implement: {
          initial: { target: 'implement.submit' },
          onDone: { branches: 'handoff', resolve: ({ select }) => select.verify() },
          states: {
            // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
            accepted: {},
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
    // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
    allocate: {},
    approval: { annotations: { description: 'checkpoint', title: 'Approval' } },
    completed: { type: 'final' },
    publish: { annotations: { description: 'task', title: 'Publish' } },
  },
})

export const allocationGraph = Effect.fn('flowdeck.test.prepareAllocationGraph')((allocate: () => void) =>
  Effect.sync(() =>
    Machine.make({
      effects: { allocate: Effect.sync(allocate), publish: Effect.void },
      // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
      events: Machine.events({ Resume: {} }),
      root: allocation,
    }).handle({
      initial: { target: 'approval' },
      states: {
        allocate: { invoke: { onDone: { target: 'publish' }, src: 'allocate' } },
        approval: { on: { Resume: { target: 'allocate' } } },
        // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
        completed: {},
        publish: { invoke: { onDone: { target: 'completed' }, src: 'publish' } },
      },
    }),
  ),
)

// oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
export const resume = Schema.TaggedStruct('Resume', {}).make({})

const alternatives = Machine.state({
  states: {
    approval: { annotations: { description: 'checkpoint', title: 'Approval' } },
    completed: { type: 'final' },
    publish: { annotations: { description: 'task', title: 'Publish' } },
  },
})

export const alternativeGraph = Machine.make({
  // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
  events: Machine.events({ Approve: {}, Resume: {} }),
  root: alternatives,
}).handle({
  initial: { target: 'approval' },
  states: {
    approval: {
      // Native transition order determines the projected combined edge label.
      on: { Resume: { target: 'publish' }, Approve: { target: 'publish' } },
    },
    // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
    completed: {},
    // oxlint-disable-next-line rules/no-empty-object -- The test fixture or API requires an empty object literal.
    publish: {},
  },
})
