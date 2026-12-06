# Workers AI text port

This contract covers the optional Workers AI text adapter in [C15](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`. It specifies the typed prompt-to-text port boundary, not live Cloudflare Workers AI model quality, latency, or billing.

## Portable rules

| Concern                | Rule                                                                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model selection        | Accept only `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (default and explicit large) and `@cf/meta/llama-3.1-8b-instruct-fp8` (explicit small). Omitting the model parameter selects `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.        |
| Captured runtime       | Capture the Alchemy `AI` client and `RuntimeContext` when constructing the service. A caller providing a different `WorkerEnvironment` or `RuntimeContext` at invocation time cannot redirect inference to an ambient binding.         |
| Nonstreaming dispatch  | Always pass `stream: false` in the provider input alongside caller prompt parameters.                                                                                                                                                  |
| Output decoding        | Decode either a plain string or `{ response: string }`, including empty text `""`. Reject async receipts (`{ request_id }`), tool-only objects (`{ tool_calls }`), and non-string `response` values with a schema error; never coerce. |
| Provider rejection     | Propagate a rejected provider call as `WorkersAIError` with the originating cause intact.                                                                                                                                              |
| Interruption semantics | Interrupting a held provider call yields an interrupted terminal outcome, neither text nor a synthetic provider error. A late provider settlement after caller interruption does not change the caller result.                         |

## Evidence and limits

The [FSL model](workers-ai-text.fsl) closes at depth 3 over 103 finite states (`result: proved`, `closure: true`), checks three domain invariants (`BindingAndMode`, `InterruptNotText`, `ResultSoundness`) and one transition property (`StableFinishedResult`), and proves unbounded safety with `induction --k 4`. Eight named witnesses (17 transitions in total) cover default plain text, explicit small model under a foreign caller runtime, explicit large model with empty text, async receipt rejection, tool-only rejection, numeric response rejection, provider rejection with preserved cause, and late provider settlement after caller interruption.

The [conformance driver](../../tests/workers-ai-text.conformance.ts) replays all eight witnesses step by step against the shipped [`makeWorkersAiText`](../../src/core/feature/llm/workers-ai-text.ts) wired through official Alchemy `AIBinding`, `WorkerEnvironment`, and `RuntimeContext` with a deterministic synthetic provider. Four negative FSL mutations (routing foreign callers to `Ambient`, dispatching `stream = true`, coercing `Receipt` to `Text`, and overwriting `Interrupted` on late completion) all return `violated` under `fslc verify`. A negative replay mutation expecting `Text` for `RejectReceipt` is rejected by the conformance driver.

This contract models one typed prompt-to-text invocation over a synthetic provider. Existing unit tests in [`workers-ai-text.test.ts`](../../src/core/feature/llm/workers-ai-text.test.ts) separately check `LocalMachine.start` and `LocalMachine.resume` integration. This does not verify live Cloudflare Workers AI availability, rate limits, quotas, prompt/token truncation, streaming responses, or the separate Worker-shell backend (`worker-shell-runtime.ts`) in C15.

## Reproduce

Use a locked dependency install and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/workers-ai-text.fsl
  mkdir -p tmp/formal-workers-ai-text
  output=$(mktemp -d tmp/formal-workers-ai-text/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 8 --deadlock error
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 8 --deadlock error > "$output/witnesses.json"
  replay=tests/workers-ai-text.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/workers-ai-text.conformance.ts "$replay"
  FLOWDECK_FSL_AITEXT_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    src/core/feature/llm/workers-ai-text.test.ts
)
```
