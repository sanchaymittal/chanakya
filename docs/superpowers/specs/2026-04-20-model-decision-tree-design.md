# Phase 34: Model Decision Tree

Status: design (rev 2)
Date: 2026-04-20
Extends: Phase 32 (model registry + `listModels`)

## Design principle: agnostic to agents, models, providers

Chanakya is a harness, not a product tied to a fixed agent/model set. The decision tree must satisfy:

- **New agent (e.g. opencode, codex, cursor-cli, a yet-unnamed CLI) plugs in via config drop-in**, no code change.
- **New model works with zero code edits** — user drops it into registry config; if bench provider knows the ID (or an alias the user supplies), bench scoring kicks in; if not, decision falls back to effort alone gracefully.
- **New bench provider (OpenRouter, ArtificialAnalysis, local JSON file) swaps via config**, no changes to scorers or selectModel.
- **No hardcoded model-ID → alias table** in code. Aliases live in config, with auto-resolve hints provided by discovery commands.
- **No hardcoded intent → bench-category table** in code. `BenchProvider.listCategories()` populates what's available; user maps intents → categories in config.

This principle overrides cleaner-looking design choices that would embed model lists in code.

## Problem

Phase 32 gave us `listModels({intent, effort})` that filters + sorts by quota and effort distance. But:

- **Effort tiers are subjective labels** baked into `buildDefaults()` (e.g. `'gemini-3.1-pro-preview': 'high'`). No ground truth.
- **No benchmark data.** The system cannot say "Opus beats Haiku on SWE-Bench" — it only knows "Opus is tier `max`."
- **Selection is not modular.** Adding a new criterion (cost, latency, context window) requires editing sort logic in `list.ts`.
- **No autonomous selection.** Callers still hardcode agent+model. We need `selectModel(ctx)` that a harness can call.

## Goal

A **decision tree** that picks the best `{agent, model}` for a task, autonomously, using:

1. Benchmark data from an external source (llm-stats / ZeroEval API), modularly pluggable.
2. `intent` and `effort` inputs from the caller.
3. Extensible criteria — adding `cost` or `latency` later is additive, not surgical.
4. **Harness-first determinism**; when the tree is ambiguous (tie or missing data), spawn a cheap expert sub-agent to decide. No human in the loop.

## API Shape Confirmed

ZeroEval API (`api.zeroeval.com/stats/v1/*`, `Authorization: Bearer sk_ze_*`):

```
GET /stats/v1/benchmarks?category=<coding|reasoning|math|agents|...>
  → { benchmarks: [{ id, name, categories[], modality, max_score, verified, ... }] }

GET /stats/v1/models?limit=N
  → { models: [{ id, organization, modalities, context_window, providers[{input_price_per_m, output_price_per_m}], top_scores: {coding, reasoning, ...}, ... }] }

GET /stats/v1/models/:id
  → full model detail

GET /stats/v1/scores?model_id=<id>
  → { scores: [{ model_id, benchmark_id, category, score, normalized_score, max_score, verified, scored_at }] }
```

