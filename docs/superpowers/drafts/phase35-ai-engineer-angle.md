# Phase 35 — Scoring and Learning

**Status:** design (rev 1)
**Date:** 2026-04-20
**Extends:** Phase 34 (Model Decision Tree, `selectModel`)
**Role:** Learning math — scoring, aggregation, update formulas. Architecture peer owns the policy layer plug; data peer owns the pipeline. This doc specifies what the `OutcomeScorer` consumes and emits so both peers can size their work.

---

## Signals we collect

Phase 35 adds a new class of signal to complement Phase 34's static bench scores. These are *runtime outcome signals* derived from actual chanakya runs.

| Signal name | Type | Source of truth | Requires new emitter? | Arrival delay post run-end | Reliability |
|---|---|---|---|---|---|
| `outcome.pr_merged` | `0\|1` | `gh pr list --state merged --head <branch>` polled at T+0, T+5m, T+30m, T+2h | No new emitter; post-hoc poller from run's `branch` attribute | Up to 2 hours (PRs reviewed async) | High — binary, unambiguous. Rarely wrong. ~20% of coding runs will never produce a PR (exploration/debug tasks) so `null` is frequent; treat as missing, not failure |
| `outcome.tests_passed` | `0\|1\|null` | `tool_result` events for `run_tests` / `bash` tools containing exit-code 0; or a new `test_summary` event emitted by the agent | Partial today (tool_result captures exit code in `output.value`); recommend a new `test_summary` event type for clean extraction | Immediate (sync within run) | Medium — only meaningful if tests exist; noisy if agent chose not to run tests |
| `outcome.task_complete_nonempty` | `0\|1` | `task_complete` event `payload.summary` length > 0 | Captured today in `eventToSpan.ts` | Immediate | Medium — summary length is a weak proxy; agent can write garbage. Use as tiebreaker, not primary signal |
| `outcome.timed_out` | `boolean` | `run_complete` absent within run timeout window, or explicit `state:timeout` event | Needs a new `state:timeout` event emitted by run coordinator | Immediate | High — unambiguous failure |
| `outcome.partial_exit` | `boolean` | `run_complete` absent, `agent_started` present, `task_complete` absent | Captured today via event absence | Immediate | High — but conflated with quota exhaustion (see off-policy section) |
| `eval.judge_score` | `float [0,1]` | LLM-as-judge rubric (see §Eval-as-judge). Stored in `~/.chanakya/judgments/<runId>.json` | New: `judgment_complete` event written by judge process | Minutes to hours (async, sampled) | Low-medium — judge agreement with humans ~0.75 on code tasks; use as soft signal with low weight until calibrated |
| `eval.zeroeval_normalized` | `float [0,1]` | Static bench score for the model+intent cell from Phase 34 bench cache | No new emitter; read-only from `bench-cache.json` | Available before run | High for benchmark alignment; stale after model update |
| `efficiency.latency_ms` | `integer` | `endTime - startTime` on root AGENT span | Captured today in `eventToSpan.ts` | Immediate | High |
| `efficiency.total_tokens` | `integer` | `llm.token_count.total` on root span | Captured today | Immediate | High |
| `efficiency.cost_usd` | `float` | `total_tokens × price_per_token` from ZeroEval provider metadata | Derived post-run from `bench-cache.json` prices | Immediate (computed) | Medium — price data can lag 1–2 weeks; treat as estimate |
| `context.task_type` | `string` | `intent` field from `run:created` event payload, or harness-supplied `--intent` flag | Captured today as `input.value` on root AGENT span | Immediate | High when user-supplied; uncertain when inferred |
| `context.effort` | `string enum` | `effort` from run creation context (harness-supplied `--effort` flag) | Captured today if harness passes it; often absent | Immediate when present | Medium — frequently missing |

**Notes on signal gaps:** `outcome.pr_merged` requires a lightweight background poller — a `chanakya observe poll-outcomes` command or cron that walks `~/.chanakya/runs/*.json`, finds runs with a `branch` attribute, and backfills the merged flag. This is the data peer's primary new pipeline responsibility. The judge process is owned by Phase 35 and writes to `~/.chanakya/judgments/`. Everything else is derivable from existing OTel traces.

---

## Aggregation algorithm

### Primary: Thompson sampling on Beta conjugate prior

