phase: 33
status: active
title: ag-via-chanakya verified + `chanakya resume` WIP
updated: 2026-04-27

# Session Handover — Phase 33: ag integration verified, resume command WIP

last_completed: ag-via-chanakya smoke test green from antigravity-cli repo
next_task: rebuild dist + commit WIP `resume` feature, or revert if abandoning
active_prs: none
active_runs: none
working_dir: `/Users/sanchaymittal/github/chanakya`

## TL;DR for next agent

1. ag-cli ↔ chanakya integration **works** at runtime (smoke run `3402f978-3272-407c-8526-99b4b49370b6` passed: run_bash → tool_result → task_complete).
2. Repo is **dirty**: 5 src files modified + 1 new file untracked. dist not rebuilt → src/dist drift.
3. WIP appears to be a new `chanakya resume <run-id>` command. Decide: finish (rebuild + commit + PR) or revert.

## Smoke verification (2026-04-27)

Ran from `/Users/sanchaymittal/github/antigravity-cli`:
```
node /Users/sanchaymittal/github/chanakya/dist/cli/index.js run \
  --agent antigravity --model antigravity-gemini-3-flash \
  'echo "hello from ag" via run_bash, then call task_complete("ag working")'
```

Result: completed/success. Event log `.chanakya/events/3402f978-….jsonl` shows `task_complete` with summary including `⚙ run_bash echo "hello from ag"` and `hello from ag` output.

**Both prior blockers (memory: project_chanakya_ag_blockers.md, 2026-04-24) resolved at runtime:**
- Blocker 1 stale-dist `unknown-intent` — current dist has `--agent`/`--model` plumbing, runs dispatch correctly.
- Blocker 2 `threads.id` UNIQUE collision — `src/coordinator/run-coordinator.ts:48` now uses dynamic `coordThreadId`, not literal `'coordinator'`. 347 runs in `.chanakya/events/` confirm collision gone.

## Repo state — uncommitted

```
git status --short
 M src/cli/commands/run.ts
 M src/cli/formatters/event-formatter.ts
 M src/cli/index.ts
 M src/coordinator/run-coordinator.ts
 M src/core/orchestrator.ts
?? src/memory/events-reader.ts
```

`src/coordinator/run-coordinator.ts` and `src/core/orchestrator.ts` are **newer than their dist counterparts by ~7min** → next consumer needs `npm run build` before WIP changes take effect. Current dist (committed) contains the flag plumbing that makes ag integration work.

HEAD: `0121c11 fix(run-stream): switch to chokidar polling watcher for cross-platform reliability`

## What the WIP looks like

### `src/cli/index.ts`, `src/cli/commands/run.ts`
- New `chanakya resume <run-id>` CLI subcommand.
- Refactor: extract `_printResult(result)` helper shared by `runCommand` and new `resumeCommand`.
- Guard against `chanakya run resume` (missing run-id) — points user to `chanakya resume <run-id>`.

### `src/core/orchestrator.ts`
- New exported `resume(runId, opts)` function. Loads existing run via `getRun`, drives state-machine transitions (`start_review` → `approve` → `merge` → `start_learning` → `complete`) based on persisted state.
- Minor refactor of `advance` helper to optionally target an `existingRunId`.

### `src/coordinator/run-coordinator.ts`
- New `resume(runId)` method on `RunCoordinator`. Re-creates coordinator sandbox, observer server, RunBus; rehydrates `TaskGraph` from `getDagTasksByRun`; resets interrupted `running` tasks (no `task_complete`/`task_failed` event) back to `ready`; re-spawns ready tasks; finishes immediately if all tasks done.
- TODO comment in code: `// TODO: load base branch from DB if stored` — currently hardcodes `'main'` for sandbox base.

### `src/cli/formatters/event-formatter.ts`
- Inspect diff before assuming intent — likely related changes for resume display.

### `src/memory/events-reader.ts` (new, untracked)
- `listRunsFromEvents(eventsDir)` derives run list from JSONL events as authoritative source for usage reporting (per file comment). Not yet wired into any caller — confirm whether this is part of the resume feature or a separate concern.

## Decisions for next agent

1. **Is `resume` feature complete?**
   - Run state-machine handles all source states (`executing` | `queued` | `planning` | `scheduled` | `context_built`) but `if (state === 'reviewing')` etc. fall through sequentially — verify this matches intended semantics for already-mid-pipeline resume.
   - Sandbox base branch hardcoded to `'main'` — TODO marker present.
   - No tests for `resume` path. Suggest: integration test under `tests/integration/` resuming an interrupted run.
2. **Is `events-reader.ts` part of this phase or a separate one?** If separate, split commits.
3. **Once decided:**
   - `npm run build && npm test`
   - Commit logical units (resume feature, events-reader if separate)
   - Open PR(s) targeting `main`

## Constraints

- ag-cli (`/Users/sanchaymittal/github/antigravity-cli`) is clean, no open issues/PRs. Don't expand scope into ag-cli; the work is entirely in chanakya repo.
- `dist/` is checked in. Always rebuild before committing src changes.
