# Architecture

This extension is a small set of deep modules inside the OpenChamber extension
host. Callers learn a small interface; the implementation hides Bitbucket REST
shapes, service transport, caching and DOM state.

## Module map

```text
src/
  shared/                 pure Bitbucket/Work Status contracts and mappings
    bitbucket-url.ts      remote/repo parsing shared by client and provider
    bitbucket-diff.ts     diff normalization shared by provider and changes view
    jira-links.ts         optional Jira issue links from PR branches and text
    work-status-types.ts  normalized Work Status models
    work-status-mapping.ts Bitbucket DTOs → Work Status models
  i18n/                   UI strings (one dictionary per locale)
  client/                 guest browser client, no Node or service imports
    api.ts                public client facade (re-exports core + createApi)
    core.ts               shared errors, PR helpers and client shapes
    repo.ts               project/submodule repository detection
    quick-pr.ts           background PR lookup for the session branch
    work-status/          provider-backed Work Status client modules
      provider-api.ts     validates service payloads and maps merge checks
      server-config.ts    connection state/save through the service
      service-transport.ts JSON service-request transport and error envelopes
  ui/                     Work Status DOM layer
    primitives/dom.ts     theme-aware DOM primitives
    work-status/          actions, create form, connection form, summary, back
    test-dom.ts           happy-dom test helper
status/main.ts            Work Status section frame
background/main.ts        hidden frame for session actions and background lookup
service/                  host-side loopback service, Node only
  main.ts                 process entrypoint
  server.ts               HTTP adapter for /health, /source-control, /work-status, /waits, /mentions
  connection/             service-owned Bitbucket connection and HTTP transport
    config.ts             settings store + token probe
    current-user.ts       X-AUSERNAME/user lookup
    direct.ts             direct provider client context for waits/mentions
    images.ts             authenticated image fetch
    proxy.ts              Bitbucket REST forwarder, URL/path validation, timeouts
  work-status/api.ts      /work-status action handler and data validation
  agent/                  agent-facing service features
    waits.ts              bitbucket/ci|review|merge|comment waits
    mentions.ts           scoped @ PR mention search and resolve
    instructions.ts       agent instructions installed at startup
  source-control/         native source-control provider
    index.ts client.ts repository.ts reads.ts mutations.ts mapping.ts drafts.ts
    identity.ts mutation-support.ts diff.ts util.ts types.ts errors.ts
  util/                   service leaves shared by connection, features and server
    timeout.ts            wall-clock deadlines and async-local deadline budget
    retry.ts              safe GET retry policy with Retry-After budget
scripts/                  build checks, demo host, smoke scripts, architecture guards
```

`service/source-control/` is the provider adapter for the native host contract;
`src/client/` and `src/ui/` are guest code and never reach into `service/`.

## Invariants

These are enforced by `scripts/architecture.test.ts`:

1. **Shared contracts are a leaf.** `src/shared/*` imports only from `src/shared/*`.
2. **Translations are a leaf.** `src/i18n/*` imports only from `src/i18n/*`.
3. **Guest/service seam.** Guest code (`src/client`, `src/ui`, `status`,
   `background`) never imports `service/*` or `node:*`; the service never
   imports guest code, `status`, or `background`.
4. **Client and UI direction.** `src/client` never imports `src/ui`; UI
   primitives (`src/ui/primitives`) never import Work Status features, the
   client, the service or guest surfaces. UI features may use client facades,
   primitives, shared contracts and translations.
5. **Provider isolation.** `service/source-control/*` depends only on its own
   folder, `service/util/*` and `src/shared/*`, not on connection, Work Status,
   agent features or process entry modules.
6. **Feature-service isolation.** `service/work-status` and `service/agent`
   depend on `service/connection`, `service/source-control` and `service/util`,
   not on each other or on `service/server.ts` / `service/main.ts`. Service
   utilities are leaves: no feature, transport or entrypoint imports.
7. **One service transport.** Only `src/client/work-status/service-transport.ts`
   calls `serviceRequest` in guest production code; every Work Status/background
   call goes through that adapter.
8. **One connection transport.** Only `service/connection/proxy.ts` talks
   directly to Bitbucket HTTP; feature handlers go through the connection context
   and provider helpers.

## Design rules

- **Deep modules first.** Feature modules hide protocol validation, error
  envelopes and data mapping behind small interfaces. The service entry points
  (`service/main.ts`, `service/server.ts`) only wire modules together.
- **Wrap every external answer.** Bitbucket and service responses are validated
  at the seam (`BAD_RESPONSE`) rather than trusted from TypeScript casts; see
  ADR 0054.
- **One home per fact.** Shared URL/diff/Jira-link/Work Status contracts live in
  `src/shared`; translations live in `src/i18n`; connection state lives in
  `service/connection`; provider reads/writes live in `service/source-control`.
  Jira link building reads only extension settings and PR text; it never reads
  Jira credentials or calls a Jira service.
- **Every operation has a wall-clock budget.** Service routes use deadlines below
  the host limits; `service/util/timeout.ts` propagates the budget through
  sequential HTTP and git work, and `service/util/retry.ts` keeps safe GET
  retries inside it. Writes are never retried.
- **Tests cross the seams.** Pure mappings and protocol rules have unit tests
  beside their modules; provider tests use the provider interface with a fake
  forge; Work Status/background integration tests mount the built bundles
  against the demo host.
- **Move complexity inward.** New parsing, retries or compatibility rules belong
  inside the owning module, not duplicated across callers or UI code.