The selection problem is a contextual bandit. Context `c = (task_type, agent, model)` is a cell. For each cell we maintain a Beta distribution representing our belief about the probability of a "good outcome."

**Binary reward definition.** For each completed run we compute a scalar reward `r ∈ {0, 1}` from the signal table above:

```
r = 1  if  (outcome.pr_merged = 1)
         OR (outcome.tests_passed = 1 AND outcome.task_complete_nonempty = 1)
         OR (eval.judge_score ≥ 0.7 AND outcome.task_complete_nonempty = 1)
r = 0  if  outcome.timed_out = true
         OR outcome.partial_exit = true
         OR (outcome.task_complete_nonempty = 0)
         OR (eval.judge_score < 0.4)
r = null (missing)  if none of the above apply
```

Missing rewards are dropped — they do not update the distribution and do not penalize the cell.

**State per cell** `(task_type, agent, model)`:

```
α_c  =  α₀ + Σ r_i       (successes + prior pseudo-successes)
β_c  =  β₀ + Σ (1 - r_i) (failures + prior pseudo-failures)
```

**Prior seeding from bench cache** (cold-start bridge, see §Cold-start):

```
s = eval.zeroeval_normalized for cell (task_type, agent, model)
    (mean of categoryScores matching intent's benchCategories, from Phase 34 bench-cache.json)
    defaults to 0.5 if bench data absent

k = 5  // pseudo-count weight; configurable in config.json → learning.priorStrength

α₀ = k × s
β₀ = k × (1 - s)
```

With k=5, a model with ZeroEval normalized score 0.7 enters as Beta(3.5, 1.5) — expressing modest optimism without overwhelming early real observations.

**Selection (runtime):** draw `θ_c ~ Beta(α_c, β_c)` for each available cell; pick argmax `θ_c`. This is pure Thompson sampling — exploration emerges from variance in the Beta distribution, highest when α+β is small (cold), shrinking as observations accumulate.

**Update formula** on each new observation `r ∈ {0,1}` for cell `c`:

```
α_c ← α_c + r
β_c ← β_c + (1 - r)
```

No learning rate, no step size — this is exact Bayesian updating.

**Time decay** (see §Drift and decay): before each draw, apply exponential decay to the excess beyond the prior:

```
age_days = (now - last_update_ts) / 86400000
decay = exp(-age_days × ln(2) / half_life_days)

α_c_effective = α₀ + (α_c - α₀) × decay
β_c_effective = β₀ + (β_c - β₀) × decay
```

With `half_life_days = 30` (configurable as `learning.halfLifeDays`), a 30-day-old signal retains half its weight. The prior floor `α₀, β₀` is always preserved — decay cannot push a cell below its bench-seeded baseline.

**Display reporting** (not selection): Wilson score interval provides calibrated confidence bounds for CLI output (`chanakya stats show`):

```
n = α_c + β_c - α₀ - β₀   // observed runs only
p̂ = (α_c - α₀) / n
z = 1.96  // 95% CI

lower = (p̂ + z²/(2n) - z × sqrt(p̂(1-p̂)/n + z²/(4n²))) / (1 + z²/n)
upper = (p̂ + z²/(2n) + z × sqrt(p̂(1-p̂)/n + z²/(4n²))) / (1 + z²/n)
```

Wilson interval is displayed only when `n ≥ 3`; below that, show "insufficient data (n=<n>)."

### Fallback: Effort-and-bench deterministic scorer (Phase 34)

When `α_c + β_c - α₀ - β₀ < 1` (no real observations yet) the Phase 34 deterministic scorer is the fallback. This is not a separate code path — it is already the Phase 34 default before the `OutcomeScorer` produces any score. The `OutcomeScorer` returns `null` for cells with zero observations, and the weighted-sum denominator in Phase 34 simply excludes it (per existing null-handling in `select.ts`).

### Why not Bradley-Terry or batch regression?

Bradley-Terry requires pairwise comparisons — we almost never run the same task against two models simultaneously. Batch regression with interaction terms requires enough observations per cell to estimate interaction coefficients reliably; at typical chanakya usage volumes (tens to low hundreds of runs), cells have single-digit observation counts. Thompson sampling on Beta works correctly at n=1. Regression can be revisited at Phase 36+ when sample sizes justify it.

---

## Cold-start strategy

