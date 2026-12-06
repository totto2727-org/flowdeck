# Static topology and deployment policy

This contract covers the offline-verifiable Worker topology and CI deployment gate in [C16](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`. It verifies static resource registration and workflow policy expressions, not live Cloudflare account state or operator deployment authorization.

## Portable rules

| Concern                | Rule                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production exposure    | Only `Frontend` (`flowdeck.totto2727.dev`) is public and bound behind `FrontendAccess`. `Control` and `Workflow` disable `workersDev` and `previewsEnabled`.                                                                 |
| Binding isolation      | `Frontend` binds `CONTROL` only and `Control` binds `WORKFLOW` only; neither binds D1 (`Database`). `Workflow`, `DemoWorkflow`, and `DevelopmentWorkflow` hold D1.                                                           |
| Offline registration   | Constructing `WorkerResources` with a failing `CloudflareEnvironment` succeeds without contacting Cloudflare APIs.                                                                                                           |
| Development security   | `ALCHEMY_DEV=true` selects `development` mode with loopback `127.0.0.1:4380` and still enforces `authorizeAccess` (absent token yields `AccessDenied`).                                                                      |
| Production deploy gate | `.github/workflows/deploy.yml` runs only on `conclusion == 'success'`, `event == 'push'`, `head_branch == 'main'`, `head_repository.full_name == github.repository`, pins `head_sha`, and sets `persist-credentials: false`. |

## Evidence and limits

The [FSL model](deployment-topology.fsl) closes at depth 2 over 51 finite states (`result: proved`, `closure: true`), checks two domain invariants (`TopologyIsolation`, `StrictDeployGate`), proves unbounded safety with `induction --k 4`, and verifies five named witnesses.

The [conformance driver](../../tests/deployment-topology.conformance.ts) replays all five witnesses offline against [`WorkerResources`](../../src/user-land/resources.ts), [`applicationMode`](../../src/user-land/composition.ts), [`LocalSecurity`](../../src/core/worker/frontend/access.ts), and [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml). Three negative FSL mutations (`control_gets_d1`, `control_public`, `deploy_allows_fork`) return `violated`, and a mutated replay witness expecting `GateAllow` on `DeployGateDeniesFork` is rejected.

Live Cloudflare Access policy existence, secret values, remote Alchemy state, Docker sandbox image runtime, and actual production deploy execution remain external operator obligations.

## Reproduce

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/deployment-topology.fsl
  mkdir -p tmp/formal-deploy-topology
  output=$(mktemp -d tmp/formal-deploy-topology/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 4 --deadlock error
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 4 --deadlock error > "$output/witnesses.json"
  replay=tests/deployment-topology.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/deployment-topology.conformance.ts "$replay"
  FLOWDECK_FSL_DEPLOY_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    tests/integration/worker-registration.test.ts src/user-land/composition.test.ts
)
```
