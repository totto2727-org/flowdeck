# Local jcode SDK: process, session and turn boundaries

A failed node does not necessarily leave an empty process, session or chat history. In the `AfterThenRetry` witness, an `after_run` hook rejects a turn **after its user message was sent**. The next call uses the same process and named session. Its graph context contains the first user message, the retry's user message and the retry's assistant message. There is no assistant message or successful output projection for the rejected turn. Retrying is a new submission, not a rollback or an exactly-once operation.

This is bounded L09 evidence for the public local [`graph-flow-jcode` crate](../../crates/graph-flow-jcode/src/lib.rs), not the translation workflow, Cloudflare or a live coding agent. The [model](local-jcode-sdk.fsl) ranges over two sequential node calls in one store and graph context. The [native replay](../../tests/local_jcode_sdk_conformance.rs) runs the real `JcodeNode`, resource scope, hooks, session selection and SDK client against the [existing synthetic protocol peer](../../crates/graph-flow-jcode/tests/support/mod.rs). A [separate native probe](../../tests/local_jcode_sdk_launch.rs) exercises process launch hooks with an explicitly selected fake executable.

## Ownership and order

| Boundary          | Public observation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resource store    | Without `with_resources`, `Task::run` returns `TaskExecutionFailed` before invoking the scope factory. A scope factory error publishes nothing. With a deferred client, the store can already hold a `JcodeProcessScope` when its client factory fails. The next call retries the client factory, not the scope factory. After success, neither factory runs again for that key in the store.                                                                                                                                                |
| Session selection | `SessionMode::default()` is `New`: each call creates a distinct session. `Reuse(key)` caches a successfully created session **in that process scope**. Blank keys fail. Nonblank keys retain their original characters, so `"alpha"` and `" alpha "` are distinct. Replacing the published process resource in the native probe starts a fresh registry; the synthetic peer can reuse the same raw `session-1` string in that other process.                                                                                                 |
| Working directory | An explicit directory on reuse must match the existing session's reported directory. Omitting the requested directory does not require a match. Thus `Some(A)` followed by `None` reuses the session, but `None` followed by `Some(A)` fails with this peer, which echoes the create request's directory. A mismatch does not create another session or send a message.                                                                                                                                                                      |
| Configuration     | Session options precede access to the deferred client. The fixture sends its synthetic provider credential before evaluating the named-session selector, even for a subsequently rejected key or directory mismatch. Model and reasoning effort are applied to each selected session on every eligible turn, not just on creation.                                                                                                                                                                                                           |
| Turn hooks        | The prompt factory runs before the run-options factory. `before_run` sees the selected session and can edit the prompt and SDK options. On success its edited prompt is appended as a user message and sent; the fixture's added image tuple also reaches the peer. `after_run` receives the SDK result while only the user message from this turn is present. Its edited text is used for the assistant message, `JCODE_OUTPUT_KEY` and task response. The fixture selects `End` for named runs and exercises default `Continue` for `New`. |

`before_run` rejection leaves a newly created named session reusable, but adds **no** chat message. `after_run` rejection leaves one new user message and no new assistant message. Neither replaces the prior successful `JCODE_OUTPUT_KEY`. The observation refers to the node's own writes in these fixtures. Hooks receive the graph context or client and can themselves have side effects.

### Process launch hooks, separately observed

`JcodeProcessScope::deferred_launch_with_hooks` does not evaluate its options factory on construction. In the native probe, four accesses to `client()` produce the following sequence:

1. The first `before_launch` rejects. No bridge starts and `after_launch` does not run.
2. The next `before_launch` changes the handshake client name. The fake bridge accepts it and `after_launch` makes an SDK session request, then rejects. This client is not published.
3. A fresh options/launch attempt succeeds. Its fake peer starts its own session numbering at one.
4. The same published client is returned without more hooks or protocol requests.

An eager `launch_with_hooks` separately completes the before/handshake/after sequence during construction, before any `client()` call. Together the launch probe observes **three synthetic bridge starts**, three handshakes with hook-selected client names, and three session requests made from `after_launch`. It runs in a child test process with an environment allowlist, a short private Unix socket directory, disposable `HOME` and `inherit_logins: false`. Only the checked-in [fixture program](../../tests/fixtures/local_translation_cli.py) is executable as the bridge. No real jcode CLI, provider endpoint, or user credential is used.

## Portable replay

Each FSL `invoke(r)` acts on the **same** resource store and graph context as the preceding invocation within its witness. A fresh witness starts with neither a published process nor messages. The request names encode fixed inputs, not expected outcomes:

- `Named`, `Padded`, `NewSession`: `Reuse("alpha")`, `Reuse(" alpha ")`, and default `New`, respectively. The default fixture directory is `/fixture/a`.
- `NoDirectory`, `OtherDirectory`: use `alpha` and request no directory or `/fixture/b`. `BlankKey` supplies a whitespace-only key.
- `BeforeReject`, `AfterReject`: use `alpha` and fail that turn hook. `FactoryRefuses`, `ClientRefuses` inject a failure only **if** the respective factory is called. `Unscoped` runs the node without attaching the store.

The portable JSON is a map from witness names to two ordered call observations. Each contains the result class, response and next action (`reply`), whether the scope is visible (`storedScope`), ordered hook/protocol `events`, cumulative role/text `history`, and last successful `[session, text]` `output` or `null`. Session labels are first-created handles **within one peer**; a port can map its own handles. The credential event contains a synthetic value-match flag, never a key. The fake transport does not record its handshake in the per-turn event stream. Hook records carry the number of SDK requests already observed, so an exchange that moves `after_run` before `send` fails comparison even if the final output matches.

The explicit model closed at depth 2 with **133 states**. It checks two named state invariants and two transition properties; BMC passed at depth 4. Of the 121 possible ordered request pairs, the native replay checks **18 named pairs, 36 calls, 362 hook/protocol events**: 26 successful calls and 10 rejected calls. It is not a claim that all 121 pairs ran in Rust. The process replacement, session-key constructor and launch-hook probes are separate from those counts. Publishing output before a rejecting `after_run` violated `FailureProjection` in the model. Clearing the prior output or swapping `send` and `after` in real transcripts failed the portable comparison.

**Not established:** arbitrary simultaneous turns, fairness, cancellation, OS crashes, shutdown or orphan recovery, transport disconnects, automatic restart, provider behavior, retry safety for external effects, arbitrary hook side effects, or every SDK credential/model failure. The tests do not inspect private session maps or infer global identity from provider handles. For typed store ownership, see [local live resources](local-resources.md); for file validation, see [local translation](local-translation.md).

### Commands

Use the cached pinned compiler, the locked Rust dependencies, and Unix with `python3` on `/usr/bin:/bin` for the synthetic launch probe.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-jcode-sdk.fsl
d=tmp/local-jcode-sdk
mkdir -p "$d"
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 4 --deadlock error
"$F" verify "$p" --engine explicit --depth 6 --deadlock error > "$d/proof.json"
export FLOWDECK_JCODE_SDK_PROOF="$PWD/$d/proof.json"
FLOWDECK_JCODE_SDK_WRITE="$PWD/$d/observations.json" cargo test --offline --locked --test local_jcode_sdk_conformance --test local_jcode_sdk_launch -- --include-ignored
FLOWDECK_JCODE_SDK_READ="$PWD/$d/observations.json" cargo test --offline --locked --test local_jcode_sdk_conformance replay_jcode_node_boundary -- --ignored --exact
cargo test --offline --locked -p graph-flow-jcode
cargo clippy --offline --locked --test local_jcode_sdk_conformance --test local_jcode_sdk_launch -- -D warnings
```
