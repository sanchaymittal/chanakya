# Phase 35: Observe Signal Policy Feedback Loop

## Context

Chanakya Phase 34 delivered a deterministic decision tree (`selectModel`) that routes tasks to agent-model pairs using static bench scores, effort tiers, and user priority rules. Phase 35 closes the self-improvement loop: completed runs emit outcome signals, those signals aggregate into per-cell Beta distributions (via the AI Engineer peer's Thompson sampling design), and `selectModel` gains a new `OutcomeScorer` that draws from those distributions at selection time. The trace source of truth is `.chanakya/events/*.jsonl`, already parsed by the Phoenix tailer; the policy read path draws from `~/.chanakya/outcome-state.json`, not from Phoenix, so the loop survives Phoenix downtime. Task-type classification is resolved by inheriting the existing `--intent` flag, treating absent intent as the `"unknown"` cell. Outcome labeling uses a strict authority hierarchy: PR-merged (authoritative) > tests_passed > task_complete_nonempty > judge_score, joined on `runId → branch`.

---

## Architecture Diagram

```
┌────────────────────────────────────────────────────────────────────┐
│                       chanakya run                                  │
│                                                                     │
│  selectModel({intent, effort})                                      │
│       │                                                             │
│       ├── [Phase 34 scorers]  availability, quota, effort, bench,  │
│       │                       priority                              │
│       │                                                             │
│       └── [Phase 35 scorer]   OutcomeScorer.score(model, ctx)      │
│                │                   draws θ ~ Beta(α_eff, β_eff)     │
│                │                   reads in-memory state            │
│                │                   loaded from outcome-state.json   │
│                ▼                                                     │
│         {agent, model} decision  ─────────────────────┐            │
│                                                        │            │
│  ┌── run executes ────────────────────────────────┐   │            │
│  │  events appended → .chanakya/events/<runId>.jsonl │   │            │
│  └────────────────────────────────────────────────┘   │            │
│                        │                              │            │
└────────────────────────┼──────────────────────────────┘            │
                         │                                            │
          ┌──────────────▼─────────────────┐                         │
          │     SignalExtractor             │                         │
          │  (reads *.jsonl, joins tokens   │                         │
          │   via existing adapter pattern) │                         │
          │  emits: ImmediateSignals        │                         │
          └──────────────┬─────────────────┘                         │
                         │                                            │
          ┌──────────────▼─────────────────┐                         │
          │     OutcomeJoiner               │                         │
          │  (deferred signals poller)      │                         │
          │  PR-merged: gh pr list poll     │                         │
          │  judge_score: LLM-as-judge      │                         │
          │  writes: outcome_signals table  │                         │
          └──────────────┬─────────────────┘                         │
                         │                                            │
          ┌──────────────▼─────────────────┐                         │
          │     OutcomeAggregator           │                         │
          │  reads outcome_signals          │                         │
          │  updates Beta(α,β) per cell     │                         │
          │  writes outcome-state.json      │                         │
          │  writes cell_p90_latency        │                         │
          └──────────────┬─────────────────┘                         │
                         │                                            │
                         └──── OutcomeScorer.update(outcome) ─────▶  │
                               (in-memory state refresh)              │
                                                                      │
          ┌───────────────────────────────────┐                      │
          │   Phoenix (Arize)                  │                      │
          │   via existing tailer.ts           │                      │
          │   write-only observation store     │                      │
          │   (not on policy read path)        │                      │
          └───────────────────────────────────┘                      │
                                                                      │
          Outcome-poller-state.json                                   │
          outcome-state.json        ◀────────────────────────────────┘
          outcome_signals (jsonl or sqlite — data peer decision)
          cell_p90_latency (same store, separate table/file)
```

---

## Components

### SignalExtractor

On run completion, reads the run's `.jsonl` and extracts immediately-available signals (tests_passed, task_complete_nonempty, timed_out, partial_exit, latency_ms, total_tokens, cost_usd estimate). Model name joined via `resolveTokensCached` (same adapter pattern as Phoenix tailer — model name is NOT in event stream). Called by `tailer.ts:processFile` alongside span export, writing to `SignalStore.append()` with `arrivalDelayMs = 0`.

```typescript
// src/observability/signal-extractor.ts
export interface PartialOutcome {
  runId: string
  taskType: string            // from run:created payload.intent; "unknown" if absent
  agentName: string
  modelId: string | null      // from resolveTokensCached
  latencyMs: number
  totalTokens: number
  costUsdEstimate: number | null
  testsPassed: boolean | null
  taskCompleteNonempty: boolean
  timedOut: boolean
  partialExit: boolean
  branchName: string | null
  selectionSource: 'thompson' | 'epsilon_random' | 'forced_exposure' | null
}

export async function extractSignals(runId: string, events: ChanakayaEvent[]): Promise<PartialOutcome>
```

### OutcomeJoiner

Background poller for deferred signals: `outcome.pr_merged` via `gh pr list --state merged --head <branch>` (polled at +5m, +30m, +2h, then every 30m until 48h TTL), and `eval.judge_score` via LLM-as-judge. Manages `~/.chanakya/outcome-poller-state.json`.

```typescript
export interface JoinerOptions {
  pollIntervalMs: number     // default: 30 * 60 * 1000
  ttlMs: number              // default: 48h; record as 0 after
  judgeEnabled: boolean
  judgeAgent: string | null
  judgeModel: string | null
  judgeSampleRate: number    // 0.20
}

export function startOutcomePoller(opts: JoinerOptions): () => void
```

**PR merge authority:** branch present + merged → `pr_merged = 1`. 48h elapsed → `pr_merged = 0`. Branch absent → `pr_merged = null` (missing, not failure).

**Judge gating:** run when hard signals ambiguous (pr_merged + tests_passed both null), sampled 20% when hard signals present. Never on runs with 0 tool calls or timed-out-with-empty-summary.

### OutcomeAggregator

Reads `outcome_signals`, applies AI peer's binary reward formula, calls `OutcomeScorer.update(outcome)`. Recomputes `cell_p90_latency`. Triggered on signal arrival for runs with sufficient signals to compute reward (pr_merged settled OR timeout elapsed).

```typescript
export interface AggregatorOptions {
  signalStorePath: string
  statePath: string                // ~/.chanakya/outcome-state.json
  latencyTablePath: string         // ~/.chanakya/cell-p90-latency.json
}

export async function runAggregation(opts: AggregatorOptions): Promise<{
  cellsUpdated: number
  runsProcessed: number
}>
```

Reward formula from AI peer:
- `r = 1`: `pr_merged=1` OR (`tests_passed=1` AND `task_complete_nonempty=1`) OR (`judge_score>=0.7` AND `task_complete_nonempty=1`)
- `r = 0`: `timed_out` OR `partial_exit` OR `task_complete_nonempty=0` OR `judge_score<0.4`
- `r = null`: otherwise (drop)

### OutcomeScorer

AI peer's `ParamScorer` integrated into `SCORERS`. State in-memory (loaded from `~/.chanakya/outcome-state.json` at startup). `score()` sync, `update()` async.

```typescript
// Registered in src/agents/scorers/registry.ts
export const SCORERS: ParamScorer[] = [
  availabilityScorer,   // hard filter
  quotaScorer,          // hard filter
  effortScorer,
  benchScorer,
  priorityScorer,
  outcomeScorer,        // Phase 35; weight from config.scorers.outcome.weight, default 1.5
]
```

Cold-start: `outcome-state.json` absent → `score()` returns `null` → excluded from weighted sum → Phase 34 behavior unchanged.

### SignalStore

Append-only store for `outcome_signals` + `cell_p90_latency`. Implementation by Data Engineer peer.

```typescript
export interface SignalRow {
  runId: string
  taskType: string
  agentName: string
  modelId: string | null
  signalName: string
  signalValue: number
  collectedAtMs: number
  arrivalDelayMs: number
  selectionSource: string | null
}

export interface SignalStore {
  append(row: SignalRow): Promise<void>
  getSignalsForRun(runId: string): Promise<SignalRow[]>
  getLatencyTable(): Promise<CellLatencyRow[]>
}
```

### PolicyController

Shadow/split/full mode flag + kill switch. Config-read in `selectModel` before calling `OutcomeScorer.score()`. Not a new file.

Config keys:
- `config.learning.mode: 'shadow' | 'split' | 'full'`
- `config.learning.outcomeWeight: number`
- `config.learning.killSwitch: boolean`

---

## Data Flow

**Step 1:** Agent writes events to `.chanakya/events/<runId>.jsonl`. `run:created` carries `intent`, `branch`, and NEW `selectionSource` field.

**Step 2:** `tailer.ts::processFile` calls `buildRunSpan` + `exportSpanTree` (existing). Unchanged.

**Step 3:** `processFile` calls `extractSignals(runId, events)` after span export. Writes immediate signals to `SignalStore` with `arrivalDelayMs = 0`.

**Step 4:** `OutcomeJoiner` polls (30m loop) for deferred signals. PR-merge via `gh pr list`. Judge via `selectModel({intent: "reviewing", effort: "low"})` with constraint that judge model ≠ run model.

**Step 5:** `OutcomeAggregator` triggered on new signal arrival for runs with sufficient state. Computes reward, calls `OutcomeScorer.update(outcome)`. Recomputes `cell_p90_latency` for updated cell.

**Step 6:** Next `selectModel` call reads in-memory state. `outcomeScorer.score()` draws Thompson sample — synchronous, no I/O.

---

## Trace Read-Back: Option (C) — `.chanakya/events/*.jsonl` directly

- **(A) Phoenix GraphQL:** hard coupling to Phoenix uptime; local runs should not require running Phoenix to learn.
- **(B) Dual-write:** adds divergence surface; right eventual architecture but not required in Phase 35.
- **(C) Local JSONL:** canonical source, zero Phoenix dependency, tailer already parses. **Selected.** SQLite compaction upgrade path in SignalStore covers Phase 36+ query growth.

---

## Policy Injection Points

**1. `selectModel` in `src/agents/select.ts`** — correct hook. `_selectAgent`/`_makeAgent` are construction helpers. Register `outcomeScorer` in `scorers/registry.ts`. Preload state at process start via `loadOutcomeScorer()`. Score call is sync (AI peer mandate).

**2. Model selection within agent** — not separate. `selectModel` returns combined `{agent, model}` decision. `OutcomeScorer` cell key is `(taskType, agentName, modelId)` — model dimension inside combined selection.

**3. Skill activation** — no runtime selector today; skills loaded at session boot. **Out of scope for Phase 35.** If per-session skill selection becomes requirement, new hook in harness prompt template deferred to Phase 36.

---

## Task-Type Classification

**Inherit `--intent` from caller. Missing → `"unknown"` cell.**

Harness passes `--intent coding` → `run:created.payload.intent = "coding"` → SignalExtractor reads as `taskType`. Signal already present.

Absent intent → `taskType = "unknown"`. First-class cell (AI peer confirmed), not null. Unclassified work accumulates; less segmented.

**LLM intent classifier deferred to Phase 36** (adds call cost to every run). Phase 36 writes `run:classified` event; SignalExtractor prefers that over `run:created.payload.intent`.

---

## Outcome Labeling

### Authority Hierarchy

1. `outcome.pr_merged = 1` — highest. GitHub PR API via `gh pr list`. Join: `runId → run:created.payload.branch`. Null if branch absent (exploration/debug — common, not failure).
2. `outcome.tests_passed = 1` — high when tests exist. `tool_result` with test tool + exit 0. Combined with `task_complete_nonempty`.
3. `outcome.task_complete_nonempty` — weak tiebreaker. `task_complete.payload.summary.length > 0`.
4. `eval.judge_score >= 0.7` — async, sampled. LLM-as-judge per AI peer rubric. Lowest weight until calibration proves reliability.

### Joiner Design

Distinct from Aggregator: joiner collects raw signals; aggregator computes rewards. Restartable independently.

**Join key:** `runId → branchName`. Sources: (a) `run:created.payload.branch`; (b) `state:merged.payload.branch`. Neither → `branchName = null` → PR polling skipped.

**Idempotency:** `OutcomeScorer.update()` idempotent on `runId` per AI peer spec. Joiner can replay without double-counting.

---

## Conflicts with AI Engineer Peer Design

### CRITICAL: Decision cache invalidation

`selectModel` in `src/agents/select.ts` caches decisions 24h keyed on `(intent, effort, agents, benchVersion)`. Cache key does NOT include outcome state version. First `selectModel` call after `OutcomeScorer.update()` caches new Thompson sample; subsequent calls within 24h return frozen decision. **Thompson sampling's exploration benefit fully nullified by cache.**

**Resolution:** Add `outcomeStateVersion` (monotonic counter persisted in `outcome-state.json`, bumped per `update()`) to decision cache key. Invalidates cache on every learning update.

Alternative (simpler, rejected): disable decision cache when `scorers.outcome.enabled`. Eliminates 24h amortization benefit. `outcomeStateVersion` approach preserves caching for stable contexts while correctly invalidating on learning.

**Must ship before Phase 35 enables outcomeScorer.** Combined system without this fix silently suppresses exploration 24h at a time — Thompson sampler behaves like greedy deterministic picker.

### `score()` sync mandate vs. state freshness

AI peer specified `score()` sync → `OutcomeScorer` preloads all state at startup. If `update()` happens in different process (aggregator as background cron), in-memory state in selection process stale until next process start.

**Resolution:** Aggregator called in-process (triggered by tailer after span export), not separate cron. Multi-process deployments (future): file-watch on `outcome-state.json` triggers `OutcomeScorer.reload()`.

### `score()` returns Thompson sample — non-deterministic by design

Phase 34 `scoreModel` pure; same inputs → same output. `OutcomeScorer.score()` draws from Beta — same inputs → different outputs. Intentional (exploration). Tests asserting deterministic `scoreModel` output must be updated — mock sampler or seed RNG.

### `selectionSource` field

Requires knowing whether run selected by thompson / epsilon_random / forced_exposure. Created by `selectModel` at selection time. Must be written to `run:created.payload.selectionSource`. One-field event schema addition.

---

## Open Questions for Data Engineer Peer

1. **`outcome_signals` store format.** Proposed JSONL append + periodic SQLite compaction. 100 runs/day × 5-8 signals = ~800 rows/day, 90 days = ~72K rows / ~7MB — JSONL fine. At 1000 runs/day, SQLite necessary. Threshold for migration — automatic or manual?

2. **`cell_p90_latency` recomputation cadence.** Per `SignalStore.append()`? 30-min schedule? On `chanakya bench fetch`? Aggregator calls after each batch — sufficient for constraint filter?

3. **`outcome-poller-state.json` location.** `~/.chanakya/outcome-poller-state.json`, same dir as `outcome-state.json`, gitignored — confirm.

4. **Branch name absent for many runs.** Exploration, test runs, debug sessions have no branch. Never resolve `pr_merged`. Do they contribute via `tests_passed` + `task_complete_nonempty` + `judge_score`, or aggregator skips entirely?

5. **Model ID null from adapter.** `resolveTokensCached` may return null (partial run, adapter unavailable). Row has `model_id = null`. Aggregator skips or buckets under synthetic `"unknown"` model?

6. **PR-merge poller auth.** `gh pr list` requires `GH_TOKEN`/active `gh` auth. No auth → silent no-signals. Warn + fallback, or gate by `learning.prMergePolling.enabled` flag?

7. **Judge process failure.** `selectModel({intent: "reviewing"})` throws (quota, no reviewer) → judge score never written. Run stays ambiguous indefinitely. Retry policy? TTL after which run declared ambiguous?

---

## Failure Modes + Operator Controls

| Failure mode | Mitigation |
|---|---|
| Bad OutcomeScorer poisons cell state | Shadow mode; kill switch; `chanakya stats reset --cell <key>` |
| Decision cache freezes exploration (critical) | Add `outcomeStateVersion` to cache key; fallback = `config.decisionCache.enabled = false` |
| Outcome poller diverges (bad branch, missing auth) | Reward falls through to `tests_passed` + `task_complete_nonempty` + `judge_score`; structured warnings visible via `chanakya observe status` |
| Judge calibration drift | Compare `judge_score >= 0.7` vs `pr_merged = 1` on same runs; `chanakya stats calibrate`; low-trust weight until 50+ paired obs |
| `outcome-state.json` corruption | Atomic write (tmp + rename); loader falls back to cold-start with warning |

**Operator overrides:**
- `config.learning.killSwitch = true` → OutcomeScorer excluded
- `config.learning.mode = 'shadow'` → scores logged, not used
- `chanakya run --agent X --model Y` → bypass selectModel (existing)
- `chanakya stats reset --cell <key>` → reset cell to prior
- `chanakya decisions clear` → force re-selection
- `config.learning.prMergePolling.enabled = false` → stop polling

---

## Phases of Rollout

### Phase 35a: Shadow Mode

`OutcomeScorer` registered with `weight = 0` (or `mode = 'shadow'`). All signal collection running; scores logged as `shadow.outcome_score`; Phase 34 makes decisions.

**Exit:** 30+ runs with settled outcomes across 3+ cells. Wilson CI lower bound > 0 on at least one cell. Judge calibration (if enabled) shows reasonable agreement with `pr_merged`.

### Phase 35b: Split Mode

`mode = 'split'`, `outcomeWeight = 0.5` (half bench weight). OutcomeScorer in weighted sum with reduced weight. `selectionSource` recorded on every run.

**Exit:** 100+ settled runs. No cell with > 5 observations and win rate drop > 0.2 below prior (drift alert). `shadow.outcome_score` agrees with actual decisions on top-1 pick > 70% of time.

### Phase 35c: Full Mode

`mode = 'full'`, `outcomeWeight = 1.5`. Forced exploration `ε = 0.05`. Decision cache correctly keyed with `outcomeStateVersion`. Thompson sampling primary.

Ongoing: `chanakya stats show`, drift alerts, kill switch.

---

## Out of Scope

- Skill selection hook at runtime
- LLM intent classifier
- Off-policy credit (inverse propensity scoring)
- Multi-task run granularity (reward per CHAIN span)
- GUI / dashboard (CLI only)
- Non-local signal stores (team-shared)
- Automatic scorer weight tuning

---

**Files to touch:**
- `src/agents/select.ts` — `selectModel` cache key adds `outcomeStateVersion`; register `outcomeScorer`; shadow-mode log
- `src/agents/scorers/registry.ts` — add `outcomeScorer` entry
- `src/observability/phoenix/tailer.ts` — `processFile` calls `SignalExtractor` after `exportSpanTree`
- `src/observability/phoenix/eventToSpan.ts` — `run:created` payload adds `selectionSource` field
- NEW: `src/observability/signal-extractor.ts`
- NEW: `src/observability/outcome-joiner.ts`
- NEW: `src/observability/outcome-aggregator.ts`
- NEW: `src/observability/signal-store.ts`
- NEW: `src/agents/scorers/outcome.ts`
