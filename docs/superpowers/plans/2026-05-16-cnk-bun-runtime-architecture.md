# cnk Bun Runtime + Module Deepening Plan

> **For agentic workers:** Use `cnk` subagents for independent review and
> implementation fan-out. Prefer `gemini` for low/medium coding tasks, `codex`
> for Bun/runtime fallback when Gemini is slow, and `antigravity` for high
> reasoning only after `npm run smoke:autonomous` proves the sidecar is usable.

## Goal

Make `packages/daemon` Bun-only in practice, reduce shallow module names, and
concentrate runtime, execution, transport, and storage knowledge behind deep
modules.

The first-class decision is now:

- Bun is the only first-class runtime for `packages/daemon`.
- Node is not an internal cnk runtime policy. It may remain for external bins
  such as `packages/notify` and `packages/daemon-statusline`.
- `process.execPath` must not be used as cnk's runtime selection mechanism.
- All daemon and internal subagent worker launches go through one runtime
  module.

## Current Friction

The existing folder names are close, but the real interfaces are still spread
out:

- `client/` mixes runtime state paths, daemon boot policy, and UDS client code.
- `tools/` contains core execution behavior rather than helper tools.
- CLI files and MCP shim each carry their own daemon-spawn helper.
- `run-subagent` is internal execution, but is shaped like a public CLI command.
- MCP and CLI both know pieces of the dispatch contract.
- Subagents do not currently inherit the parent's active skill context in a
  structured way, so skill-driven work silently degrades in child agents.
- Token/cost burn is visible in adapter usage events, but not reported as a
  harness-level end summary that an orchestrator can use to tune routing.
- Same-provider parent/subagent cases, especially Codex parent to Codex child,
  still go through the generic relay path even when a native subagent route may
  burn less.
- Storage naming still contains legacy/subagent event-log concepts that make
  the durable layout harder to navigate.

## Target Source Layout

This is the end-state shape for `packages/daemon/src`:

```text
packages/daemon/src/
|-- adapters/          # provider adapters only
|-- adapter-routing/   # model catalog + effort routing
|-- cli/               # user-facing CLI commands only
|-- execution/         # dispatch lifecycle + worker pump
|-- harness/           # parent context, skill manifest, burn accounting
|-- mcp/               # MCP stdio shim only
|-- runtime/           # Bun launch, daemon readiness, runtime state paths
|-- storage/           # JSONL stores, replay, snapshots, compaction
|-- transport/         # UDS JSON-RPC client/server/framing
`-- cli.ts             # small command router
```

Compatibility re-export files are allowed during migration when they keep the
diff small and tests stable. They should be removed by the final phase.

## Non-Goals

- Do not rewrite provider adapters.
- Do not change JSONL file formats.
- Do not introduce Rust in this pass.
- Do not move `packages/notify` or `packages/daemon-statusline` to Bun unless a
  concrete bug requires it.
- Do not merge this with cnkcli UI cleanup.

## Phase 0 - Safety Baseline

### Task 0.1 - Record Baseline

Files:

- `AGENTS.md`
- `packages/daemon/README.md`
- `docs/AUTONOMOUS-CNK-VIA-CNK-2026-05-16.md`

Steps:

- [ ] Run `git status --short` and note unrelated dirty files.
- [ ] Run `cd packages/daemon && bun --bun run vitest run tests/cli-run.test.ts tests/cli-dispatch.test.ts tests/spawn-race.test.ts tests/version-skew.test.ts tests/bun-parity.test.ts`.
- [ ] Run `cd packages/daemon && npm run smoke:autonomous -- --complexities low,high` if live adapter credentials are available.
- [ ] Record any live adapter issue in `docs/AUTONOMOUS-CNK-VIA-CNK-2026-05-16.md`.

Exit criteria:

- Baseline failures are known before refactoring starts.
- No UI-package files are touched by this architecture pass.

## Phase 1 - Deepen Bun Runtime Module

### Task 1.1 - Create Runtime Module Skeleton

Files:

- Create `packages/daemon/src/runtime/entrypoints.ts`
- Create `packages/daemon/src/runtime/process.ts`
- Create `packages/daemon/src/runtime/daemon.ts`
- Move from `packages/daemon/src/client/spawn.ts`
- Read from `packages/daemon/src/client/paths.ts`

Steps:

- [ ] Add `resolveCnkCliEntrypoint()` for compiled `cli.js`.
- [ ] Add `resolveBunExecutable()` that prefers `process.execPath` only when it is Bun, then falls back to `bun` on PATH.
- [ ] Add `spawnBunDetached(args, opts)` as the only detached Bun child launcher.
- [ ] Move `ensureDaemonRunning()` into `runtime/daemon.ts`.
- [ ] Keep `client/spawn.ts` as a temporary re-export.

Tests:

- Add `packages/daemon/tests/runtime-process.test.ts`.
- Add `packages/daemon/tests/runtime-daemon.test.ts`.
- Update existing spawn tests to import the new module after re-export passes.

Verification:

- `cd packages/daemon && bun --bun run vitest run tests/spawn-race.test.ts tests/spawn-heal-stale.test.ts tests/spawn-non-acquirer-wait.test.ts tests/version-skew.test.ts tests/runtime-process.test.ts tests/runtime-daemon.test.ts`

### Task 1.2 - Remove Per-Command Daemon Spawn Helpers

Files:

- `packages/daemon/src/cli/run.ts`
- `packages/daemon/src/cli/dispatch.ts`
- `packages/daemon/src/cli/cancel.ts`
- `packages/daemon/src/cli/sub.ts`
- `packages/daemon/src/cli/rotate.ts`
- `packages/daemon/src/mcp/shim.ts`
- `packages/tui/src/cli.ts`

Steps:

- [ ] Replace each local `defaultSpawn()` with the runtime module helper.
- [ ] Remove direct `spawn(process.execPath, ...)` from these files.
- [ ] Keep test injection support where tests pass `spawnFn`.
- [ ] Update comments to say Bun runtime, not Node/Bun compatibility.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/cli-run.test.ts tests/cli-dispatch.test.ts tests/cli-sub.test.ts tests/cli-rotate.test.ts tests/mcp-shim-parity.test.ts`
- `cd packages/tui && bun --bun run vitest run tests/integration/dispatch-roundtrip.test.ts`

