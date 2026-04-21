# Phase 35: Observe → Signal → Policy Feedback Loop

**Status:** spec (rev 1)
**Date:** 2026-04-20
**Extends:** Phase 34 (Model Decision Tree), Phase 34 Phoenix Observability (merged PR #82)
**Depends on:** `selectModel` in `src/agents/select.ts`, scorers registry in `src/agents/scorers/`, Phoenix tailer at `src/observability/phoenix/`
**Source angles:**
- `docs/superpowers/drafts/phase35-ai-engineer-angle.md` (scoring math, interfaces, signal taxonomy)
- `docs/superpowers/drafts/phase35-architect-angle.md` (system decomposition, policy injection, decision cache conflict, rollout)
- `docs/superpowers/drafts/phase35-data-engineer-angle.md` (source of truth, storage, extraction, backfill, CLI)

---

## Context

Phoenix (PR #82) is evidence collector, not human dashboard. This phase closes the self-improvement loop so chanakya uses its own run history to pick its own agent / model / skill next time. Policy read path stays local (`~/.chanakya/outcome-state.json`); Phoenix remains a downstream observer of the same JSONL stream. Zero dependency on Phoenix uptime for the learning loop.

Three-expert synthesis confirms: Thompson sampling on Beta conjugate prior bench-seeded from ZeroEval scores is the right scoring math; `.chanakya/events/*.jsonl` is the right data source (not Phoenix query API); the main integration risk is Phase 34's 24h decision cache silently nullifying Thompson exploration (architect-flagged conflict, resolved below).

---

## Goals

1. **Thompson-sampled outcome-aware selection** — `selectModel` consults a new `OutcomeScorer` that draws from per-cell Beta distributions fed by real run outcomes.
2. **Fully local feedback loop** — extraction, aggregation, and policy reads all operate on local JSON files under `~/.chanakya/`. No Phoenix or network dependency for policy.
3. **Staged rollout** — shadow mode first, then split, then full. Kill switch + cell reset at every stage.
4. **Cost + latency constraints** — constraint-then-maximize so quality-optimal cells that exceed user budget are filtered, not averaged.
5. **Eval-as-judge as safety net** — sampled LLM judgment fills the gap when hard outcomes (PR-merged, tests-passed) are absent.

---

## Non-goals for Phase 35

- Runtime skill selection hook (no call-site exists; skills loaded at harness session boot). Deferred to Phase 36.
- LLM intent classifier for missing `--intent` flag. Missing intent → `"unknown"` cell (first-class). Inference deferred to Phase 36.
- Off-policy credit via inverse propensity scoring. Needs controlled randomization at dispatch; deferred.
- Per-task (CHAIN span) reward granularity. Phase 35 rewards per run (AGENT span).
- GUI / dashboard. CLI (`chanakya signals *`) + `chanakya stats show` only.
- Team-shared signal stores. Everything local under `~/.chanakya/`.
- Auto-tuning scorer weights. Default `1.5` (same as bench), user-configurable.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│ selectModel()                                                    │
│                                                                  │
│  scorers: availability | quota | effort | bench | priority      │
│           + outcomeScorer (new) ──── sync θ ~ Beta(α_eff,β_eff) │
│                                       from in-memory state      │
│  decision cache: key includes outcomeStateVersion (new)          │
│                  invalidates on each OutcomeScorer.update()      │
└─────────────────────────────────────────────────────────────────┘
         │
         ▼ dispatch
┌─────────────────────────────────────────────────────────────────┐
│ chanakya run                                                     │
│   Session.append() → .chanakya/events/<runId>.jsonl             │
│   run:created.payload.selectionSource = 'thompson'|'epsilon_...' │
└─────────────────────────────────────────────────────────────────┘
         │ on run_complete
         ▼
┌─────────────────────────────────────────────────────────────────┐
│ SignalExtractor (src/signals/extractor.ts)                       │
│   reads JSONL, derives 9 signals, upserts to outcome_signals     │
└─────────────────────────────────────────────────────────────────┘
         │
         ├──────────────┬──────────────────────────┐
         ▼              ▼                          ▼
 outcome_signals   OutcomeAggregator      OutcomeJoiner (deferred)
     .jsonl         (src/signals/         PR-merged poller + judge
                     aggregator.ts)       callback path
         │              │                          │
         │              └──── updates ──→ OutcomeScorer.update()
         │                                         │
         ▼                                         ▼
 cell_p90_latency.json                  outcome-state.json
 (constraint filter)                    (α,β per cell)

 Phoenix ←── existing tailer.ts (unchanged, parallel path)
```

---

## Design decisions (locked)

### D1. Source of truth = `.chanakya/events/*.jsonl`

Rejected Phoenix GraphQL (policy mustn't depend on Phoenix uptime). Rejected dual-write (unnecessary divergence surface at this scale). Rejected SQLite ToolAdapter reintroduction (removed Phase 33). JSONL is project idiom, upstream of Phoenix, sub-second latency, works offline.

### D2. Aggregation = Thompson sampling on Beta conjugate prior

Cell = `(task_type, agent_name, model_id)`. State `(α_c, β_c)` with bench-seeded prior `α₀ = k·s, β₀ = k·(1-s), k=5`, where `s` is ZeroEval normalized score (0.5 default when absent). Update: `α ← α + r, β ← β + (1-r)` where `r ∈ {0, 1, null}` per reward formula (below). Selection: `θ ~ Beta(α_eff, β_eff)` with time decay `half_life = 30d` applied to the excess beyond prior. Wilson CI displayed for `n ≥ 3`.

**Reward formula:**
- `r = 1`: `pr_merged = 1` OR (`tests_passed = 1` AND `task_complete_nonempty = 1`) OR (`judge_score ≥ 0.7` AND `task_complete_nonempty = 1`)
- `r = 0`: `timed_out` OR `partial_exit` OR `task_complete_nonempty = 0` OR `judge_score < 0.4`
- `r = null`: otherwise (drop, no update)

### D3. Decision cache must key on `outcomeStateVersion`

**Resolves critical architect-flagged conflict.** Phase 34's `selectModel` caches decisions 24h on `(intent, effort, agents, benchVersion)`. Without `outcomeStateVersion`, Thompson sampling is frozen for 24h after the first post-update call — exploration fully nullified.

Add `outcomeStateVersion` (monotonic counter persisted in `outcome-state.json`, bumped per `update()`) to cache key. Invalidates cache on every learning update. **Must ship in the same PR that enables OutcomeScorer.** Alternative fallback (disable cache entirely) is available via `config.decisionCache.enabled = false`.

### D4. Multi-objective = constraint-then-maximize

Hard filter by `maxCostUsd` and `maxLatencyMs` (from `cell_p90_latency.json`), then maximize Thompson-sampled quality. Both constraints optional. If all cells excluded, relax latency first then cost with warning. No scalarization, no Pareto.

### D5. Cold start = prior does the work

No separate exploration mode for n=0 cells. Bench-seeded prior participates in Thompson sampling; high variance naturally explores. Forced exposure raises ε floor to 0.20 for first 3 observations per cell, drops to 0.05 after. Global `ε_global = 0.10` mixes uniform random with Thompson argmax.

### D6. Nullable fields → `"unknown"` bins, not null

`task_type`, `agent_name`, `model_id` when absent → string literal `"unknown"`. First-class cells, accumulate observations. Scorer cell key is always `(string, string, string)` — no null in key. This resolves the Data-Engineer-vs-AI-Engineer ambiguity on `agent_name` nullability.

### D7. Judge signal hand-off = direct `upsertSignal()` call

Judge process calls `upsertSignal()` from `src/signals/store.ts` after writing its judgment file. Simpler than pipeline watching `~/.chanakya/judgments/`. Judge module depends on `src/signals/store.ts`.

### D8. `loadOutcomeScorer()` rehydrates from `outcome_signals.jsonl`

`outcome-state.json` is the hot-path read; `outcome_signals.jsonl` is log-of-record. On startup, if `outcome-state.json` is missing or older than last JSONL write, `loadOutcomeScorer()` scans JSONL and rebuilds α/β. ~500ms one-time cost at 90d/18MB.

### D9. Backward `selection_source` = `"thompson"`

Historical runs (pre-Phase 35) didn't emit `selectionSource`. Backfill defaults them to `"thompson"` (no forced-exploration existed before Phase 35). Cannot be used for inverse propensity scoring (deferred to Phase 36 anyway).

### D10. Policy is in-process

Aggregator runs in-process (triggered by tailer after span export), not as cron. Run coordinator calls `OutcomeScorer.update()` synchronously after `extractSignalsForRun()`. Poller (PR-merge, judge) may be in-process (`signals watch`) or cron — if cron, updates deferred to next `loadOutcomeScorer()`.

---

## Components + interfaces

### `src/signals/extractor.ts` (NEW)

```typescript
export async function extractSignalsForRun(runId: string): Promise<void>
// reads .chanakya/events/<runId>.jsonl, derives 9 signals (see D2 reward formula),
// upserts via writeRunSignals(), idempotent
```

Called by the run coordinator synchronously after appending `run_complete`.

### `src/signals/store.ts` (NEW)

```typescript
export interface OutcomeSignalRow {
  run_id: string
  task_type: string            // "unknown" if absent
  agent_name: string           // "unknown" if absent (D6)
  model_id: string             // "unknown" if absent (D6)
  signal_name: string          // enum from signal taxonomy
  signal_value: number
  collected_at_ms: number
  arrival_delay_ms: number
  selection_source: 'thompson' | 'epsilon_random' | 'forced_exposure'  // D9: historical default "thompson"
}

export interface CellP90Row {
  agent_name: string
  model_id: string
  p90_latency_ms: number
  p90_cost_usd: number
  sample_count: number
  computed_at_ms: number
}

export async function writeRunSignals(rows: OutcomeSignalRow[]): Promise<void>
export async function upsertSignal(row: OutcomeSignalRow): Promise<void>
export function readCellP90Table(): CellP90Row[] | null
export function readSignalsForRun(runId: string): OutcomeSignalRow[]
```

Storage: `~/.chanakya/outcome-signals.jsonl` + `~/.chanakya/cell-p90-latency.json`. Advisory lock (`.lock` sidecar + `fs.open` exclusive flag) for writes. 90-day rotation guarded by `~/.chanakya/signals-meta.json:lastRotatedAt` (max 1x/day).

### `src/signals/aggregator.ts` (NEW)

```typescript
export async function runAggregation(): Promise<{
  cellsUpdated: number
  runsProcessed: number
}>
```

Reads `outcome_signals.jsonl`, computes rewards using D2 formula, calls `OutcomeScorer.update()` per new run, rewrites `cell_p90_latency.json` atomically.

### `src/signals/pr-poller.ts` (NEW)

```typescript
export interface PollerOptions {
  pollIntervalMs: number     // default 30min
  ttlMs: number              // default 48h
}
export function startPrPoller(opts: PollerOptions): () => void  // returns stop fn
```

Schedule per run: T+5m, T+30m, T+2h, then 2h. `gh pr list --state merged --head <branch> --json number,mergedAt --limit 1`. On resolve → `upsertSignal({ signal_name: 'outcome.pr_merged', ... })` → triggers aggregator → triggers `OutcomeScorer.update()`. State at `~/.chanakya/outcome-poller-state.json`.

### `src/signals/judge.ts` (NEW)

```typescript
export interface JudgeOptions {
  sampleRate: number         // default 0.20 when hard signals present
  judgePolicy: 'different-from-evaluated' | 'skip'
  judgeAgent?: string
  judgeModel?: string
}
export async function maybeJudgeRun(runId: string, opts: JudgeOptions): Promise<void>
```

Gating: **always run** when both `pr_merged` null AND `tests_passed` null. **Sample 20%** when hard signal present. **Never** when 0 tool calls or timed-out-empty. Prompt + rubric per AI peer spec (§Eval-as-judge in `phase35-ai-engineer-angle.md`). On completion writes `~/.chanakya/judgments/<runId>.json` + calls `upsertSignal()` for `eval.judge_score`.

### `src/agents/scorers/outcome.ts` (NEW)

```typescript
export interface CellState {
  taskType: string
  agentName: string
  modelId: string
  alpha: number              // α_c
  beta: number               // β_c
  priorAlpha: number         // α₀, never decayed
  priorBeta: number          // β₀, never decayed
  observationCount: number
  lastUpdatedMs: number
  benchScoredAt: string
}

export interface RunOutcome {
  runId: string
  taskType: string
  agentName: string
  modelId: string
  reward: 0 | 1 | null
  latencyMs: number
  costUsd: number
  judgeScore: number | null
  selectionSource: 'thompson' | 'epsilon_random' | 'forced_exposure'
}

export interface OutcomeScorer extends ParamScorer {
  score(model: EnrichedModel, ctx: SelectionCtx): number | null
  update(outcome: RunOutcome): Promise<void>
  confidenceInterval(taskType: string, agentName: string, modelId: string):
    { lower: number; upper: number; n: number } | null
  onBenchCacheRefresh(updatedAliases: string[]): Promise<void>
  /** Bumped on every update(); used by decision cache (D3) */
  readonly stateVersion: number
}

export async function loadOutcomeScorer(config: OutcomeScorerConfig): Promise<OutcomeScorer>
```

State persisted at `~/.chanakya/outcome-state.json`. Atomic write (tmp + rename). Hot-reload via file-watch on `outcome-state.json` for future multi-process (not Phase 35).

### `src/agents/select.ts` (MODIFIED)

- Register `outcomeScorer` in `SCORERS` (weight from `config.scorers.outcome.weight`, default `1.5`).
- Cache key becomes `(intent, effort, agents, benchVersion, outcomeStateVersion)` — D3 fix.
- Pre-filter cells by `readCellP90Table()` vs `config.learning.constraints.{maxCostUsd, maxLatencyMs}`.
- Shadow-mode: if `config.learning.mode = 'shadow'`, call `outcomeScorer.score()`, log return to run record, pass `null` to weighted sum.
- Kill switch: if `config.learning.killSwitch = true`, exclude `outcomeScorer` from `SCORERS` for the invocation.

### `src/observability/phoenix/eventToSpan.ts` (MODIFIED)

- `run:created.payload` gains `selectionSource: string | null` — propagated to root AGENT span attribute for Phoenix, and read by SignalExtractor.

### `src/runtime/session.ts` (MODIFIED)

- After appending `run_complete`, sync-call `extractSignalsForRun(runId)`.

### `src/observability/phoenix/tailer.ts` (MODIFIED — minor)

- No change to span-export path. Unchanged.

---

## CLI surface (`chanakya signals *` — NEW)

```
chanakya signals backfill [--since <days>d] [--dry-run] [--concurrency <n>] [--json]
chanakya signals top --task-type <t> [--since <days>d] [--limit <n>] [--json]
chanakya signals watch [--install-cron] [--verbose]
chanakya signals status [--json]
chanakya signals reset --cell <taskType>/<agent>/<model>     # resets cell to prior, archives old
chanakya stats calibrate                                      # judge vs pr_merged correlation
```

Exit codes per command per drafts. Output formats per Data Engineer angle §CLI surface.

---

## Config additions (`~/.chanakya/config.json`)

```json
{
  "learning": {
    "mode": "shadow",                 // shadow | split | full
    "outcomeWeight": 1.5,             // scorer weight in weighted sum
    "killSwitch": false,
    "halfLifeDays": 30,
    "priorStrength": 5,
    "explorationRate": 0.10,
    "forcedExposureRate": 0.20,
    "forcedExposureObsThreshold": 3,
    "constraints": {
      "maxCostUsd": null,
      "maxLatencyMs": null
    },
    "judgePolicy": "different-from-evaluated",
    "judgeAgent": null,
    "judgeModel": null,
    "judgeSampleRate": 0.20,
    "prMergePolling": {
      "enabled": true,
      "pollIntervalMs": 1800000,
      "ttlMs": 172800000
    },
    "effortPriors": {
      "low": 0.3, "medium": 0.5, "high": 0.7, "max": 0.8
    }
  },
  "decisionCache": {
    "enabled": true                   // set false as fallback if D3 breaks
  }
}
```

---

## Failure modes + operator controls

| Mode | Mitigation |
|---|---|
| Bad scorer poisons cell | Kill switch, shadow mode, `chanakya signals reset --cell <key>` |
| Decision cache freezes exploration | `outcomeStateVersion` in cache key (D3); fallback `config.decisionCache.enabled = false` |
| Poller diverges (missing gh auth) | Reward falls through to tests/judge; structured warnings via `chanakya signals status` |
| Judge calibration drift | `chanakya stats calibrate` shows judge-vs-PR-merged correlation; low-trust until 50+ paired obs |
| `outcome-state.json` corruption | Atomic write (tmp + rename); loader falls back to rehydration from JSONL (D8); logged warning |
| Concurrent writer contention | Advisory lock on `outcome-signals.jsonl.lock` |

---

## Rollout

### Phase 35a — Shadow mode (instrumentation only)

- All new components shipped and running.
- `config.learning.mode = 'shadow'`.
- `OutcomeScorer.score()` executes, result logged as `shadow.outcome_score` on the run record, NOT included in weighted sum.
- Signal extractor + poller + aggregator all writing.

**Exit criterion:** 30+ runs with settled outcomes across 3+ cells. Wilson CI lower-bound > 0 on at least one cell. Judge calibration (if enabled) shows reasonable agreement with `pr_merged` (Spearman ρ > 0.3 on ≥ 20 paired observations).

### Phase 35b — Split mode (partial weight)

- `config.learning.mode = 'split'`, `outcomeWeight = 0.5`.
- OutcomeScorer in weighted sum with reduced weight.
- `selectionSource` recorded on every run.

**Exit criterion:** 100+ settled runs. No cell with > 5 observations + win rate drop > 0.2 below prior (drift alert clean). `shadow.outcome_score` and actual decisions agree on top-1 pick > 70% of the time.

### Phase 35c — Full mode

- `config.learning.mode = 'full'`, `outcomeWeight = 1.5`.
- Forced exploration `ε = 0.05` floor active.
- Decision cache correctly keyed (D3 verified in integration tests).

Ongoing: `chanakya signals status`, drift alerts, kill switch remain available.

---

## Implementation plan (waves, file-conflict-aware)

### Wave 1 — storage + extractor (independent, no `select.ts` changes)

- `src/signals/store.ts` (NEW)
- `src/signals/extractor.ts` (NEW)
- `tests/signals/store.test.ts` + `tests/signals/extractor.test.ts`
- `src/runtime/session.ts` — one-line call to `extractSignalsForRun(runId)` after `run_complete`
- `src/observability/phoenix/eventToSpan.ts` — add `selectionSource` field propagation

**Acceptance:** `chanakya run` writes outcome signals; `~/.chanakya/outcome-signals.jsonl` grows; unit tests pass.

### Wave 2 — aggregator + poller + judge (depends on Wave 1 store)

- `src/signals/aggregator.ts` (NEW)
- `src/signals/pr-poller.ts` (NEW)
- `src/signals/judge.ts` (NEW)
- `src/cli/commands/signals.ts` (NEW — backfill/top/watch/status/reset)
- `tests/signals/aggregator.test.ts`, `tests/signals/pr-poller.test.ts`, `tests/signals/judge.test.ts`

**Acceptance:** `chanakya signals backfill` processes historical runs; `chanakya signals watch` polls merged PRs; `chanakya signals top --task-type coding` shows ranked cells; `cell_p90_latency.json` populated.

### Wave 3 — OutcomeScorer + select.ts (depends on Wave 1+2)

- `src/agents/scorers/outcome.ts` (NEW)
- `src/agents/scorers/registry.ts` — register `outcomeScorer`
- `src/agents/select.ts` — cache key includes `outcomeStateVersion` (D3), constraint filter from `cell_p90_latency.json`, shadow-mode branch, kill-switch branch
- `tests/agents/outcome-scorer.test.ts`, `tests/agents/select-with-outcome.test.ts`
- `tests/integration/phase35-shadow-mode.test.ts` — end-to-end shadow flow

**Acceptance:** Running in shadow mode produces `shadow.outcome_score` logs without altering decisions; integration test verifies cache invalidation on `update()`.

### Wave 4 — docs + rollout to shadow (depends on Wave 3)

- `docs/observability/feedback-loop.md` (NEW) — operator guide
- `README.md` — Learning section + `chanakya signals *` commands
- `config.json` — default `learning.mode = 'shadow'` on first run after migration
- Migration: backfill existing `~/.chanakya/events/` on first invocation of `chanakya signals *`

**Acceptance:** Fresh install initializes shadow mode; existing users run `chanakya signals backfill` once; docs cover exit criteria for split/full transitions.

### Wave 5 — split mode promotion (gated by Wave 35a exit criteria)

- Config change only: `mode = 'split'`, `outcomeWeight = 0.5`.
- Monitoring dashboard via `chanakya stats show`.

### Wave 6 — full mode promotion (gated by Wave 35b exit criteria)

- Config change: `mode = 'full'`, `outcomeWeight = 1.5`.
- `ε = 0.05` floor active.

---

## Risks

1. **D3 decision-cache fix not shipped atomically with OutcomeScorer.** If Wave 3 ships without the cache key update, Thompson exploration is silently broken for 24h windows. Mitigation: integration test in Wave 3 that asserts `selectModel` returns different results on consecutive calls after `OutcomeScorer.update()`.

2. **Judge calibration could be arbitrarily bad.** LLM-as-judge inter-rater reliability unknown. Mitigation: `chanakya stats calibrate` must show reasonable correlation before Wave 5 promotion; until then, judge contributes only to `r = 1` determination alongside `task_complete_nonempty`.

3. **Gemini MCP adapter returns zero tokens** (known memory `feedback_gemini_token_limitation.md`). Affects `efficiency.total_tokens` and derived `efficiency.cost_usd`. Mitigation: signals treated as null (not zero), cost constraint filter skips null rows.

4. **Missing branch names on non-PR runs.** Exploration/debug runs don't produce PRs. Many signals resolve to null `pr_merged`. Mitigation: reward formula already treats null as drop, not failure; runs without branches still contribute via `tests_passed` + `judge_score` + `task_complete_nonempty`.

5. **Advisory lock on concurrent writers** may deadlock if a crashed process doesn't release. Mitigation: lock has stale-detection via PID + timestamp; any lock > 60s is considered stale and forcibly acquired.

---

## Open items deferred to Phase 36

- LLM intent classifier (replaces `"unknown"` bucket for untagged runs)
- Off-policy counterfactual credit (inverse propensity scoring)
- Per-task reward granularity (CHAIN spans)
- Runtime skill selection hook
- Auto-tune `outcomeWeight` from held-out validation
- Team-shared signal stores (network-accessible)
- SQLite migration if daily run volume exceeds 1000

---

## Review checklist

- [ ] D3 decision-cache `outcomeStateVersion` key is implemented and asserted by integration test in Wave 3.
- [ ] Nullable fields (D6) bin to `"unknown"` string, not `null`, at every layer.
- [ ] `loadOutcomeScorer()` rehydrates from `outcome_signals.jsonl` when `outcome-state.json` missing/stale (D8).
- [ ] Judge process calls `upsertSignal()` directly (D7), not file-watch.
- [ ] Poller can run in-process (`signals watch`) OR as cron; cron mode tolerates deferred `OutcomeScorer.update()` via next-startup rehydration.
- [ ] Kill switch, shadow mode, and `signals reset` work without restart.
- [ ] 90-day retention rotation is idempotent (re-run of same day does nothing).
- [ ] Constraint filter gracefully relaxes when all cells are excluded.

---

**Source drafts (canonical detail — do not re-derive):**
- `docs/superpowers/drafts/phase35-ai-engineer-angle.md` — full signal taxonomy, judge prompt, Thompson math
- `docs/superpowers/drafts/phase35-architect-angle.md` — component boundaries, data flow step-by-step, failure modes table
- `docs/superpowers/drafts/phase35-data-engineer-angle.md` — storage schema, CLI, backfill algorithm, capacity
