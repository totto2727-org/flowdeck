# Flowdeck contributor instructions

## Repository structure

- `src/core/worker/{frontend,control,pi}/`, `src/core/worker/database.ts`: core Workers, Effront frontend, Control HTTP API, Pi runtime adapters, and shared D1 resource
- `src/core/feature/{d1,cluster,workflow,pi}/`: reusable D1/Reylo execution, ClusterMachine storage, Effect Machine workflow host, RPC wire protocol, and `PiSandbox`
- `src/bridge/workflow/{core,bridge,user-land}/`: neutral workflow bridge contract, integration Worker, and fixed per-workflow registration
- `src/user-land/`: `composition.ts`, `application.ts`, `resources.ts`, and independent workflow modules (`workflow/demo/`, `workflow/development/`)
- `src/share/feature/`: cross-layer identity (`UserDefinedId`, `makePrefixedUUIDv4`) and operation logging
- `schema/`, `migrations/`, `sandbox/`, `tests/integration/`: Atlas Pro HCL schema, D1 migrations, `computerd` workspace image, and cross-layer tests

## Development commands

Run from the repository root with the official Vite+ CLI (`vp`). Let Vite+ resolve Node.js and pnpm from `package.json`; do not manage JS toolchains with Nix.

- Setup: `vp env install` and `vp install --frozen-lockfile`
- Local app (loopback only): `vp run dev` (uses Alchemy `localState()`; never deploy, change DNS, or modify Access policies without authorization)
- Format and fix: `vp run fix`
- Static check (format, type-aware lint, tsrs-lint + Reylo SQL Content Mapper, Atlas validation): `vp run check`
- Tests & full gate: `vp run test`, `vp run ci`
- Sandbox images (Docker, `DOCKER_DEFAULT_PLATFORM=linux/amd64` on Apple Silicon): `vp run build:nix`, `vp run build:sandbox`

## Architecture

- Layer boundaries (enforced by `tests/feature-boundaries.test.ts`): `core` must not import `user-land`; `share` must not import `core`, `user-land`, or `bridge`; adding a workflow must not edit `core`.
- Effect-first TypeScript: use `@/` for parent imports inside `src/`, Effect collection/Schema/Match/HttpClient/HTTP APIs, tagged unions for state, and module-scope fixed codecs (`Schema.isUUID(4)`, `Schema.URLFromString`, `Schema.SemVerFromString`, `Schema.DateTimeUtc`, shared `JsonObject`). Compose Layers once at Worker/DO entry points (`DevelopmentLayer` / `ProductionLayer`); keep `raw` adapters minimal and documented.
- Workflows & RPC: one Worker per workflow, one logical Durable Object ID per run, static service bindings only, `@typeonce/effect-machine` for execution and graph projection, canonical state in D1 with atomic revision-checked commits before ACK, and sanitized RFC 9457 JSON-only RPC boundaries via `Schema.Result`.
- Data & UI: Atlas Pro HCL (`schema/schema.hcl`) for SQLite migrations (`--dev-url "sqlite://dev?mode=memory"`), published `@totto2727/reylo` + `@totto2727/reylo-sqlite` for typed SQL queries and prepared D1 batches, Effront + shadcn Base UI + Tailwind utilities (no app-specific raw CSS in `app.css`), and fail-closed Cloudflare Access (`FLOWDECK_ACCESS_POLICY_ID`).
- Pi development (`jcode-development` / `JcodeSandbox`): `PiHarness` + `@earendil-works/pi-durable` in the run DO with `ROOT_SESSION = '1'`, official `computerd` in the Container (`sandbox/Dockerfile`), and `CLOUDFLARE_AI_GATEWAY_API_KEY` scoped strictly to the DO (never passed to Container or prompts).
- Keep code, docs, and commit messages in English, keep one-off artifacts under ignored `tmp/`, and preserve `CLAUDE.md -> AGENTS.md`.

## Task-specific documentation

- Ownership boundaries & workflow additions: [docs/architecture.md](docs/architecture.md), [docs/add-workflow.md](docs/add-workflow.md)
- Workflow graphs, RPC, and storage: [docs/workflow-graphs.md](docs/workflow-graphs.md), [docs/rpc-boundaries.md](docs/rpc-boundaries.md), [docs/database.md](docs/database.md), [docs/cluster-machine-storage.md](docs/cluster-machine-storage.md)
- Pi development, retention, and sandbox image: [docs/common-nodes.md](docs/common-nodes.md), [docs/development-sandbox.md](docs/development-sandbox.md), [docs/development-workflow-retention.md](docs/development-workflow-retention.md), [sandbox/README.md](sandbox/README.md)
- Frontend components: [SHADCN.md](SHADCN.md)
