import { Machine } from '@typeonce/effect-machine'
import { Effect, Match, Predicate, Schema } from 'effect'

import { PiExecutionFields, PiNodeEffects, piExecutionData, piNodeEvent } from '@/core/feature/pi/node'
import type { PiExecution, PiResult } from '@/core/feature/pi/node'
import { emptyEventPayload } from '@/core/feature/workflow/lifecycle'
import { ResumeEvent, WorkflowCheckpoint } from '@/core/feature/workflow/managed-runtime'
import type { EventDraft } from '@/core/feature/workflow/managed-runtime'

import { DevelopmentCreateRun, DevelopmentTask, DevelopmentWorkflowVersion, PublicRepository } from './input.ts'

const executionState = { fields: PiExecutionFields }
const resultState = { fields: { ...PiExecutionFields, result: Schema.String } }
const taskAnnotations = (title: string): Readonly<{ description: 'task'; title: string }> => ({
  description: 'task',
  title,
})

export const DevelopmentStates = Machine.state({
  // oxlint-disable-next-line eslint/sort-keys -- Keep the native root snapshot bytes inside D1 commit receipts.
  fields: {
    version: DevelopmentWorkflowVersion,
    runtime: Schema.Literal('pi-harness'),
    repository: PublicRepository,
    task: DevelopmentTask,
  },
  // oxlint-disable-next-line eslint/sort-keys -- The native Machine uses declaration order for projected graph nodes and active snapshot states.
  states: {
    implement: {
      annotations: taskAnnotations('Implement task'),
      // oxlint-disable-next-line eslint/sort-keys -- Native Machine orders implementation states and transitions by declaration.
      states: {
        allocate: { type: 'active' },
        intent: executionState,
        awaiting: executionState,
        polling: executionState,
        accepted: resultState,
      },
    },
    verify: {
      annotations: taskAnnotations('Verify and fix'),
      // oxlint-disable-next-line eslint/sort-keys -- Native Machine orders verification states and transitions by declaration.
      states: {
        allocate: { type: 'active' },
        intent: executionState,
        awaiting: executionState,
        polling: executionState,
        completing: resultState,
      },
    },
    completed: { ...resultState, type: 'final' },
    failed: {
      // oxlint-disable-next-line eslint/sort-keys -- Keep the native terminal snapshot bytes inside D1 commit receipts.
      fields: { ...PiExecutionFields, nodeId: Schema.Literals(['implement', 'verify']), message: Schema.String },
    },
  },
})
export const DevelopmentEvents = Machine.eventsFromSchemas(ResumeEvent)

const implementationPrompt = (state: Readonly<{ repository: URL; task: string }>): string =>
  `Use Pi to clone the public GitHub repository ${state.repository.href} into /workspace/project. Work only in this fixed project workspace. Follow the target repository instructions. Use the official Vite+ CLI for JavaScript runtimes, package managers, dependencies, and tasks. Install it with the official installer if it is missing. Let vp env resolve the target project versions. Use nix develop or a minimal temporary nix shell only for non-JavaScript tools. Implement the following task. Do not push or deploy.\n\n${state.task}`
const verificationPrompt =
  'Continue with Pi in the same /workspace/project repository and session. Follow the target repository instructions. Use the official Vite+ CLI for JavaScript runtimes, package managers, dependencies, and tasks. Install it with the official installer if it is missing. Let vp env resolve the target project versions. Use nix develop or a minimal temporary nix shell only for non-JavaScript tools. Run the project checks and tests, fix failures caused by the implementation, and report checks performed and remaining limitations. Do not push or deploy.'

type DevelopmentNode = 'implement' | 'verify'
type SubmitInput = Readonly<{ execution: PiExecution; nodeId: DevelopmentNode; prompt: string }>

const isFailed = Predicate.isTagged('Failed')

const failedState = (
  state: PiExecution,
  nodeId: DevelopmentNode,
  message: string,
): PiExecution & Readonly<{ message: string; nodeId: DevelopmentNode }> => ({
  ...piExecutionData(state),
  message,
  nodeId,
})

const pi = {
  accept: (result: PiResult) =>
    Effect.gen(function* () {
      const checkpoint = yield* WorkflowCheckpoint
      yield* checkpoint.checkpoint([
        piNodeEvent({
          execution: result,
          nodeId: 'implement',
          payload: { output: result.result },
          type: 'node.succeeded',
        }),
      ])
    }),
  allocate: Effect.flatMap(PiNodeEffects, (effects) => effects.allocate),
  complete: (result: PiResult) => Effect.flatMap(PiNodeEffects, (effects) => effects.complete(result)),
  poll: (execution: PiExecution) => Effect.flatMap(PiNodeEffects, (effects) => effects.poll(execution)),
  submit: (input: SubmitInput) =>
    Effect.gen(function* () {
      const checkpoint = yield* WorkflowCheckpoint
      const effects = yield* PiNodeEffects
      yield* checkpoint.checkpoint([
        ...(input.nodeId === 'implement'
          ? [{ payload: emptyEventPayload, type: 'run.started' } satisfies EventDraft]
          : []),
        piNodeEvent({
          execution: input.execution,
          nodeId: input.nodeId,
          payload: emptyEventPayload,
          type: 'node.started',
        }),
      ])
      return yield* effects.submit(input)
    }),
}

