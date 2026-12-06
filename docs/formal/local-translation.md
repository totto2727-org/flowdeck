# Local translation: the file gate and the agent turn

A successful local `jcode-translation` run means that the node **observed a nonblank, nontruncated regular target file** after its agent turn. It does not mean that the turn wrote that file or that its contents are a correct translation. The `Existing` witness completes with the original target bytes unchanged and no write by the fake agent.

This is bounded L08 evidence for the local Rust workflow, not the Cloudflare/Pi workflow. The [model](local-translation.fsl) covers one manual submission at a time. The [native observer](../../examples/local_translation_observer.rs) drives the installed `WorkflowService`. It uses the real graph, resource store, hooks, jcode SDK process launch, session and Unix-socket client. The [CLI peer](../../tests/fixtures/local_translation_cli.py) is synthetic. It never contacts a provider or runs a coding agent.

## What a port must preserve

| Boundary            | Contract and representative evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admission           | Accept `source_path`, `target_path` and `target_language`, trim their surrounding whitespace, retain that input and summarize it as `source -> target · language`. Reject unknown fields, blank language, language over 40 Unicode scalars and invalid paths before creating a row or publishing an event. The path check is lexical: nonblank, nonabsolute, no parent, root or platform-prefix components, at most 160 scalars. The replays cover parent components in both positions and a 161-scalar target, not every path category.  |
| Configuration       | An admitted run with a missing `config.toml` or the selected template key fails its single node before any bridge starts or parent directory is created. The success fixture selects the named provider and credential instead of a decoy. Its observer runs outside the manifest directory. Both the CLI process cwd and the `create_session.working_dir` must equal the **compiled Cargo manifest directory**, not the observer cwd.                                                                                                    |
| Process and session | One successful request makes a hello, creates a session, sets its model, reads the source, sends one prompt, checks target status, then reads the target. Two sequential `Written` runs through one service launch one bridge and create two distinct sessions. The second run does not reuse the first session ID or its output projection. This is a native observation, not a concurrency or restart proof.                                                                                                                            |
| Before the turn     | Create the target parent first. Request `read_file` on the normalized source with `max_bytes = 1048576`. A missing source's SDK error, whitespace-only contents or a truncated read fail the step before sending a message. The created parent remains.                                                                                                                                                                                                                                                                                   |
| After the turn      | Require `file_status` to report an existing regular file, then `read_file` with the same byte limit. A missing target or a directory fails without reading it. A blank or truncated target fails after reading it. Exactly 1048576 nonblank ASCII bytes succeed on both sides; 1048577 fail on either side. Failed output validation does not remove the fake's output.                                                                                                                                                                   |
| Result              | On success the step projects the normalized input, target path, session ID, assistant text, reasoning, tool results and usage. A blank assistant message becomes `Translation written to <target>`; other assistant text is retained. The event order is start, enter `translate_files`, leave without an edge, complete. On execution failure the retained step contains only its original input payload, with the diagnostic in its output, failed status and run failure event. No node-completed event or traversed edge is reported. |

The bridge receives the selected synthetic key (trimmed) in `OPENCODE_GO_API_KEY`. Its eight `JCODE_OPENROUTER_` settings reference that key name, the selected base URL and model, `opencode-go.env`, the `opencode-go` namespace, feature flag `0`, and transport state `direct-api-key`. The test compares all eight values, checks the session's `set_model` request separately, and finds neither custom-profile selector. A synthetic login marker in the test user's `.jcode/auth.json` is absent from the SDK instance home. This does not prove that the application scrubs arbitrary inherited process variables.

The prompt asks the agent to preserve Markdown, modify no other file and check its output. The hook checks files and publishes a projection; it does **not** inspect the translation's meaning or prove write provenance. The fake's allowlist of two exact file paths is a **fixture safeguard**, not a production sandbox guarantee.

## Replay

Run from the repository root on Unix with the pinned FSL release, the locked Rust toolchain, already cached Cargo dependencies and Python 3. The [replay](../../tests/local_translation_replay.py) copies manifests, sources and the observer into a new temporary workspace. It builds with `--offline --locked`. Runtime `HOME`, XDG config, SDK instance home and all file data are disposable. Runtime launches use an explicit fake binary, a small environment allowlist and a private Unix socket. No real GlossShift configuration, login files, translation provider, repository target file or installed jcode binary are needed.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-translation.fsl
d=tmp/local-translation
mkdir -p "$d"
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 8 --deadlock error
"$F" verify "$p" --engine explicit --depth 12 --deadlock error > "$d/proof.json"
python3 tests/local_translation_replay.py "$d/proof.json" --write "$d/observations.json"
python3 tests/local_translation_replay.py "$d/proof.json" --read "$d/observations.json"
cargo clippy --offline --locked --example local_translation_observer -- -D warnings
cargo test --offline --locked --lib jcode_translation
cargo test --offline --locked -p graph-flow-jcode --test jcode_node
```

The explicit model closed at depth 6 with **66 states, four named invariants and 19 reachable witnesses**. BMC verified depth 8. The 19 witnesses matched **20 native service outcomes**: six pre-admission rejections, nine admitted failures and five successful runs. `Written` supplies two of the successes. Model actions determine the expected wire prefix and terminal outcome; fixed independent fixtures supply prompt, settings, selected paths, contents and projected values. `--read` verifies the same transcript without building or invoking the observer. IDs are compared within each run, and only the actual workspace path is normalized to `$WORKSPACE`.

As negative controls, removing the model's regular-file status gate violated `OutputGate`. Reusing the first projected session ID in the second run, substituting the wrong path in a target status request, and changing the observed key mapping each failed transcript comparison.

**Outside the proof:** real provider behavior or translation quality, path resolution and links, arbitrary file permissions or invalid UTF-8, races between status and read, concurrent runs, a changing GlossShift profile, CLI crashes, cancellation, timeouts, process cleanup under failure and recovery after restart. See the [workflow definition](../../src/workflows/jcode_translation/definition.rs), [file hooks](../../src/workflows/jcode_translation/hooks.rs), and [GlossShift adapter](../../src/workflows/jcode_translation/glossshift.rs) for the implementation boundaries.