**Critical:** provider model IDs (e.g. ZeroEval's `claude-opus-4-6`, `claude-3-5-haiku-20241022`) ≠ our registry IDs (e.g. `claude-haiku-4-5-20251001`, `antigravity-claude-opus-4-6-thinking`). **Alias resolution required — config-driven, never hardcoded.**

**Normalization:** use `normalized_score` when present; else `score / max_score`. Scores outside [0,1] (e.g. Vending-Bench-2 returns 8017) get dropped unless `normalized_score` available.

## Architecture

### Layered flow

```
caller (harness)
  ↓ selectModel({intent, effort, constraints?})
select.ts  (decision tree entry)
  ├─ enrich(registry) ─→ MergeModel[]
  │   ├─ availability (cli check, cached)
  │   ├─ quota      (existing quota.ts, cached)
  │   └─ bench      (BenchProvider, cached ~/.chanakya/bench-cache.json)
  ├─ score(models, ctx)      ─→ ScoredModel[]   (weighted sum of scorers)
  ├─ rank(scored)            ─→ top-N sorted
  └─ decide(ranked)
       ├─ top-1 score wins by ≥ 0.03  →  return top-1 (deterministic)
       ├─ tie OR missing data          →  spawn expert router agent
       └─ expert.decide(top-5, ctx)    →  return {model, reason}
```

### Files

New:
```
src/bench/
  types.ts                 # BenchProvider, BenchRecord, ProviderConfig
  zeroeval-provider.ts     # impl
  cache.ts                 # load/save ~/.chanakya/bench-cache.json (TTL=7d)
  index.ts                 # getBenches(modelIds, intent) w/ cache + provider

src/agents/scorers/
  types.ts                 # ParamScorer, SelectionCtx, ScoredModel
  availability.ts          # hard filter (weight=∞)
  quota.ts                 # hard filter (weight=∞)
  effort.ts                # effort-distance → [0,1]
  bench.ts                 # intent-weighted bench composite → [0,1]
  registry.ts              # scorers[] registration order

src/agents/select.ts       # selectModel(ctx) → Decision
src/agents/router-expert.ts # spawn cheap agent on tie/missing

src/cli/commands/
  bench.ts                 # chanakya bench fetch|show|clear
  select.ts                # chanakya select --intent X --effort Y [--json]

skills/model-router.md     # expert-agent prompt
```

Config (new, user-editable):
```
~/.chanakya/config.json
{
  "benchProvider": {
    "name": "zeroeval",
    "baseUrl": "https://api.zeroeval.com",
    "apiKey": "$CHANAKYA_LLM_STATS_KEY"   // or literal
  },
  "cacheTtlDays": 7,
  "scorers": {
    "effort":   { "weight": 1.0 },
    "bench":    { "weight": 2.0 }
  },
  "intents": {
    "coding":    { "benchCategories": ["coding", "agents"] },
    "reasoning": { "benchCategories": ["reasoning", "math"] },
    "reviewing": { "benchCategories": ["coding", "reasoning"] },
    "text":      { "benchCategories": ["reasoning"] },
    "image":     { "benchCategories": ["multimodal", "vision"] }
  },
  "expertRouter": {
    "enabled": true,
    "agent": "gemini",
    "model": "gemini-3.1-flash-lite-preview",
    "tieThreshold": 0.03
  }
}
```

Registry extension (`RegistryModelEntry`):
```ts
interface RegistryModelEntry {
  id: string
  effort: Effort
  intents: Intent[]
  benchAlias?: string   // optional, user-supplied; maps to provider's canonical id
}
```

**No hardcoded alias table in code.** `buildDefaults()` in `registry.ts` does NOT populate `benchAlias` for any built-in model. Aliases come from:

1. `~/.chanakya/aliases.json` — user file, highest priority: `{ "<our-id>": "<provider-id>" }`
2. Auto-resolve (at fetch time, not at compile time): exact match → strip vendor/date suffix heuristics → fuzzy token match → no alias → null bench
3. `chanakya bench resolve` CLI — one-shot helper: fetches provider's model list, prints suggested aliases for registry entries that don't resolve exactly, writes to `aliases.json` on user confirmation (or `--auto` flag for unattended)

### Agent drop-in mechanism

`catalog.ts` becomes an **optional seed**, not the authoritative source. Final registry built from:

1. Built-in `AGENT_CATALOG` (fallback, so a fresh install works out-of-box)
2. `~/.chanakya/agents.d/*.json` — one file per agent, shape = `AgentConfig` from `registry.ts`. Each file contributes an agent entry; duplicates by `name` override earlier sources.
3. `~/.chanakya/models.json` — still canonical for the merged result, user's edits win.

New agent example (no code needed):
```
~/.chanakya/agents.d/opencode.json
{
  "name": "opencode",
  "cli": "opencode",
  "checkAvailable": "opencode --version",
  "quotaCheckCmd": null,
  "models": [
    { "id": "opencode-large", "effort": "high", "intents": ["coding"], "benchAlias": "gpt-5" }
  ]
}
```

On next `loadRegistry()`, opencode shows up in `listModels` / `selectModel` / `chanakya list` without any recompilation.

Storage:
```
~/.chanakya/bench-cache.json
{
  "fetchedAt": "2026-04-20T12:00:00Z",
  "byAlias": {
    "claude-opus-4-6": {
      "scores": { "swe-bench-verified": 0.73, "nl2repo": 0.62, ... },
      "categoryScores": { "coding": 0.68, "agents": 0.71, "reasoning": 0.78 }
    }
  }
}
```

## Decision tree details

### 1. Enrich

For each `RegistryModelEntry` across all agents:
- `available` ← existing `checkAvailable(cli)`
- `quotaOk`  ← existing `getCachedOrProbeQuota`
- `bench`    ← `cache.byAlias[entry.benchAlias ?? entry.id]` (null if missing)

### 2. Score

Each scorer is pure: `(model, ctx) → score ∈ [0,1] | null`.

- `AvailabilityScorer`: `available ? 1 : 0`. **Weight = +Infinity** — hard filter: 0-score models excluded.
- `QuotaScorer`: `quotaOk ? 1 : 0`. **Weight = +Infinity**.
- `EffortScorer`: `1 - |indexOf(model.effort) - indexOf(ctx.effort)| / 4` (5 tiers → max distance 4).
- `BenchScorer`: mean of `bench.categoryScores[cat]` for `cat in ctx.intentBenchCategories`; returns `null` if no bench data for any category.

Composite:
```
finalScore = Σ (scorer.weight × scorer.score(model, ctx))
             ─────────────────────────────────────────────
                 Σ scorer.weight   (where score is non-null)
```

Null scores drop the scorer from denominator (avoids penalizing models with missing bench data relative to weight, while still tilting toward those with data when `BenchScorer` has weight 2×).

### 3. Rank

Descending by `finalScore`. Stable tiebreak by `(availability, quota, effortDistance, registry idx)`.

### 4. Decide

```
top2Gap = ranked[0].score - ranked[1].score
if top2Gap >= config.expertRouter.tieThreshold:
  return ranked[0]              # deterministic
else if !config.expertRouter.enabled:
  return ranked[0]              # fallback to top-1
else:
  expert = spawnExpert(top 5, ctx)
  return expert.decision
```

**Expert router** (`router-expert.ts`):
- Runs `chanakya run` with agent/model taken from `config.expertRouter.{agent, model}` — no hardcoded model string in code.
- Prompt in `skills/model-router.md`: given task intent, effort, top-5 candidates with bench data, return `{agent, model, reason}` JSON.
- Fallback chain: if configured expert is unavailable (cli missing, quota exhausted), try `config.expertRouter.fallbacks[]`; if all fail, return top-1.
- Guard: cannot pick a model outside the top-5 candidates passed in; cannot mutate registry.

## Extensibility

**New scorer (e.g. cost):**
1. `src/agents/scorers/cost.ts` — implement `ParamScorer`, read `providers[].input_price_per_m` from cached bench data.
2. Register in `scorers/registry.ts`.
3. Add weight to `config.json` → `scorers.cost.weight`.
No changes to `select.ts`.

**New provider (e.g. OpenRouter benchmarks):**
1. `src/bench/openrouter-provider.ts` — implement `BenchProvider`.
2. Point `config.json` → `benchProvider.name = "openrouter"`.
No changes to `select.ts` or cache layer.

**New intent:**
1. Add to `config.json` → `intents.<name>.benchCategories` (values come from `chanakya bench categories`, which calls `BenchProvider.listCategories()`).
2. Tag models in registry (or drop-in file).

`Intent` type becomes `string` (or an open union) at the boundary — `RegistryModelEntry.intents: string[]`. Validation is a warning, not a type error, so user-defined intents don't require a code change.

**New agent/CLI type:**
1. Drop `~/.chanakya/agents.d/<name>.json` conforming to `AgentConfig`.
2. If the CLI has a quota-probe command, add `quotaCheckCmd` + `quotaErrorPattern` in the file. If not, set `quotaCheckCmd: null` and quota is assumed OK (hard-filter becomes availability-only for that agent).
3. No rebuild. `loadRegistry()` picks it up on next invocation.

## CLI surface

```
chanakya bench fetch              # pull fresh benches for all registered models
chanakya bench show <model>       # print bench row from cache
chanakya bench clear              # delete cache
chanakya bench categories         # list bench categories exposed by the configured provider
chanakya bench resolve [--auto]   # show proposed aliases for unresolved registry IDs; --auto writes them

chanakya select --intent coding --effort medium         # prints pick + reason
chanakya select --intent coding --effort medium --json  # machine-readable
chanakya select --intent coding --effort medium --dry-run   # skip expert spawn
```

## Harness integration

`selectAgent()` (existing caller in `src/agents/index.ts`) switches to:

```ts
const decision = await selectModel({ intent, effort })
return { agent: decision.agent, model: decision.model }
```

Existing `--agent` and `--model` flags still override — selectModel is only called when both are unset.

## ID alias resolution (no hardcoded table)

`buildDefaults()` ships `benchAlias: undefined` for every built-in entry. No model name appears in the scoring/bench code paths.

**Resolution at fetch time** (`src/bench/resolve.ts`), in priority order:

1. **Explicit user alias** — `~/.chanakya/aliases.json`:
   ```json
   { "claude-haiku-4-5-20251001": "claude-haiku-4-5", "antigravity-claude-opus-4-6-thinking": "claude-opus-4-6" }
   ```
   Highest priority. Can override any auto-resolution. Survives upgrades.

2. **Exact match** — `entry.id` is a valid provider ID. Try first; if `GET /models/:id` returns 200, cache the identity mapping.

3. **Heuristic strip** — remove common suffixes/prefixes and re-try: strip trailing date (`-20251001`), strip known wrapper prefixes parsed from `AgentConfig.name` (e.g. `antigravity-`), strip variant suffixes (`-thinking`, `-high`, `-low`). Each strip → re-probe provider. First 200-response wins.

4. **Fuzzy token match** — split on `-`, Jaccard-similarity against provider's model list. Report only as a *suggestion* via `chanakya bench resolve`; never auto-apply without user or `--auto`.

5. **Null** — `BenchScorer` returns null for this entry. Decision falls back to effort alone. No error.

The `chanakya bench resolve` command walks the unresolved set, runs the heuristic + fuzzy passes, prints a proposed diff, and writes to `aliases.json` on confirmation (or `--auto` for unattended). Because this file is user-editable config, wrong guesses are recoverable by editing the file, not the source.

Wrapper agents (antigravity, or any future harness that front-ends an upstream model) can declare a "passthrough" relationship in their drop-in:
```json
{ "name": "antigravity", "aliasStrategy": "strip-prefix:antigravity-" }
```
`aliasStrategy` values: `"identity"` | `"strip-prefix:<p>"` | `"strip-suffix:<s>"` | `"explicit"` (no auto-resolve, user must supply). The scorer never reads this — `resolve.ts` consumes it during alias discovery. Adding a new wrapper is one JSON field, not a code change.

## Testing

Unit (no network):
- `scorers/effort.ts` — distance math for all 5×5 pairs
- `scorers/bench.ts` — composite with missing categories
- `select.ts` — composite final score, tie detection, fallback paths
- `cache.ts` — TTL expiry, read/write
- ID alias mapping — every default registry entry → alias present or explicitly null

Integration (mocked HTTP):
- `ZeroevalProvider.fetchBenches` with recorded fixture from real API probe (2026-04-20)
- TTL miss → provider call → cache write → hit

E2E (network, opt-in via env):
- `chanakya bench fetch` against live API
- `chanakya select --intent coding --effort medium` returns a non-empty decision

Expert router:
- Mock `chanakya run` subprocess; verify invoked only on tie < 0.03; verify parse of `{agent, model, reason}` JSON reply

## Out of scope (deferred)

- `chanakya models audit` — background loop that rewrites `models.json` based on bench drift. Phase 35.
- Auto-learning scorer weights from historical task outcomes. Phase 36+.
- Non-llm-stats providers (OpenRouter, ArtificialAnalysis). Interface exists; additional impls deferred.
- GUI.

## Risks

- **ZeroEval model-ID drift.** Our registry carries pre-release IDs (`claude-opus-4-7`) that may not exist on llm-stats yet. Mitigation: null alias + graceful degradation to effort-only scoring.
- **Score comparability across benchmarks.** Averaging normalized scores assumes benchmarks are calibrated to similar difficulty. Not strictly true. Mitigation: treat composite as ordering signal, not absolute skill metric.
- **Expert recursion.** Router agent must not call `selectModel()` itself. Mitigation: router-expert.ts passes an explicit `{agent, model}` from `config.expertRouter` into `chanakya run`, bypassing selection path. The "explicit" pair comes from config, not code.

- **Agnostic principle regression.** Code reviewers may be tempted to "optimize" by embedding known-good aliases back into code. Mitigation: test asserts that `src/agents/**/*.ts` and `src/bench/**/*.ts` contain **no string literals matching known provider model IDs** (grep-based guard in CI). Alias knowledge belongs in config, not code.
- **API key leak.** `config.json` contains API key. Mitigation: prefer `$CHANAKYA_LLM_STATS_KEY` env substitution; document `.chanakya/` is gitignored; warn if key literal committed.

## Acceptance criteria

1. `chanakya bench fetch` populates `~/.chanakya/bench-cache.json` from the configured provider using the configured key.
2. `chanakya select --intent coding --effort medium --json` returns a valid `{agent, model, score, reason, candidates}` payload in under 500 ms on a warm cache.
3. `BenchProvider` interface has exactly one impl (`ZeroevalProvider`) and one passing integration test using a recorded fixture.
4. Adding a `CostScorer` (not shipped this phase, used as the extensibility proof) requires only a new file + one line in `scorers/registry.ts` + one config key. No edits to `select.ts`.
5. **Dropping `~/.chanakya/agents.d/opencode.json` with one model entry makes `chanakya list` and `chanakya select` see that agent — without rebuild, without code edit.** Covered by integration test with a synthetic drop-in.
6. All existing Phase-32 tests for `listModels` still pass unchanged.
7. Harness `selectAgent()` falls back to the decision tree when `--agent` and `--model` are not passed; both flags still win when passed.
8. CI guard: `rg -n '"claude-|"gemini-|"gpt-' src/agents/ src/bench/` returns no matches (provider model IDs must not appear as string literals in code). Test-fixtures directory excluded.

## Implementation plan

Follow-up: invoke `superpowers:writing-plans` once this spec is approved. Rough task breakdown:

1. `BenchProvider` interface (incl. `listCategories()`) + `ZeroevalProvider` + recorded fixture
2. Bench cache with TTL
3. `resolve.ts` — alias resolution pipeline (user file → exact → heuristic → fuzzy → null). No hardcoded names.
4. `RegistryModelEntry.benchAlias?: string` field + drop-in merge from `~/.chanakya/agents.d/*.json`
5. `ParamScorer` interface + 4 built-in scorers + scorer registry
6. `selectModel` composite + tiebreak + expert fallback (expert agent/model read from config)
7. `chanakya bench` CLI — `fetch | show | clear | categories | resolve [--auto]`
8. `chanakya select` CLI
9. Expert router skill + subprocess spawn; guard against recursion (explicit agent/model injected)
10. Wire into existing `selectAgent()` harness; respect `--agent`/`--model` overrides
11. CI guard test (no hardcoded provider IDs); integration test for agent drop-in; e2e test against live API (opt-in)
12. Update `skills/spawn-agent.md` to mention `selectModel`
