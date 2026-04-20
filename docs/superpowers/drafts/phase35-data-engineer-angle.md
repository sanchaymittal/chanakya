# Phase 35 — Signal Pipeline

**Status:** design (rev 1)
**Date:** 2026-04-20
**Author angle:** data pipeline and storage
**Extends:** Phase 34 (Model Decision Tree), Phase 35 AI-Engineer angle (scoring math)
**Peers:** Architecture peer (policy layer wiring), AI Engineer peer (OutcomeScorer math + table contracts)

---

## Data flow diagram

```
┌─────────────────────────────────────────────────────────────────┐
│ Run execution                                                   │
│                                                                 │
│  chanakya run                                                   │
│  └─ Session.append()  ──── append-only ──→ .chanakya/events/   │
│                                             <runId>.jsonl       │
└─────────────────────────────────────────────────────────────────┘
                              │
                              │ post-run hook (on run_complete event)
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ Signal Extractor (src/signals/extractor.ts)                     │
│                                                                 │
│  - reads <runId>.jsonl                                          │
│  - emits one row per signal per run → outcome_signals.jsonl     │
│  - idempotency key: (run_id, signal_name)                       │
│  - also derives latency_ms, cost_usd (best-effort)              │
└─────────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┴───────────────┐
              │                               │
              ▼                               ▼
┌──────────────────────┐        ┌──────────────────────────────────┐
│ outcome_signals.jsonl│        │ PR-merged poller                 │
│ (~/.chanakya/)       │        │ (src/signals/pr-poller.ts)       │
│                      │        │                                  │
│ append + upsert      │        │ reads runs with branch attr      │
│ dedup on             │        │ runs gh pr list every 30min      │
│ (run_id,signal_name) │        │ upserts outcome.pr_merged rows   │
│                      │        │ 48h TTL, outcome-poller-state.   │
│                      │        │ json tracks last-poll timestamps │
└──────────────────────┘        └──────────────────────────────────┘
              │
              ▼
┌─────────────────────────────────────────────────────────────────┐
│ Aggregator (src/signals/aggregator.ts)                          │
│                                                                 │
│  - reads all outcome_signals.jsonl rows                         │
│  - computes p90 latency + cost per (agent, model) cell          │
│  - atomic-rename write → cell_p90_latency.json                  │
│  - triggered: after extractor writes + after poller upserts     │
└─────────────────────────────────────────────────────────────────┘
              │
              ▼
┌─────────────────────────────────────────────────────────────────┐
│ ~/.chanakya/outcome-state.json  (OWNED BY AI PEER / OutcomeScorer)│
│                                                                 │
│  OutcomeScorer.update(RunOutcome) reads outcome_signals.jsonl   │
│  on startup to rehydrate α_c, β_c per cell                      │
│  One-way read dependency: pipeline writes, scorer reads         │
└─────────────────────────────────────────────────────────────────┘
```

Phoenix receives the same JSONL events via `tailer.ts` but is a downstream observer, not a signal source. The pipeline reads nothing from Phoenix.

---

## Source of truth

**Primary source: `.chanakya/events/<runId>.jsonl` files.**

| Source | Latency | Offline? | Concurrent write safety | Notes |
|---|---|---|---|---|
| Phoenix (GraphQL/REST) | +30–120s round-trip | No | Read-only, no writes needed | Downstream of JSONL; circular dependency; dies when Phoenix down |
| JSONL files | Sub-second | Yes | Append-only; each run has its own file | Project idiom; upstream of Phoenix; usage.ts reads same pattern |
| SQLite ToolAdapter | Sub-second | Yes | Removed in Phase 33 (usage.ts `// Removed` comment) | Reintroduction rejected |

JSONL is upstream, always present, works offline, is already project's primary data store. **Selected.**

**Signal completeness caveat.** Real event files show many runs with only `task_complete` or `agent_started` — no `run:created`, no intent. `agent_name` and `model_id` will be null for these. `task_type` defaults to `"unknown"` as first-class cell. Extractor must not crash on missing fields; emits what is present and leaves the rest null.

---

## Extraction job

### Trigger

Post-run hook fires when `run_complete` event is written. `session.ts` `Session.append()` is called synchronously per event. Extraction hook attaches at `run_complete` write via new exported `extractSignalsForRun(runId: string)` called by run coordinator immediately after appending `run_complete`. No separate daemon for hot path — direct function call.

For historical/backfill runs, extraction is triggered by `chanakya signals backfill`.

### Output: one row per run per signal type

`(run_id, signal_name)` → upsert semantics.