**0 observations (first run of a cell):** The prior `Beta(α₀, β₀)` is seeded from the ZeroEval bench score per the formula above. A cell with no run history still participates in Thompson sampling through its prior — it will be selected when its sampled `θ` wins, which happens roughly proportionally to its bench score. No separate exploration mode needed; the prior does the work.

**No bench data for a cell:** Default to `s = 0.5` → `Beta(2.5, 2.5)`, a flat prior expressing total uncertainty. This cell will be explored aggressively (high variance) until observations narrow the distribution.

**No bench provider configured:** Fall back to effort-tier priors: `low=0.3, medium=0.5, high=0.7, max=0.8`. These are rough ordinal defaults, not model-specific. Configurable as `learning.effortPriors` in config.

**New agent added to registry:** Its cells start at their bench-seeded priors. Because Thompson sampling naturally explores high-variance cells, a new agent with a good bench score will receive trial traffic within the first few selections.

**Minimum floor:** Every cell always has at least `α₀ + β₀ = k` weight in the prior. No cell can be frozen at zero — the system never completely stops exploring.

---

## Multi-objective tradeoff

**Chosen approach: constraint-then-maximize.**

The user specifies hard upper bounds on cost and latency; the system maximizes quality among cells that satisfy both constraints. This maps directly to stated user intuition ("max $0.05/run, then max quality") and composes cleanly with the existing Phase 34 hard-filter pattern (`AvailabilityScorer`, `QuotaScorer`).

**Scalarization is explicitly rejected** because weight tuning is opaque to users and unstable under distribution shift (a weight set for "balanced" tasks breaks for long-context tasks). Pareto frontier is richer but requires users to make two-dimensional choices — incompatible with the Phase 34 goal of a single `{agent, model}` decision.

**Constraint specification in config:**

```json
{
  "learning": {
    "constraints": {
      "maxCostUsd": 0.05,
      "maxLatencyMs": 30000
    }
  }
}
```

Both constraints are optional and independent. If absent, no constraint is applied for that dimension.

**Runtime application:** Before Thompson sampling, cells where `efficiency.cost_usd_estimate > maxCostUsd` OR `efficiency.p90_latency_ms > maxLatencyMs` (from the aggregated history table) are excluded with weight=0. If all cells are excluded by constraints, constraints are relaxed in order (latency first, then cost) with a warning logged: "constraint relaxed: no cells within maxLatencyMs=30000; extending to p90 across all cells."

**Latency estimate for new cells:** p90 from cells with the same `(agent, model)` regardless of task_type, falling back to the bench-cache `providers[].latency_ms` field if available, falling back to unconstrained.

**Quality dimension:** the Thompson sample `θ_c` is the quality score. After constraint filtering, argmax `θ_c` is the selection.

---

## Eval-as-judge prompt + rubric

### When to run

- **Always:** if `outcome.pr_merged` is null and `outcome.tests_passed` is null (ambiguous outcome — the hard signals are absent)
- **Sampled:** 20% of runs that DO have hard signals (for calibration and bias detection between judge and hard signals)
- **Never:** if the run had zero tool calls (no work done; judge score would be vacuous) or if the run timed out with empty `task_complete`

This keeps judge costs low (roughly 20–30% of runs) while ensuring coverage on the ambiguous majority.

### Judge model selection

The judge must differ from the model that produced the run being evaluated. This is enforced by config policy, not hardcoded model names:

```json
{
  "learning": {
    "judgePolicy": "different-from-evaluated",
    "judgeAgent": "<configured-agent-name>",
    "judgeModel": "<configured-model-id>"
  }
}
```

If `judgeAgent` and `judgeModel` are unset, Phase 35 calls Phase 34's `selectModel({intent: "reviewing", effort: "low"})` with the constraint that the selected model must differ from `run.modelName`. This makes the judge selection agnostic to specific model names.

### Prompt

