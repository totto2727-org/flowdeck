# Workspace lease and container inactivity

This contract specifies the renewal callback for one workspace in the Cloudflare profile, a slice of [C13](system-coverage.md#cloudflare-application). It describes observed behavior, not a new spending or retention policy. The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`.

## Portable rules

The callback reads the durable `active-run-id`. A missing key ends renewal without reading the run. A malformed stored ID is a validation failure, not a missing key. With a valid ID, look up its committed run. If its status is `completed`, or the corresponding Container is not running, return no next delivery time. Do not start the Container, advance the workflow, or clear the stored ID as part of this check.

Otherwise, set the running Container's inactivity timeout to exactly **21,600,000 ms (6 hours)** and return a next-delivery timestamp **18,000,000 ms (5 hours)** after the clock read in this invocation. Use the invocation time, not an earlier due time. If the same conditions persist, another call can renew again, including for a `failed` or `waiting` run. This callback therefore does not enforce an absolute retention horizon or spending cap. Ending renewal does not itself delete files or terminate a Container.

## Verification and limits

The [FSL model](workspace-lease.fsl) closes over 84 states. Six named witnesses exercise absent and malformed storage, completion, a stopped Container, waiting, and repeated renewal for a failed run. The Workerd adapter calls the shipped lease function against actual SQLite-backed Durable Object storage. The Store supplies a controlled committed run and rejects unrelated operations; a synthetic Container records timeout calls and rejects starts. The driver checks the exact timeout, the returned timestamp against clock samples bracketing the invocation, and the absence of renewal and of storage changes where applicable. The second failed-run invocation repeats the same scenario. The `Delayed` label is a model category: the native test checks the timestamp relative to the callback's current clock, not the host's delivery latency.

This does not test real Cloudflare Container lifetime, billing, rate/cost ceilings, alarm registration or delivery, lease initialization, run-not-found storage faults, whole-workspace deletion, overlapping callbacks, or durable recovery after a restart. Neither a six-hour physical lifetime nor delivery within five hours follows from the local observations.

From the repository root with locked dependencies installed and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses) verified:

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/workspace-lease.fsl
  mkdir -p tmp/formal-lease
  output=$(mktemp -d tmp/formal-lease/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 7
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit > "$output/witnesses.json"
  replay=tests/workspace-lease.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/workspace-lease.conformance.ts "$replay"
  FLOWDECK_FSL_LEASE_WITNESSES="$output/witnesses.json" vp test run "$replay"
)
```