Exit criteria:

- `rg "spawn\\(process\\.execPath|process\\.execPath" packages/daemon/src packages/tui/src` has no cnk runtime launch policy hits.

## Phase 2 - Split Runtime State and Transport Out of `client/`

### Task 2.1 - Move Runtime State Paths

Files:

- Move `packages/daemon/src/client/paths.ts` to `packages/daemon/src/runtime/state-paths.ts`
- Keep `packages/daemon/src/client/paths.ts` as a temporary re-export

Steps:

- [ ] Rename path imports in cnk internals to `runtime/state-paths.js`.
- [ ] Leave external consumers on the re-export until `cnkcli` is migrated.
- [ ] Update comments to remove "client" ownership language.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/client-paths.test.ts tests/read-only-no-daemon.test.ts tests/state-dir-auto-create.test.ts`

### Task 2.2 - Move UDS Transport

Files:

- Move `packages/daemon/src/client/uds-client.ts` to `packages/daemon/src/transport/uds-client.ts`
- Move `packages/daemon/src/rpc/server.ts` to `packages/daemon/src/transport/uds-server.ts`
- Move `packages/daemon/src/rpc/ndjson-framing.ts` to `packages/daemon/src/transport/ndjson-framing.ts`
- Keep temporary re-exports in old paths

Steps:

- [ ] Update cnk internals to import from `transport/*`.
- [ ] Update `cnkcli` imports after cnk build passes.
- [ ] Keep JSON-RPC behavior unchanged.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/uds-client.test.ts tests/uds-client-close.test.ts tests/rpc-server.test.ts tests/rpc-ndjson.test.ts tests/rpc-parse-error.test.ts`
- `cd packages/tui && bun --bun run vitest run tests/daemon/client.test.ts tests/integration/dispatch-roundtrip.test.ts`

Exit criteria:

- `client/` contains only compatibility re-exports or is gone.

## Phase 3 - Extract Dispatch Contract

### Task 3.1 - Create Transport-Neutral Dispatch Contract

Files:

- Create `packages/daemon/src/execution/dispatch-contract.ts`
- Move validation from `packages/daemon/src/mcp/tool-defs.ts`
- Read parser behavior from `packages/daemon/src/cli/dispatch.ts`
- Read sync wrapper behavior from `packages/daemon/src/cli/run.ts`

Steps:

- [ ] Move `validateDispatchInput()` to `execution/dispatch-contract.ts`.
- [ ] Keep `mcp/tool-defs.ts` focused on MCP schema declarations.
- [ ] Make CLI dispatch build raw input, then normalize through the contract.
- [ ] Keep underscore-field stripping at the trust boundary.
- [ ] Preserve notify-required behavior for daemon/MCP/dispatch.
- [ ] Preserve `cnk run` internal notify-file behavior.

Tests:

- Add `packages/daemon/tests/dispatch-contract.test.ts`.
- Update `packages/daemon/tests/stdio-validate.test.ts`.
- Update `packages/daemon/tests/daemon-dispatch-validate.test.ts`.
- Run `cd packages/daemon && bun --bun run vitest run tests/dispatch-contract.test.ts tests/stdio-validate.test.ts tests/daemon-dispatch-validate.test.ts tests/cli-dispatch-fields.test.ts`

Exit criteria:

- MCP and CLI no longer define separate dispatch validation rules.

### Task 3.2 - Carry Skills Into Subagents Deliberately

Files:

- Create `packages/daemon/src/harness/skills.ts`
- `packages/daemon/src/execution/dispatch-contract.ts`
- `packages/daemon/src/execution/dispatch.ts`
- `packages/daemon/src/mcp/tool-defs.ts`
- `packages/daemon/src/cli/dispatch.ts`
- `packages/daemon/src/cli/run.ts`
- `packages/daemon/schemas/subagent.terminal.v1.json`

Problem:

Parent agents can use repo skills, but dispatched subagents currently only see
the natural-language intent unless the parent manually repeats skill
instructions. That loses the actual working context and causes inconsistent
behavior.

Steps:

- [ ] Add a `skillManifest` field to the dispatch contract. Shape: skill name,
      absolute path when local, optional short note, optional content hash.
- [ ] Add `--skills-json` to CLI dispatch/run and `skills` to MCP dispatch.
- [ ] Keep `parentContext` correlation separate from skill inheritance.
- [ ] Build a compact child prelude from `skillManifest` and prepend it to the
      adapter intent only when skills are present.
- [ ] Prefer file paths and short notes over inlining full `SKILL.md` content.
- [ ] Add a hard byte cap for generated skill prelude text.
- [ ] Include the skill manifest in `subagent_started` and terminal envelope
      metadata for auditability.

Tests:

- Add `packages/daemon/tests/harness-skills.test.ts`.
- Add contract tests for valid/invalid `skillManifest`.
- Add dispatch tests proving adapter input receives a compact skill prelude.
- Add CLI tests for `--skills-json`.

Verification:

- `cd packages/daemon && bun --bun run vitest run tests/harness-skills.test.ts tests/dispatch-contract.test.ts tests/cli-dispatch-fields.test.ts tests/mcp-shim-parity.test.ts`

Exit criteria:

- A parent can dispatch a subagent with explicit skill context without
  hand-writing skill instructions into the task prompt.
- Large skill files are not inlined by default.

### Task 3.3 - Report Harness Burn at Terminal

Files:

- Create `packages/daemon/src/harness/burn.ts`
- `packages/daemon/src/event-protocol/envelope.ts`
- `packages/daemon/src/usage.ts`
- `packages/daemon/src/cli/run.ts`
- `packages/daemon/src/cli/usage.ts`
- `packages/daemon/scripts/autonomous-smoke.mjs`
- `packages/daemon/schemas/subagent.terminal.v1.json`

Problem:

Adapter usage events exist, but the parent does not get a clear end-of-harness
burn summary. That makes it hard to compare Gemini, Codex, Antigravity, native
routes, and relay routes.

Steps:

- [ ] Add a `burn` object to the terminal envelope data. Include adapter,
      model, effort, route type, input tokens, output tokens, cache tokens,
      cost estimate when available, wall time, and terminal kind.
- [ ] Preserve existing `tokenUsage` for compatibility while adding the richer
      harness-level summary.
- [ ] Teach `cnk run --format json` to print the new burn data automatically.
- [ ] Add `cnk run --format summary` behavior that remains concise but records
      burn in JSON output modes and smoke-script output.
- [ ] Update `cnk usage` to consume the same burn builder instead of duplicating
      rollup logic.
- [ ] Update autonomous smoke output to include burn per attempted adapter.

Tests:

- Add `packages/daemon/tests/harness-burn.test.ts`.
- Update `packages/daemon/tests/usage.test.ts`.
- Update `packages/daemon/tests/cli-run.test.ts`.
- Update schema presence tests.

Verification:

- `cd packages/daemon && bun --bun run vitest run tests/harness-burn.test.ts tests/usage.test.ts tests/cli-run.test.ts tests/unit/event-protocol/schema-presence.test.ts`

Exit criteria:

- Every terminal envelope contains enough burn data to compare routes without
  replaying the raw event log.

### Task 3.4 - Prefer Native Same-Provider Route When It Reduces Burn

Files:

- Create `packages/daemon/src/harness/native-route.ts`
- `packages/daemon/src/execution/dispatch-contract.ts`
- `packages/daemon/src/execution/dispatch.ts`
- `packages/daemon/src/adapters/codex.ts`
- `packages/daemon/src/adapter.ts`
- `packages/daemon/README.md`

Problem:

When the parent coding agent is Codex and the child is also Codex, the generic
relay may be more expensive than a provider-native child invocation. cnk has not
yet optimized for this, so same-provider paths should be measured and routed
deliberately instead of assumed.

Steps:

- [ ] Add optional `parentAgent` and `routePreference` fields to the dispatch
      contract. Supported preferences: `auto`, `relay`, `native`.
- [ ] Detect `parentAgent=codex` plus `agent=codex` as a native-route
      candidate.
- [ ] Add an adapter capability flag for native child support. Start with Codex
      only if the SDK/CLI path can actually preserve behavior and lower burn.
- [ ] Record selected `routeType` in `subagent_started`, terminal envelope, and
      burn summary.
- [ ] Keep default `auto` conservative: use native only when tests prove feature
      parity and burn is lower or equal.
- [ ] Add a forced `relay` escape hatch for debugging and parity checks.

Tests:

- Add `packages/daemon/tests/native-route.test.ts`.
- Add Codex adapter tests for capability declaration and route selection.
- Add one live smoke variant behind `CNK_LIVE_SMOKE=1` comparing Codex relay vs
  native when local auth is available.

Verification:

- `cd packages/daemon && bun --bun run vitest run tests/native-route.test.ts tests/codex-adapter.test.ts tests/cli-dispatch-fields.test.ts`

Exit criteria:

- Codex parent to Codex child is no longer hidden inside generic routing.
- The terminal burn report shows whether a dispatch used `native` or `relay`.

## Phase 4 - Move Execution Out of `tools/` and Hidden CLI Shape

### Task 4.1 - Rename Core Execution Module

Files:

- Move `packages/daemon/src/tools/dispatch.ts` to `packages/daemon/src/execution/dispatch.ts`
- Move `packages/daemon/src/tools/tail.ts` to `packages/daemon/src/execution/tail.ts`
- Move `packages/daemon/src/tools/cancel.ts` to `packages/daemon/src/execution/cancel.ts`
- Keep temporary re-exports in `tools/`

Steps:

- [ ] Update daemon handlers to import from `execution`.
- [ ] Update tests to import from `execution`.
- [ ] Keep adapter-facing behavior unchanged.
- [ ] Keep terminal-emitted test helpers exported during migration.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/unit/dispatch-cancel.test.ts tests/dispatch.audit.test.ts tests/integration/event-protocol-mvp.test.ts tests/integration/phase-b-e2e.test.ts`

### Task 4.2 - Replace `run-subagent` CLI Shape With Worker Entrypoint Module

Files:

- Create `packages/daemon/src/execution/worker-entrypoint.ts`
- Move logic from `packages/daemon/src/cli/run-subagent.ts`
- Keep `cli/run-subagent.ts` as a thin compatibility wrapper during migration
- Update `packages/daemon/src/daemon/spawn-runner.ts`

Steps:

- [ ] Move JSON payload parsing into worker entrypoint helper.
- [ ] Move store boot/close, signal handling, pump await, and pid cleanup into execution module.
- [ ] Keep hidden CLI route temporarily calling `runWorkerEntrypointCli(argv)`.
- [ ] Document that the CLI route is an internal compatibility adapter.

Tests:

- Update `packages/daemon/tests/c1-out-of-process-spawn.test.ts`.
- Add focused tests for malformed payload, missing `_subagentId`, and clean pid removal.

Exit criteria:

- Internal execution is no longer primarily shaped by the public CLI router.

### Task 4.3 - Collapse `spawn-runner.ts` Duplicate Setup

Files:

- `packages/daemon/src/daemon/spawn-runner.ts`
- `packages/daemon/src/daemon/handlers.ts`
- `packages/daemon/src/execution/dispatch.ts`
- `packages/daemon/src/execution/worker-entrypoint.ts`

Problem:

`spawn-runner.ts` currently duplicates setup already owned by dispatch:
model resolution, `subagent_started`, transient subscriptions, child payload
flags, and pid recording. It also still carries stale SQLite wording in a JSONL
codepath. Moving it as-is would preserve the wrong split.

Steps:

- [ ] Introduce an execution-level `dispatchOutOfProcess()` entrypoint.
- [ ] Make daemon `dispatchHandler` call the execution entrypoint directly.
- [ ] Keep setup rules in one place: started event, transient subs, resolved model, pid recording.
- [ ] Delete `daemon/spawn-runner.ts` after imports are migrated.
- [ ] Remove stale SQLite comments from the execution path.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/c1-out-of-process-spawn.test.ts tests/daemon-dispatch-validate.test.ts tests/dispatch.audit.test.ts tests/unit/dispatch-cancel.test.ts`

Exit criteria:

- There is one owner for dispatch setup.
- `rg "spawnRunnerForDispatch|spawn-runner|SQLite" packages/daemon/src/daemon packages/daemon/src/execution` returns no stale execution-path hits.

## Phase 5 - Storage Naming Cleanup

### Task 5.1 - Move JSONL Store Code Under `storage/`

Files:

- Move `packages/daemon/src/event-protocol/jsonl-store.ts` to `packages/daemon/src/storage/jsonl-store.ts`
- Move `sub-store-jsonl.ts`, `seq-store-jsonl.ts`, and `pid-store-jsonl.ts` behind `storage/`
- Keep event protocol envelope/broker/types under `event-protocol/`

Steps:

- [ ] Separate storage implementation from event protocol vocabulary.
- [ ] Keep old import paths as temporary re-exports.
- [ ] Update docs to call this `Storage`, not event-protocol internals.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/jsonl-store.test.ts tests/boot-replay.test.ts tests/compaction.test.ts tests/cross-recovery.test.ts tests/pid-store.test.ts`

### Task 5.2 - Resolve Legacy Event Log Naming

Files:

- `packages/daemon/src/client/paths.ts` or new `runtime/state-paths.ts`
- `packages/daemon/src/subagent-store.ts`
- `packages/daemon/src/event-protocol/jsonl-events.ts`
- `packages/daemon/tests/tail-without-daemon.test.ts`

Steps:

- [ ] Decide whether `subagents/` event logs are still a permanent concept.
- [ ] If permanent, rename comments from "legacy" to the actual role.
- [ ] If transitional, create a follow-up deletion task with migration checks.
- [ ] Update README storage layout so naming matches code.

Tests:

- `cd packages/daemon && bun --bun run vitest run tests/tail-without-daemon.test.ts tests/protocol-smoke.test.ts tests/subagent-survival.test.ts`

## Phase 6 - Remove Compatibility Re-exports

### Task 6.1 - Delete Old Module Names

Files:

- `packages/daemon/src/client/*`
- `packages/daemon/src/tools/*`
- `packages/daemon/src/rpc/*`
- `packages/daemon/src/cli/run-subagent.ts`

Steps:

- [ ] Remove compatibility re-exports once all internal and workspace imports use new modules.
- [ ] Update `AGENTS.md` "Where to add code" section.
- [ ] Update `packages/daemon/README.md`.
- [ ] Update cnkcli hardcoded imports to new public paths.
- [ ] Run `rg "../client|../tools|../rpc|dist/client|dist/tools|dist/rpc" packages`.

Tests:

- `npm run build`
- `npm test`
- `cd packages/daemon && npm run smoke:autonomous -- --complexities low,high`

Exit criteria:

- `client/`, `tools/`, and `rpc/` no longer exist as real cnk source modules.
- Hidden `run-subagent` is either removed from public command routing or clearly isolated as an internal compatibility adapter.

## Subagent Work Packets

Use these packets for implementation fan-out after the plan is accepted.

### Packet A - Runtime Module Worker

Agent: `gemini`, effort `medium`

Scope:

- Own `packages/daemon/src/runtime/*`
- Own edits to CLI/MCP daemon boot imports
- Do not touch execution/storage modules

Deliverables:

- Runtime module
- CLI/MCP spawn helper deletion
- Runtime tests

### Packet B - Transport/State Worker

Agent: `gemini`, effort `medium`

Scope:

- Own `runtime/state-paths.ts`
- Own `transport/*`
- Own cnkcli import updates
- Do not touch dispatch lifecycle

Deliverables:

- State-path move
- UDS transport move
- Compatibility re-exports
- Transport tests

### Packet C - Execution Worker

Agent: `codex`, model `gpt-5.4` or `gemini` effort `high`

Scope:

- Own `execution/*`
- Move dispatch/tail/cancel
- Move worker entrypoint logic
- Update daemon handlers

Deliverables:

- Execution module
- Hidden CLI wrapper only as compatibility layer
- Dispatch and worker-entrypoint tests

### Packet D - Contract Worker

Agent: `gemini`, effort `medium`

Scope:

- Own `execution/dispatch-contract.ts`
- Own MCP tool-def validation move
- Own CLI dispatch input normalization

Deliverables:

- Shared dispatch contract
- Contract tests
- MCP parity tests green

### Packet E - Storage Naming Worker

Agent: `codex`, model `gpt-5.4`

Scope:

- Own `storage/*`
- Own import migrations for JSONL stores
- Own README storage wording

Deliverables:

- Storage module layout
- Compatibility re-exports
- Storage tests green

### Packet F - Harness Skills + Burn Worker

Agent: `codex`, model `gpt-5.4`

Scope:

- Own `packages/daemon/src/harness/*`
- Own `skillManifest`, burn summary, and native-route contract additions
- Coordinate with execution worker before editing dispatch internals

Deliverables:

- Skill manifest propagation
- Terminal burn summary
- Codex same-provider native-route decision point
- Harness tests

## Review Packets

Run after each phase:

```bash
cnk run --agent gemini --effort medium --format summary \
  "Review the current diff for phase N of the cnk Bun runtime architecture plan. Focus on behavioral regressions, missed import paths, and tests. Read-only."
```

Run after Phase 4 and Phase 6:

```bash
cnk run --agent codex --model gpt-5.4 --format summary \
  "Review the current diff for cnk runtime/execution module migration. Focus on daemon boot, child process lifecycle, terminal event invariants, and Bun-only drift. Read-only."
```

## Stop Conditions

- Bun executable resolution is ambiguous on the local machine.
- A phase requires changing provider adapter behavior.
- Dispatch terminal invariants become harder to test.
- `cnk run` live smoke stops working for both Gemini and Codex.
- More than one package's unrelated UI files need edits.
- Full `packages/daemon` test failure rate exceeds 10 percent after a phase.

## Final Verification

Run this before calling the plan implemented:

```bash
npm run build
npm test
cd packages/daemon && npm run smoke:autonomous -- --complexities low,high
```

Expected final checks:

- No internal `packages/daemon/src` use of `process.execPath` for runtime policy.
- No real source modules named `client/` or `tools/`.
- CLI, MCP, and cnkcli all use the same Bun runtime module for daemon boot.
- Dispatch validation is shared across CLI, MCP, and daemon trust boundary.
- Skill context can be carried into subagents through an explicit manifest.
- Terminal envelopes report harness burn and selected route type.
- Codex parent to Codex child has an explicit native-route decision path.
- Execution lifecycle lives under `execution/`.
- JSONL implementation lives under `storage/`.