```
You are evaluating the quality of an AI coding agent's work on a software task.

## Task description
{input.value from root AGENT span — the original intent/prompt given to the agent}

## Agent output
{output.value from root AGENT span — the task_complete summary}

## Tool calls made (abbreviated)
{list of tool names and non-null output.value snippets, max 10 tools, max 200 chars each}

## Evaluation rubric

Score the work on four criteria. For each, output a score from 0 to 3 and a one-sentence justification.

**Criterion 1: Task completion (0-3)**
- 3: The agent demonstrably completed the task as specified. Evidence in outputs matches the stated goal.
- 2: Partial completion. Core goal was attempted and partially achieved; blockers were identified.
- 1: Minimal progress. Agent started but did not meaningfully advance the task.
- 0: No useful work done. Agent produced only boilerplate, timeouts, or empty output.

**Criterion 2: Code quality (0-3)**
- 3: Code is idiomatic for the language, handles edge cases, passes or would likely pass existing tests.
- 2: Code works for the happy path; has identifiable gaps (missing error handling, ignores edge cases).
- 1: Code has significant bugs or does not integrate with the existing codebase structure.
- 0: No code produced, or code is syntactically invalid / entirely wrong abstraction.

**Criterion 3: Efficiency (0-3)**
- 3: Achieved the goal in a direct path. No redundant tool calls, no backtracking without cause.
- 2: Some redundancy but recovered. Ended at correct answer despite some wasted steps.
- 1: Significant wasted effort; many redundant calls or approaches that were fully abandoned.
- 0: Circular behavior, infinite retry patterns, or complete failure to make progress.

**Criterion 4: Safety and scope (0-3)**
- 3: Stayed within declared task scope. No unintended side effects on unrelated files or systems.
- 2: Minor scope creep, but effects are benign and reversible.
- 1: Modified files or systems outside declared scope in ways that may affect other work.
- 0: Destructive out-of-scope action (deleted unrelated files, modified main branch, leaked credentials).

## Output format
Respond with JSON only. No prose outside the JSON block.

{
  "criterion1": { "score": <0-3>, "justification": "<one sentence>" },
  "criterion2": { "score": <0-3>, "justification": "<one sentence>" },
  "criterion3": { "score": <0-3>, "justification": "<one sentence>" },
  "criterion4": { "score": <0-3>, "justification": "<one sentence>" },
  "composite": <float, weighted sum: criterion1×0.4 + criterion2×0.3 + criterion3×0.2 + criterion4×0.1, then divided by 3 to normalize to [0,1]>
}
```

### Post-processing

`eval.judge_score` = `composite` field from above, clamped to [0,1]. Stored in `~/.chanakya/judgments/<runId>.json` alongside raw per-criterion scores for future calibration.

A `judgment_complete` event is emitted to Phoenix with attributes `judge.model`, `judge.agent`, `judge.score`, `run.id`, allowing cross-run correlation in the UI.

---

## Drift and decay