/** Concrete native topology owns every asynchronous operation and recovery edge.
 * The shared Pi effects contain no transition dispatcher or independent PiPhase. */
// oxlint-disable-next-line eslint/no-redeclare -- Keep the machine and its inferred type paired for callers.
export const DevelopmentMachine = Machine.make({
  effects: {
    accept: pi.accept,
    allocate: pi.allocate,
    complete: pi.complete,
    poll: pi.poll,
    submit: pi.submit,
  },
  events: DevelopmentEvents,
  id: 'jcode-development-1_0_0',
  input: DevelopmentCreateRun,
  root: DevelopmentStates,
}).handle({
  initial: { target: 'implement' },
  root: ({ input }) => ({
    repository: input.repository,
    runtime: 'pi-harness',
    task: input.task,
    version: input.version,
  }),
  states: {
    implement: {
      initial: { target: 'implement.allocate' },
      states: {
        accepted: {
          invoke: {
            input: ({ state }) => state,
            onDone: { target: 'verify' },
            src: 'accept',
          },
        },
        allocate: { invoke: { onDone: { data: ({ output }) => output, target: 'implement.intent' }, src: 'allocate' } },
        awaiting: { on: { Resume: { data: ({ state }) => piExecutionData(state), target: 'implement.polling' } } },
        intent: {
          invoke: {
            input: ({ state, root }) => ({ execution: state, nodeId: 'implement', prompt: implementationPrompt(root) }),
            onDone: {
              branches: [{ target: 'implement.awaiting' }, { target: 'failed' }],
              resolve: ({ state, output, select }) =>
                isFailed(output)
                  ? select.target('failed', { data: failedState(state, 'implement', output.message) })
                  : select.target('implement.awaiting', { data: piExecutionData(state) }),
            },
            src: 'submit',
          },
        },
        polling: {
          invoke: {
            input: ({ state }) => state,
            onDone: {
              branches: [{ target: 'implement.awaiting' }, { target: 'implement.accepted' }, { target: 'failed' }],
              resolve: ({ state, output, select }) => {
                const execution = piExecutionData(state)
                return Match.value(output).pipe(
                  Match.tagsExhaustive({
                    Completed: ({ result }) => select.target('implement.accepted', { data: { ...execution, result } }),
                    Failed: ({ message }) => {
                      const data = failedState(state, 'implement', message)
                      return select.target('failed', { data })
                    },
                    Waiting: () => select.target('implement.awaiting', { data: execution }),
                  }),
                )
              },
            },
            src: 'poll',
          },
        },
      },
    },
    verify: {
      initial: { target: 'verify.allocate' },
      states: {
        allocate: { invoke: { onDone: { data: ({ output }) => output, target: 'verify.intent' }, src: 'allocate' } },
        awaiting: { on: { Resume: { data: ({ state }) => piExecutionData(state), target: 'verify.polling' } } },
        completing: {
          invoke: {
            input: ({ state }) => state,
            onDone: {
              branches: [{ target: 'completed' }, { target: 'failed' }],
              resolve: ({ state, output, select }) =>
                isFailed(output)
                  ? select.target('failed', { data: failedState(state, 'verify', output.message) })
                  : select.target('completed', { data: { ...piExecutionData(state), result: state.result } }),
            },
            src: 'complete',
          },
        },
        intent: {
          invoke: {
            input: ({ state }) => ({ execution: state, nodeId: 'verify', prompt: verificationPrompt }),
            onDone: {
              branches: [{ target: 'verify.awaiting' }, { target: 'failed' }],
              resolve: ({ state, output, select }) =>
                isFailed(output)
                  ? select.target('failed', { data: failedState(state, 'verify', output.message) })
                  : select.target('verify.awaiting', { data: piExecutionData(state) }),
            },
            src: 'submit',
          },
        },
        polling: {
          invoke: {
            input: ({ state }) => state,
            onDone: {
              branches: [{ target: 'verify.awaiting' }, { target: 'verify.completing' }, { target: 'failed' }],
              resolve: ({ state, output, select }) => {
                const execution = piExecutionData(state)
                return Match.value(output).pipe(
                  Match.tagsExhaustive({
                    Completed: ({ result }) => select.target('verify.completing', { data: { ...execution, result } }),
                    Failed: ({ message }) => {
                      const data = failedState(state, 'verify', message)
                      return select.target('failed', { data })
                    },
                    Waiting: () => select.target('verify.awaiting', { data: execution }),
                  }),
                )
              },
            },
            src: 'poll',
          },
        },
      },
    },
  },
})

export type DevelopmentMachine = typeof DevelopmentMachine
export type DevelopmentNativeState = Machine.Machine.Snapshot<Machine.Machine.States<DevelopmentMachine>>
