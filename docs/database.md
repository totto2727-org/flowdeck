# Database workflow

## Ownership

Flowdeck targets SQLite and Cloudflare D1.
The timestamped SQL files in [`migrations/`](../migrations/) are the only schema source, including tables, constraints, indexes, and triggers.
Upstream Reylo Migrate replays them for analysis. Alchemy applies the same files to D1 and owns its migration history.
The `@totto2727/reylo` fork infers query input and result types for `.sql` imports and supplies the Effect query runtime.
D1 integration tests apply the migrations to native local bindings.

## Local analysis and checks

After `vp install --frozen-lockfile`, run `vp run db:prepare` to enable editor support or to run the SQL-aware tools directly.
The task uses the pinned upstream CLI to replay SQL into a new SQLite file and replaces `.reylo/analysis.sqlite` only after success.
Run it again after changing a migration. Do not commit the derived database or the query cache.
No Atlas installation, D1 credentials, network database, or application database is needed for analysis.

`vp run check`, `vp run test`, `vp run fix`, and `vp run dev` prepare the analysis database before invoking tools that read SQL imports.
On a fresh checkout, the production workflow also prepares it before invoking Alchemy.
The separate `check:tsc` task runs TypeScript 7.1 with `--runExternalCode` because Vite+ 1.4.0 does not yet load this project's Content Mapper during its full type check.
Do not substitute ambient `any` declarations for SQL inference.

The fork uses [`.reylo.yaml`](../.reylo.yaml). The upstream CLI uses [`reylo-migrate.yaml`](../reylo-migrate.yaml), selected only for that CLI with `REYLO_CONFIG`.
The two releases have different configuration keys and share the `reylo` executable name. Use the Vite+ task or invoke the upstream package's entry point explicitly:

```sh
REYLO_CONFIG=./reylo-migrate.yaml vp exec node node_modules/reylo/src/cli.js migrate deploy --dry-run
```

The fork's Vite plugin handles Vite, Vitest, and Alchemy's Rolldown Worker bundles.
`vp run dev` preloads `@totto2727/reylo/register` before Alchemy evaluates resource modules. Playwright starts the same task.
SQL analysis remains a build-time operation. Deployed Workers run compiled queries against their native D1 bindings.

## Schema changes

The initial migration comes from `reylo migrate init` on a local copy of the previous schema.
Its timestamped name makes it sort before future files in both Alchemy and Reylo. A bare `init.sql` would sort last for Alchemy.
Keep SQL as the only source of truth: there is no separate `schema.sql` or `reylo.lock`.
Both tools apply SQL in filename order.

Before the first deployment, edit the single baseline directly and run `vp run ci`.
After deployment, keep applied files immutable and append a new `YYYYMMDDHHMMSS_description.sql` file.
Review the SQL and run `vp run ci` before deployment.
Never run Reylo Migrate against D1 or record a Reylo baseline in the D1 ledger. Alchemy applies the files to D1.

## Atomic writes and the public query contract

`src/core/feature/d1/reylo.ts` adapts the selected `D1Client` Alchemy service to the client-independent `QueryExecutor` contract from `@totto2727/reylo/effect`.
Its `AlchemyQueryExecutorLive` and `makeD1Queries` capture the Alchemy client and published `makeQueryRunner` once during service construction.
The workflow-owned `DatabaseQueriesLive` applies storage failure translation to prepared statements and batches without changing the generic D1 executor.
`D1StoreLive` requires `DatabaseQueries`; Worker, run Durable Object, and test composition roots supply both Layers with their selected database Layer.
`D1StoreLive` constructs the `Store` service from separate operation factories that capture those query capabilities once.
Service methods do not provide or rebuild their dependencies when called.
`d1-store.ts` defines each run, graph, event, creation, and commit operation separately; `d1-store-codecs.ts` owns persisted value conversion.
`src/core/feature/workflow/services/database-queries.ts` is the workflow persistence facade, and its sibling `database.ts` interprets workflow constraint failures.
`src/core/feature/d1/batch.ts` owns prepared batch execution and knows nothing about workflow trigger names, receipts, or errors.
Reylo owns parameter encoding, result decoding, and inferred cardinality; Alchemy executes queries through `PreparedStatement.all`.
Reylo depends on neither Alchemy nor D1 and does not own Flowdeck's storage error mapping.
Creation and commits submit prepared statements together through Alchemy's `batch`, which delegates to one native atomic D1 batch.
Flowdeck's `batch` is an independent Effect function that captures the Alchemy client during service construction and accepts only `PreparedStatement[]`.
Each calling operation prepares and binds the statements before invoking it; the batch Effect does not prepare statements.
The store never evaluates the client's `raw` binding or recreates its Promise-to-Effect executor.
The receipt guard, revision update, snapshot, and events must not be split into separate query calls.
The commit acknowledgment is read only after that batch succeeds.

The published `@totto2727/reylo/effect` entry point exposes `makeQueryRunner` for reads and `prepare` for statement text and ordered values without execution.
Flowdeck binds the prepared values through Alchemy before calling the independent batch Effect.
Reylo decodes object rows and enforces query cardinality, then domain Schema codecs validate persisted values.
Reylo owns placeholder ordering, parameter validation, and encoding, with inferred query parameters retained at the store boundary.
Flowdeck does not add a SQL compiler, access private query internals, or patch a batch-binding method.
Worker and Effect-native Durable Object entry points obtain the client through `QueryDatabaseBinding`.
Miniflare database tests provide `D1Binding` to `NativeD1Client` in `src/core/feature/d1/native.ts`, which delegates to Alchemy's existing client builder.
Production Workers and Durable Objects do not use this native-binding test adapter.
A version-scoped dependency patch exports that builder from the D1 entry point without modifying its implementation.
See [upstream differences](upstream-differences.md) for provenance, patch scope, and removal criteria.

`D1Client.fromBinding` applies one type override at the captured-binding construction boundary.
For the selected `QueryDatabaseBinding` implementation, Alchemy resolves statements and batches from its captured Worker environment rather than looking up `RuntimeContext` during those operations.
The native test adapter instead captures an already resolved binding.
The override narrows only statement `all`, chained `bind`, and `batch`; the SDK's other methods retain their declared context requirements.
It does not initialize a service, supply a phantom Layer, wrap each query with `provide`, or replace Alchemy's executor.
Do not use it for `QueryDatabaseLocal` or a deferred database-ID client: the common SDK client type does not prove that those executions are independent of runtime context.

Alchemy reports rejected D1 operations as defects.
The executor converts query defects to Reylo's `QueryExecutionError`; storage translation retains the original cause from preparation, execution, or decoding failures.
Native batch defects also become typed storage failures, and interruption remains interruption.
Database constraint conflicts use `StorageConflict`, with a required operation and cause; domain validation conflicts use `Conflict`, with only a message.
The owning service logs the original cause and stack with an error ID before returning a sanitized [RPC problem](rpc-boundaries.md).
Control receives a new local error whose cause is that problem object, not the database exception.
It maps the problem to the corresponding safe HTTP response, including 409 for conflicts.
Control registers its local failure logging and HTTP error translation through `HttpRouter.middleware`.

## Official references

- [Reylo setup](https://reylo.dev/#setup)
- [Reylo source](https://github.com/colinhacks/reylo)
- [Reylo Migrate for D1](https://reylo.dev/docs/d1#migrations)
- [D1 atomic batches](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