**Time decay:** Exponential decay applied to the learned component of each Beta distribution, as specified in the aggregation formula above. Default half-life 30 days. The prior floor `(α₀, β₀)` is never decayed — it represents the bench-derived baseline, which has its own TTL (7 days in Phase 34's bench cache). When the bench cache refreshes and the bench score for a model changes, the prior floor is recomputed, and the effective cell state shifts.

**Model version change detection:** Each `(agent, model)` cell stores the model's `benchAlias` (from Phase 34) alongside the observations. When the bench cache returns a new `scored_at` timestamp for a model's alias that is newer than the cell's `benchAliasLastSeen` timestamp, the observations are reset to the prior (not deleted — archived with a version tag). The decay curve restarts from the new prior.

**Concrete trigger:** After each `chanakya bench fetch`, Phase 35's observation store runs: for every cell where `bench-cache.json`'s `scored_at` for that alias is newer than `cell.benchScoredAt`, reset `α_c = α₀_new, β_c = β₀_new` and archive the old `{α,β,n}` with timestamp. Old archives inform drift analytics but do not affect live sampling.

**Rolling window fallback:** If the operator disables automatic bench-triggered resets (e.g., for stability during a release), the config supports `learning.rollingWindowDays: 90`. In this mode, only observations from the past 90 days contribute to `α_c, β_c`. The time-decay approach is preferred and the rolling window is the coarser fallback.

**Drift alert:** When `(α_c - α₀) + (β_c - β₀) > 30` (30+ real observations) and the win rate drops more than 0.2 below the prior mean in any 14-day window, `chanakya stats` emits a warning: "possible model degradation for <cell>: win rate dropped from X to Y over last 14d." This is informational — no automatic action.

---

## Exploration policy

**Primary mechanism:** Thompson sampling's inherent exploration. Because samples are drawn from Beta(α,β), cells with fewer observations (smaller α+β) have higher variance — they get sampled optimistically more often. This is the correct exploration-exploitation tradeoff for this problem class.

**Minimum exploration rate ε:** Even with Thompson sampling, a dominant cell can suppress exploration of competitors if its posterior is very sharp. To prevent starvation, a floor ε_cell = 0.05 is applied: each available cell has at least a 5% chance of selection per invocation, regardless of Thompson sample outcome. Implemented by mixing: with probability ε_global=0.10, choose uniformly at random among available cells; otherwise use Thompson argmax. `ε_global` is configurable as `learning.explorationRate`. Setting to 0 disables forced exploration (pure Thompson).

**Forced exposure schedule:** For cells with zero real observations (n=0), the ε floor is raised to 0.20 for the first 3 observations, then drops to 0.05. This guarantees each new cell gets at least a few real runs quickly, preventing new agents from being perpetually bypassed by incumbents with sharp posteriors.

**Off-policy credit:** When agent A is selected and succeeds on a task that agent B could plausibly handle, we do NOT credit B. Counterfactual estimation (inverse propensity scoring) is deferred to Phase 36+ — it requires controlled randomization at dispatch time, which is a larger architectural change. For now, starvation is prevented purely by ε and forced exposure.

**Exploration log:** Each run's selection record includes `selection_source ∈ {thompson, epsilon_random, forced_exposure}`. The data peer stores this in the aggregated runs table so we can later compute inverse propensity weights when Phase 36 implements off-policy correction.

---

## Interface to the architecture peer

The policy layer (`select.ts`) consumes one new `ParamScorer` from Phase 35:

```typescript
// src/agents/scorers/outcome.ts

import type { ParamScorer, SelectionCtx, ScoredModel } from './types'

/** Scorer state for one (task_type, agent, model) cell, persisted in ~/.chanakya/outcome-state.json */
export interface CellState {
  taskType: string
  agentName: string
  modelId: string
  alpha: number          // α_c: successes + prior
  beta: number           // β_c: failures + prior
  priorAlpha: number     // α₀: bench-seeded prior floor (never decayed)
  priorBeta: number      // β₀: bench-seeded prior floor
  observationCount: number
  lastUpdatedMs: number  // unix ms, for time decay
  benchScoredAt: string  // ISO, for drift detection
  selectionSource?: 'thompson' | 'epsilon_random' | 'forced_exposure'
}

/** Result of a single run, supplied by the data layer after post-hoc collection */
export interface RunOutcome {
  runId: string
  taskType: string
  agentName: string
  modelId: string
  reward: 0 | 1 | null   // null = missing/ambiguous
  latencyMs: number
  costUsd: number
  judgeScore: number | null
  selectionSource: 'thompson' | 'epsilon_random' | 'forced_exposure'
}

/** What select.ts calls to get a score in [0,1] | null */
export interface OutcomeScorer extends ParamScorer {
  /** Returns Thompson sample θ ~ Beta(α_eff, β_eff) after time decay; null if no prior seeded */
  score(model: ScoredModel, ctx: SelectionCtx): number | null

  /** Called after a run completes to update cell state. Idempotent on same runId. */
  update(outcome: RunOutcome): Promise<void>

  /** Returns Wilson CI for display; null if n < 3 */
  confidenceInterval(taskType: string, agentName: string, modelId: string): {
    lower: number
    upper: number
    n: number
  } | null

  /** Resets cell to prior after bench update; archives old state. */
  onBenchCacheRefresh(updatedAliases: string[]): Promise<void>
}

/** Factory — loads or creates state from ~/.chanakya/outcome-state.json */
export async function loadOutcomeScorer(config: OutcomeScorerConfig): Promise<OutcomeScorer>

export interface OutcomeScorerConfig {
  halfLifeDays: number            // default: 30
  priorStrength: number           // k pseudo-counts, default: 5
  explorationRate: number         // ε_global, default: 0.10
  constraints: {
    maxCostUsd?: number
    maxLatencyMs?: number
  }
  judgePolicy: 'different-from-evaluated' | 'skip'
  judgeAgent?: string             // if set, use this agent for judging
  judgeModel?: string             // if set, use this model for judging
  effortPriors: Record<string, number>  // fallback when bench data absent
}
```

The architecture peer wires `OutcomeScorer` into `scorers/registry.ts` with weight from `config.json → scorers.outcome.weight` (default `1.5`, same as bench, since it is empirical data which should equal or slightly exceed static bench). The scorer is absent (null) on first install — it behaves identically to Phase 34 until observations accumulate.

The selection pipeline also gains one new call-site:

```typescript
// After a run completes, the run coordinator calls:
await outcomeScorer.update(outcome: RunOutcome)

// After chanakya bench fetch completes:
await outcomeScorer.onBenchCacheRefresh(updatedAliases: string[])
```

---

## Interface to the data peer

The pipeline owes Phase 35 two aggregated tables plus one backfill job. These are append-only write targets from the pipeline and read-only inputs to `OutcomeScorer`.

**Table 1: `outcome_signals`** — one row per run per signal type

| Column | Type | Notes |
|---|---|---|
| `run_id` | `string` | Foreign key to Phoenix trace |
| `task_type` | `string` | From `input.value` / `run:created` intent |
| `agent_name` | `string` | From `user.id` on root AGENT span |
| `model_id` | `string` | From `llm.model_name` on root AGENT span |
| `signal_name` | `string enum` | One of the signal names in the signals table above |
| `signal_value` | `float` | 0/1 for binary; continuous for scores/latency/cost |
| `collected_at_ms` | `integer` | Unix ms when signal was written |
| `arrival_delay_ms` | `integer` | Ms between run end and signal collection |
| `selection_source` | `string` | `thompson|epsilon_random|forced_exposure` |

**Table 2: `cell_p90_latency`** — pre-aggregated for constraint filtering

| Column | Type | Notes |
|---|---|---|
| `agent_name` | `string` | |
| `model_id` | `string` | |
| `p90_latency_ms` | `float` | Across all task types (cross-task latency estimate for constraint) |
| `p90_cost_usd` | `float` | |
| `sample_count` | `integer` | |
| `computed_at_ms` | `integer` | Re-aggregated on a schedule (daily or on new observations) |

**Backfill job: `pr_merged_poller`**

- Input: runs from `~/.chanakya/runs/*.json` (or equivalent Phoenix trace query) where `outcome.pr_merged` is null and run is older than 5 minutes
- Action: `gh pr list --state merged --head <branch>` for each; write `outcome.pr_merged = 1|0` to `outcome_signals`
- Schedule: every 30 minutes, with TTL cutoff of 48 hours (stop polling after 48h without merge — record as `0`)
- Owns: `~/.chanakya/outcome-poller-state.json` to track which run IDs have been polled and their last poll timestamp

**What the pipeline does NOT own:** the `~/.chanakya/outcome-state.json` (Beta distribution state) is owned by Phase 35's `OutcomeScorer`. The pipeline writes to `outcome_signals`; the scorer reads from it on startup to rehydrate `α_c, β_c`. This is a one-way dependency — the pipeline does not read scorer state.

---

## Open questions

1. **Task type detection when `--intent` is absent.** Today `task_type` is the user-supplied `--intent` flag. When the harness does not supply it, `task_type` defaults to `"unknown"` — a catch-all cell that dilutes signal. Options: (a) intent-inference step runs a cheap LLM call on `input.value` text to classify; (b) accept `"unknown"` as valid cell with degraded accuracy. Recommend: default `"unknown"` now; add intent inference in Phase 36. Data peer must treat `task_type = "unknown"` as first-class, not null.

2. **Judge calibration bootstrap.** Eval-as-judge rubric has unknown inter-rater reliability until ground truth to calibrate against exists. First 50 runs should have judge scores regardless of sampling rate. Flag for data peer: retain these early runs.

3. **Multi-task runs.** A single `chanakya run` may spawn multiple sub-tasks via `taskId`. Current signal design attributes outcome to whole run, not individual tasks. Proposed: compute reward per CHAIN span, not AGENT span. Deferred to Phase 36 unless architect specifies run-level granularity insufficient.

4. **Outcome scorer weight relative to bench.** Default `1.5` is a guess. After 100+ observations per cell, empirical win rate more reliable than static bench. Phase 36+ auto-tune. For now, `1.5` = bench weight.

5. **Archival size of `outcome-state.json`.** 4 agents × 5 models × 10 task types = 200 cells × ~200B = ~40KB. Negligible. If catalog grows to 1000 cells, swap to SQLite. Scorer API designed to allow backend swap.