| Signal | Extracted from | Null condition |
|---|---|---|
| `outcome.task_complete_nonempty` | `task_complete.payload.summary.length > 0` | No `task_complete` event |
| `outcome.timed_out` | `state:timeout` event OR `run_complete` absent after deadline | Always present (false if nothing indicates) |
| `outcome.partial_exit` | `agent_started` present, both `task_complete` + `run_complete` absent | Not partial if both present |
| `outcome.tests_passed` | `tool_result` where `payload.tool` matches `run_tests`/`bash` AND output contains exit 0 | No test tool calls |
| `efficiency.latency_ms` | `last_ts - first_ts` ms | Single-event runs |
| `efficiency.total_tokens` | `llm.token_count.total` from Gemini/Claude adapter (same as `tailer.ts:resolveTokens`) | Gemini MCP returns 0 per memory; treat as null |
| `efficiency.cost_usd` | `total_tokens × price_per_token` from bench-cache providers; falls back to usage.ts constants | Null if total_tokens null |
| `context.task_type` | `run:created.payload.intent`; else `"unknown"` | Always emitted |
| `context.effort` | `run:created.payload.effort` | Frequently absent; null valid |

`eval.judge_score` and `eval.zeroeval_normalized` NOT extracted here. Judge written independently by judge process. ZeroEval read directly from bench-cache by `OutcomeScorer` at score time.

### Idempotency

Dedup key `(run_id, signal_name)`. Upsert: same row overwrites. Re-running extraction safe — deterministic signals produce same result. Only `outcome.pr_merged` legitimately changes (null → 0 → 1), owned by poller.

---

## Outcome joiner

### Pending runs storage

`~/.chanakya/outcome-poller-state.json`:

```json
{
  "<runId>": {
    "branch": "feat/p35-signal-pipeline",
    "runEndedMs": 1745000000000,
    "lastPolledMs": 1745001800000,
    "pollCount": 2,
    "resolved": false,
    "timedOutAtMs": null
  }
}
```

Poller's exclusive write target. Extractor populates on `run_complete` if `branch` attribute present in `run:created` or any event payload. No branch → not added (no PR can exist).

### Poller cadence

Two triggers:
1. `chanakya signals watch` (foreground daemon)
2. `chanakya signals watch --install-cron` (launchd plist / cron entry)

Per-run check: `gh pr list --state merged --head <branch> --json number,mergedAt --limit 1`

Exponential schedule: `T+0` (extractor entry, no check), `T+5m`, `T+30m`, `T+2h`, then every 2h until TTL.

### Timeout policy

48h from run end → writes `outcome.pr_merged = 0`, marks `timedOutAtMs`. Run exits queue.

### Late-arriving updates

`outcome.pr_merged` mutable until reaches `1` or TTL. Poller upserts on each check. Once `1`, no further polling.

`cell_p90_latency` re-runs on every new signal write. Beta distribution state in `outcome-state.json` (AI peer-owned) updated via `OutcomeScorer.update()` — run coordinator calls on `run_complete` with deterministic signals; poller must also call `update()` when `pr_merged` resolves. Direct in-process call when `signals watch` running; deferred to next scorer load if poller runs as cron.

---

## Storage backend: JSONL + atomic-snapshot JSON

**Rationale:** 100 runs/day × 10 signals × 200B × 90d ≈ 18MB for `outcome_signals`. `cell_p90_latency` at most 4 agents × 10 models = 40 rows. Project idiom is JSON-in-files (bench-cache.json, decision-cache.json, outcome-state.json, aliases.json). `usage.ts` already abandoned SQLite. DuckDB adds binary dep with no justification at 18MB. SQLite WAL was removed; reintroduction needs stronger justification.

**Concurrency:** poller writes `outcome.pr_merged` while extractor may write new run. Handled by advisory lock (Node `fs.open` exclusive flag on `<file>.lock` sidecar). Lock held per-batch, typically <5ms.

### Schema

**`outcome_signals.jsonl`** @ `~/.chanakya/outcome-signals.jsonl`

```typescript
interface OutcomeSignalRow {
  run_id: string
  task_type: string           // "unknown" when absent, never null
  agent_name: string | null   // null for legacy runs
  model_id: string | null     // null when adapter returns no model
  signal_name: string
  signal_value: number
  collected_at_ms: number
  arrival_delay_ms: number
  selection_source: 'thompson' | 'epsilon_random' | 'forced_exposure' | null
}
```

Upsert on `(run_id, signal_name)`: in-memory index `Map<string, number>` (key → line offset) + overwrite specific line. For correctness over performance: tmp file + atomic rename. At 18MB max, full-rewrite-on-upsert acceptable for 30-min poller cadence.

**`cell_p90_latency.json`** @ `~/.chanakya/cell-p90-latency.json`

```typescript
interface CellP90File {
  computed_at_ms: number
  cells: CellP90Row[]
}

interface CellP90Row {
  agent_name: string
  model_id: string
  p90_latency_ms: number
  p90_cost_usd: number
  sample_count: number
  computed_at_ms: number
}
```

Atomic-rename on every update.

**No B-tree indexes** — linear JSONL scan. 18MB, ~9000 rows → <200ms Node scan. Bounded by 90-day rotation.

**Write patterns:** Extractor batched append per run. Poller single-row upsert. Aggregator full rewrite of `cell_p90_latency.json`.

**Scorer queries:** `OutcomeScorer` does NOT read `outcome_signals.jsonl` at score time (reads `outcome-state.json` in-memory). Only reads on startup rehydration: full scan, ~500ms one-time. `cell_p90_latency.json` read sync by constraint filter in `select.ts` — small, `JSON.parse(fs.readFileSync)` acceptable.

---

## Backfill

```
chanakya signals backfill [--since <days>d] [--dry-run] [--concurrency <n>]
```

Algorithm:
1. Enumerate `<runId>.jsonl` in `.chanakya/events/`
2. For each file, check if `outcome_signals.jsonl` has complete rows for that `run_id`. If so, skip.
3. `extractSignalsForRun(runId)` parallel batches (default 8)
4. Runs with `branch` attr → add to `outcome-poller-state.json` if not present
5. Run aggregator to rebuild `cell_p90_latency.json`
6. Print summary: N runs, M rows, K queue-added

**Duration:** 100 files × ~50ms (adapter I/O) / 8 concurrency ≈ 700ms. 1000 runs ≈ 7s.

**Graceful degradation:** runs older than 48h without branch → `pr_merged = 0` immediately. `--since 90d` scopes. No retroactive judge scores.

---

## Freshness

**Chosen: write-through on run_complete + periodic poller, scorer reads pre-built snapshot.**

Key constraint: `OutcomeScorer.score()` sync, reads `outcome-state.json` owned by scorer. Pipeline doesn't need sub-second write-to-read for scorer. Scorer loads `outcome-state.json` at startup, updates via `OutcomeScorer.update(RunOutcome)`. Pipeline's writes to `outcome_signals.jsonl` consumed by scorer only at rehydration (startup) or direct `update()`.

Answer: how quickly is `update()` called after signal write? Run coordinator calls `update()` sync after `extractSignalsForRun()` on `run_complete`. Sub-second for deterministic signals. Poller calls `update()` when resolving PR-merge — up to 5min after run end for first poll.

`cell_p90_latency.json` recomputed on every aggregator invocation (after each extraction batch, after each poller batch) — fresh within seconds.

**No interval-based refresh.** Extraction is event-driven. Only scheduled: PR poller (30min).

**Consistency:** scorer caches in-memory, writes on `update()`. Concurrent `selectModel()` see consistent snapshot. "Two selections racing to update same cell" benign: `update()` is simple increment on α/β. Scorer owned by run coordinator process (single-writer). Cross-process concurrency not a concern at current deployment.

---

## CLI surface

### `chanakya signals backfill`

```
Options:
  --since <days>d     Only N days of history
  --dry-run           Print, write nothing
  --concurrency <n>   Parallel workers (default 8)
  --json              JSON output

Exit: 0 success, 1 fatal

Output:
  Signal backfill complete
  Runs processed:     142
  Runs skipped:        31  (already complete)
  Signal rows written: 1,180
  PR poller queue:      38  runs added
  Elapsed: 4.2s
```

### `chanakya signals top`

```
Options:
  --task-type <t>    Required
  --since <days>d    Default 90d
  --json             Raw JSON
  --limit <n>        Default 10

Output:
  Signal summary  task_type=coding  last 90d
  agent          model              wins  runs  win_rate  p90_lat_ms  est_cost
  gemini-cli     gemini-3-flash      14    19    73.7%      8,412      $0.03
  antigravity    claude-sonnet-4-6    9    12    75.0%     12,240      $0.11
  gemini-cli     gemini-3-lite         3     8    37.5%      4,100      $0.01
```

### `chanakya signals watch`

Foreground daemon: processes poller queue on start, polls every 30min, file-watches `.chanakya/events/` for new JSONL.

```
Options:
  --install-cron     Write launchd/cron entry; prints + confirms
  --verbose          Log each poll + file event to stderr
```

### `chanakya signals status`

```
Output:
  Signal pipeline status  2026-04-20 14:32
  outcome_signals.jsonl    1,847 rows  (last write: 2m ago)
  cell_p90_latency.json      40 cells  (computed: 2m ago)
  outcome-poller-state.json  14 pending  (8 stale > 24h)
  Poller: not running (chanakya signals watch to start)
```

---

## Interface to architecture peer

```typescript
// src/signals/store.ts

/** Read pre-aggregated p90 cell table. Null if file absent (cold start). */
export function readCellP90Table(): CellP90Row[] | null

/** Read all outcome signals for a run. Used by OutcomeScorer.update() path. */
export function readSignalsForRun(runId: string): OutcomeSignalRow[]

/** Write signals for completed run. Idempotent on (run_id, signal_name). Called by run coordinator on run_complete. */
export async function writeRunSignals(rows: OutcomeSignalRow[]): Promise<void>

/** Upsert single row. Used by PR poller on outcome resolution. Idempotent. */
export async function upsertSignal(row: OutcomeSignalRow): Promise<void>
```

Architecture peer wires `readCellP90Table()` into constraint-filter in `select.ts` before Thompson sampling. Sync, reads pre-built JSON — no async overhead.

---

## Interface to AI peer

**Confirmed: exactly the two tables + one backfill job from AI peer's spec. No schema deviations.**

Table 1 `outcome_signals` — column match with AI peer spec. `agent_name` and `model_id` are **nullable** (legacy runs often lack `agent_started`). AI peer's `CellState` treats `agentName` as required string. Pipeline emits null — peer should confirm whether `"unknown"` is appropriate string alternative for consistency with `task_type`.

Table 2 `cell_p90_latency` — exact match, delivered as `cell_p90_latency.json` via `readCellP90Table()`.

Backfill job `pr_merged_poller` — confirmed. `src/signals/pr-poller.ts`. `gh pr list --state merged --head <branch>`, 30-min cadence, 48h TTL.

---

## Capacity + cost

| Component | Daily | 90-day | Growth |
|---|---|---|---|
| `outcome_signals.jsonl` | ~200KB | ~18MB | Linear, capped by 90d rotation |
| `cell_p90_latency.json` | ~4KB | ~4KB (overwritten) | Bounded by registry size |
| `outcome-poller-state.json` | ~300B × 14 pending | ~4KB steady | Bounded; resolved pruned after TTL |
| `~/.chanakya/judgments/` (AI peer) | ~500B × 25 samples | ~1.4MB | Linear |

**90-day retention:** `writeRunSignals()` checks for rows older than 90d on every batch. Rotation guarded by `lastRotatedAt` in `~/.chanakya/signals-meta.json` (max 1x/day). Stays bounded at ~18MB.

**Total steady-state: under 25MB.**

**Compute:** extractor + aggregator pure Node, no API. Poller: one `gh pr list` per pending run per 30min. 14 pending × 2/hr = 28 calls/hr. Negligible.

---

## Conflicts / composition notes with AI peer

1. **Nullable `agent_name` / `model_id`.** Real runs have JSONL without `agent_started`. AI peer's `CellState` shows non-nullable. Pipeline emits null. Peer should confirm: scorer drops null-agent rows, OR bins into `"unknown"` cell. Pipeline accommodates either with 1-line change.

2. **`eval.judge_score` write path.** AI peer: judge process writes `~/.chanakya/judgments/<runId>.json` + emits `judgment_complete` event. Pipeline does NOT own judge. But pipeline ingests `eval.judge_score` into `outcome_signals` when arrives. Judge process should call `upsertSignal()` from `src/signals/store.ts` after writing judgment file — cleaner than pipeline watching `~/.chanakya/judgments/`.

3. **`selection_source` on `RunOutcome`.** Null for all historical runs (pre-Phase 35). Pipeline emits null. Scorer must treat null as `'thompson'` for back-compat, or filter out of off-policy calculations.

4. **Poller calling `OutcomeScorer.update()`.** Poller resolves `outcome.pr_merged` after run. Reward computation requires `pr_merged` passed to `update()`. If `signals watch` in-process with scorer → direct call. If poller runs as cron with no scorer in memory → update deferred until next `loadOutcomeScorer()`. Acceptable: run coordinator calls `loadOutcomeScorer()` at startup replaying all `outcome_signals.jsonl` rows not in `outcome-state.json`. **AI peer should confirm `loadOutcomeScorer()` includes rehydration from `outcome_signals.jsonl`.**

5. **No conflict on schema.** Tables delivered as specified. Only nullable extension.

---

## Open questions

1. **`agent_name = null` vs `"unknown"`.** Scorer expect non-null cell key?

2. **Judge upsert hand-off.** Judge calls `upsertSignal()` directly, OR pipeline watches `~/.chanakya/judgments/`? Direct-call = code dep from judge module into `src/signals/store.ts`. File-watch = looser coupling + watcher overhead.

3. **`selection_source` backward fill.** Default `"thompson"` for historical runs (reasonable — no forced-exploration pre-Phase 35), or leave null?

4. **Scorer rehydration.** `loadOutcomeScorer()` replays `outcome_signals.jsonl`, OR loads `outcome-state.json` exclusively treating JSONL as log-of-record only? Matters when `outcome-state.json` deleted/corrupt.

5. **Poller cron vs daemon.** 30-min cron staleness acceptable for Thompson quality, OR run coordinator always triggers poller flush on session start?
