# Phase 34: Model Decision Tree

Status: design (rev 4)
Date: 2026-04-20
Extends: Phase 32 (model registry + `listModels`)

## Design principles

### Principle 1: agnostic to agents, models, providers

Chanakya is a harness-independent orchestration layer, not a product tied to any particular coding CLI. The decision tree must satisfy:

- **New coding agent (e.g. opencode, codex, cursor-cli, a yet-unnamed CLI) plugs in via config drop-in**, no code change.
- **New model works with zero code edits** — user drops it into registry config; if a bench provider knows the ID (or an alias the user supplies), bench scoring kicks in; if not, decision falls back gracefully.
- **New bench provider (llm-stats/ZeroEval, OpenRouter, ArtificialAnalysis, local JSON) swaps via config**, no changes to scorers or `selectModel`.
- **No hardcoded model-ID → alias table** in code. Aliases live in config, with auto-resolve hints provided by discovery commands.
- **No hardcoded intent → bench-category table** in code. `BenchProvider.listCategories()` populates what's available; user maps intents → categories in config.
- **No illustrative model IDs in the source tree**, not even as examples. Tests use synthetic fixtures; docs use placeholders (`<your-agent>`, `<your-cheap-model>`).

### Principle 2: symmetric roles — harness, subagent, expert

Chanakya treats coding agents as interchangeable players in three roles; **any agent can play any role**, and the role assignment is config-driven.

| Role | What it does |
|------|--------------|
| **harness** | Runs the user's session; invokes `chanakya run` to dispatch subagents. Not a Chanakya concept directly — it's just whichever coding CLI the user launched. Chanakya's side effect: subprocess-spawn other agents. |
| **subagent** | Spawned by `chanakya run --agent X --model Y` to execute a unit of work. |
| **expert** | A special-purpose subagent spawned by `selectModel()` to decide which `{agent, model}` to use for the next actual work task. Mechanically identical to a normal subagent; its sole job is to return a routing decision as JSON. |

Symmetry example:
- User in claude-code session (harness role) runs `chanakya run` → chanakya calls `selectModel()` → `selectModel` spawns expert subagent (configured as `gemini-cli` with a cheap model) → expert returns `{agent: "antigravity-cli", model: "..."}` → chanakya spawns the chosen `antigravity-cli` as the actual work subagent.
- Tomorrow, roles rotate: user in gemini-cli session → expert is claude-code → work subagent is opencode. Code paths unchanged.

The "expert" has no privileged implementation. It is a normal `chanakya run` invocation with a specific system prompt (`skills/model-router.md`) and a recursion guard.

### Principle 3: decision navigated by multiple human-tunable parameters

The decision tree consumes **navigation parameters**, all user-configurable, extensible by adding a `ParamScorer`:

- `effort` — how hard the task is (user hint; `low` → `max`)
- `intent` — what kind of task (`coding`, `reasoning`, `reviewing`, text, image, user-defined…)
- `benchmarks` — objective scores from a pluggable `BenchProvider`
- `priority` — user preference weights: "prefer cheap", "prefer local", "prefer org X", "never use Y", custom rules
- `constraints` — hard requirements (context window ≥ N, modality includes `image`, etc.)

Priority is a **first-class scorer**, shipped in this phase, not deferred. Users express preferences declaratively in config; the tree respects them.

These three principles override cleaner-looking design choices that would embed agent/model/provider names in code, or pick a "default" coding agent over another.

## Problem

Phase 32 gave us `listModels({intent, effort})` that filters + sorts by quota and effort distance. But:

- **Effort tiers are subjective labels** baked into `buildDefaults()` with hardcoded model IDs. No ground truth; violates agent/model agnosticism.
- **No benchmark data.** The system cannot say "model A beats model B on a given coding benchmark" — it only knows declared tier.
- **No human-configured priority.** Users can't express "prefer cheap" or "never use provider X" without editing code.
- **Selection is not modular.** Adding a new criterion requires editing sort logic.
- **No autonomous selection.** Callers still hardcode agent+model. We need `selectModel(ctx)` that any harness agent can call.
- **Implicit role binding.** Today's flow assumes a fixed agent as harness. Chanakya must support any coding CLI in any role (harness / subagent / expert), with role assignment by config.

## Goal

A **decision tree** that picks the best `{agent, model}` pair for a task — autonomously, agent-agnostically, expert-driven — navigated by:

1. `effort` — user hint (tier)
2. `intent` — user label (string, open; not a fixed enum)
3. `benchmarks` — objective scores from any pluggable `BenchProvider`
4. `priority` — user-configured preference rules (prefer-cheap, prefer-local, prefer-org-X, blocklists, custom predicates)
5. `constraints` — hard requirements (modality, context window, etc.)

The tree is **navigated by a spawned expert subagent** (any configured coding CLI + cheap model) that reads the deterministic scoring as input and returns the final pick. Decision cache amortizes the cost across repeat contexts. Humans are involved only on **blockers** — config missing, nothing available, scoring signal absent — never as approval gates.

Adding a new parameter (e.g. `latency`) is additive: one new `ParamScorer` file, one line in the scorer registry, one config key. No edits to `selectModel`.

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
  priority.ts              # user-configured preference rules → [0,1] (can emit negative via blocklist)
  registry.ts              # scorers[] registration order

src/agents/select.ts       # selectModel(ctx) → Decision (expert-primary w/ cache)
src/agents/router-expert.ts # spawn expert; fallback chain; recursion guard
src/agents/decision-cache.ts # load/save ~/.chanakya/decision-cache.json (context-hash keyed)
src/agents/blockers.ts     # blocker detection + exit-message formatter

src/cli/commands/
  bench.ts                 # chanakya bench fetch|show|clear
  select.ts                # chanakya select --intent X --effort Y [--json]

skills/model-router.md     # expert-agent prompt
```

Config (new, user-editable — values below are illustrative; chanakya ships an empty config + first-run prompts the user to fill it. No provider IDs ship in source.):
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
    "bench":    { "weight": 2.0 },
    "priority": { "weight": 1.5 }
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
    "agent": "<any-configured-agent>",
    "model": "<any-cheap-model-exposed-by-that-agent>",
    "temperature": 0,
    "timeoutMs": 15000,
    "fallbacks": [
      { "agent": "<second-choice-agent>", "model": "<second-choice-model>" }
    ]
  },
  "decisionCache": {
    "enabled": true,
    "ttlHours": 24
  },
  "priority": {
    "rules": [
      { "name": "prefer-cheap",   "match": { "maxInputPricePerM": 2000000 }, "boost": 0.2 },
      { "name": "prefer-local",   "match": { "open_weight": true },          "boost": 0.3 },
      { "name": "blocklist",      "match": { "agent": "<agent-you-dont-want>" }, "boost": -9999 },
      { "name": "long-context",   "match": { "minContextWindow": 200000 },   "boost": 0.1 }
    ]
  }
}
```

`PriorityScorer` reads match-predicate data from two sources: (a) the registry entry (agent name, model id) and (b) the bench-cache entry's enriched provider metadata (`input_price_per_m`, `output_price_per_m`, `open_weight`, `context_window`, `modalities`). If a match predicate references data not present in either source, the rule is skipped with a warning (not a failure).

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

New agent example (no code needed — agent name + CLI command are user-supplied, not shipped):
```
~/.chanakya/agents.d/<your-agent>.json
{
  "name": "<your-agent>",
  "cli": "<the-cli-command-to-invoke-it>",
  "checkAvailable": "<command that exits 0 iff the CLI is installed>",
  "quotaCheckCmd": null,
  "aliasStrategy": "identity",
  "models": [
    { "id": "<model-id-this-CLI-exposes>", "effort": "high", "intents": ["coding"] }
  ]
}
```

On next `loadRegistry()`, that agent shows up in `listModels` / `selectModel` / `chanakya list` without recompilation. The agent can then be assigned any role — harness, subagent, or expert — via config.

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
- `PriorityScorer`: sum of matching `config.priority.rules[].boost` where `rule.match` predicate is true for the model. Predicates: `{agent, org, modelIdGlob, maxInputPricePerM, maxOutputPricePerM, open_weight, minContextWindow, modality}`. Result clamped to `[0,1]` before weighted sum — EXCEPT when any rule emits a large negative boost (effective blocklist), in which case the model is dropped before ranking. Returns `null` (neutral) if no rules match.

Composite:
```
finalScore = Σ (scorer.weight × scorer.score(model, ctx))
             ─────────────────────────────────────────────
                 Σ scorer.weight   (where score is non-null)
```

Null scores drop the scorer from denominator (avoids penalizing models with missing bench data relative to weight, while still tilting toward those with data when `BenchScorer` has weight 2×).

### 3. Rank

Descending by `finalScore`. Stable tiebreak by `(availability, quota, effortDistance, registry idx)`.

### 4. Decide — expert-primary

**Principle:** experts make the call. The deterministic scoring above is an *input* to the expert, not a competing path. The harness only picks by itself when the expert is unreachable. Humans are involved only on true blockers (see §Blockers).

```
key = hash(intent, effort, constraintsJSON, availableAgentSet, benchCacheVersion)

if decisionCache[key] fresh (TTL 24h):
    return cached

expert = spawnExpert(top-5 scored candidates, ctx, config.expertRouter)
if expert returns valid decision:
    decisionCache[key] = decision
    return decision

# Expert unreachable — degraded deterministic mode
if config.expertRouter.fallbacks has more to try:
    retry with next fallback expert
else:
    warn("expert unreachable, using deterministic top-1")
    return ranked[0]            # last-resort
```

**Decision cache** (`~/.chanakya/decision-cache.json`):
- Key = stable hash of `(intent, effort, sorted JSON constraints, sorted list of currently-available agents+models, bench-cache fetchedAt)`
- TTL default 24 h, configurable
- Invalidated automatically when: a new agent appears in registry, bench cache refreshes, or `chanakya decisions clear` runs
- Enables: first call on a given context pays expert cost; every repeat call is free

**Expert router** (`router-expert.ts`):
- Runs `chanakya run` with agent/model taken from `config.expertRouter.{agent, model}` — no hardcoded model string in code.
- Prompt in `skills/model-router.md`: given task intent, effort, the top-5 scored candidates (with bench breakdown + effort score + availability/quota flags), return `{agent, model, reason}` JSON.
- Temperature 0 (determinism) where the runtime supports it.
- Fallback chain: if primary expert unavailable (cli missing, quota exhausted, timeout), try `config.expertRouter.fallbacks[]` in order; each is `{agent, model}` pair pulled from config.
- Guard: cannot pick a model outside the top-5; cannot mutate registry; cannot spawn another `selectModel` call (recursion guard — env var set on the subprocess).

**What the expert actually does:**
- Re-reads bench data for the 5 candidates, weighs against the *declared* task context (intent may be richer than a label — e.g. "coding" + constraint `{longContext: true}` may pivot the pick)
- Can override the deterministic top-1 with reasoning ("top-1 wins on average but candidate-3 has 2× score on the relevant benchmark `nl2repo` which matches this repo-level task")
- Must produce a machine-parseable `{agent, model, reason}` payload; `reason` is logged to audit trail

## Blockers (only condition that involves a human)

Chanakya exits non-zero with a specific message, telling the user exactly what to fix. No interactive prompt.

| Condition | Exit message |
|-----------|--------------|
| `~/.chanakya/config.json` missing and no env defaults | `blocker: no config; run 'chanakya config init'` |
| `benchProvider.apiKey` unset and env fallback empty | `blocker: bench provider API key missing; set $CHANAKYA_LLM_STATS_KEY or config.benchProvider.apiKey` |
| Zero agents available (all `checkAvailable` cmds fail) | `blocker: no coding-agent CLI found; install one of {agents-list} or add '~/.chanakya/agents.d/<your>.json'` |
| Zero agents pass quota | `blocker: all agents quota-exhausted; wait ${soonest-recovery} or add another agent` |
| Expert unreachable **and** deterministic set is empty (no model passed the hard filters) | `blocker: no model satisfied availability+quota; check agents.d/ entries` |
| Bench provider unreachable **and** bench cache empty **and** no user aliases **and** no entries with effort labels | `blocker: no scoring signal available; run 'chanakya bench fetch' or set aliases.json` |
| Ambiguous `--intent` value (not found in `config.json.intents.*`) | `blocker: intent '<x>' not configured; add to config.intents or use one of {list}` |

Everything else is a degraded-mode warning, not a blocker. Chanakya proceeds with the best available signal and logs the degradation.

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

chanakya select --intent coding --effort medium              # expert picks; prints {agent, model, reason}
chanakya select --intent coding --effort medium --json        # machine-readable
chanakya select --intent coding --effort medium --no-expert   # degraded mode: deterministic only, bypass expert
chanakya select --intent coding --effort medium --refresh     # force expert re-decide, skip decision-cache

chanakya decisions list              # show cached decisions + age + keys
chanakya decisions clear [--key K]   # invalidate one or all cached decisions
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
- **Expert recursion.** Router agent must not call `selectModel()` itself — would cause infinite spawn. Mitigation: router-expert.ts passes an explicit `{agent, model}` from `config.expertRouter` into `chanakya run`, plus an env var `CHANAKYA_EXPERT_ROUTER=1` which `selectModel()` checks on entry; if set, it returns the ranked[0] deterministic pick without consulting the expert. Config values, not code literals.

- **Expert cost on cold contexts.** Every new (intent, effort, agent-set) combo spawns an expert on first call. Mitigation: decision-cache with 24h TTL + aggressive key design (invalidated only when the model set, bench-version, or registry changes). Most users hit ≤20 unique combos; the 21st+ call is free. Plus warm-start option (`chanakya decisions warm` precomputes common combos in background).

- **Expert nondeterminism.** Two `selectModel()` calls with same inputs could get different picks if expert runs with temperature > 0 or different bench cache. Mitigation: `config.expertRouter.temperature = 0` default; decision-cache invalidation is explicit (only on registry/bench changes), so identical contexts return identical cached decisions.

- **Agnostic principle regression.** Code reviewers may be tempted to "optimize" by embedding known-good aliases back into code. Mitigation: test asserts that `src/agents/**/*.ts` and `src/bench/**/*.ts` contain **no string literals matching known provider model IDs** (grep-based guard in CI). Alias knowledge belongs in config, not code.
- **API key leak.** `config.json` contains API key. Mitigation: prefer `$CHANAKYA_LLM_STATS_KEY` env substitution; document `.chanakya/` is gitignored; warn if key literal committed.

## Acceptance criteria

1. `chanakya bench fetch` populates `~/.chanakya/bench-cache.json` from the configured provider using the configured key.
2. `chanakya select --intent coding --effort medium --json` returns a valid `{agent, model, reason, candidates, source}` payload where `source ∈ {"expert", "expert-cache", "deterministic-fallback"}`. Warm decision-cache hit returns in under 100 ms; cold miss under 15 s (expert timeout).
3. `BenchProvider` interface has exactly one impl (`ZeroevalProvider`) and one passing integration test using a recorded fixture.
4. Adding a `CostScorer` (not shipped this phase, used as the extensibility proof) requires only a new file + one line in `scorers/registry.ts` + one config key. No edits to `select.ts`.
5. **Dropping `~/.chanakya/agents.d/opencode.json` with one model entry makes `chanakya list` and `chanakya select` see that agent — without rebuild, without code edit.** Covered by integration test with a synthetic drop-in.
6. All existing Phase-32 tests for `listModels` still pass unchanged.
7. Harness `selectAgent()` falls back to the decision tree when `--agent` and `--model` are not passed; both flags still win when passed.
8. CI guard: `rg -n '"claude-|"gemini-|"gpt-|"antigravity-|"opencode-|"codex-|"cursor-' src/agents/ src/bench/` returns no matches. Provider/agent model IDs and agent CLI names must not appear as string literals in source code. Test-fixtures and `skills/` docs are excluded.
12. **Role symmetry test**: integration test configures three synthetic agents (mock CLIs) and cycles them through the three roles — each agent serves as harness, subagent, and expert in different test runs. All runs succeed with identical decision-tree behavior.
13. **Priority scorer** works: a test configures `priority.rules` with a `maxInputPricePerM` match and asserts that cheaper-qualifying models rank above identical-bench competitors. A blocklist rule (`boost: -9999`) removes the matched model from candidates entirely.
9. **Expert is primary**: with warm caches and configured expert, a first-time context calls the expert; a repeat identical context hits decision-cache and never calls expert. Verified by test counting expert spawns across 5 identical `selectModel` calls: exactly 1.
10. **Blocker surfacing**: each blocker condition in §Blockers has a test that exercises the degenerate state and asserts the exact exit-code + stderr message. No interactive prompt paths exist.
11. **Degraded determinism**: when expert + all fallbacks are unreachable (simulated by making their CLIs fail), `chanakya select` still returns a decision with `source: "deterministic-fallback"` and exits 0; a warning is logged.

## Implementation plan

Follow-up: invoke `superpowers:writing-plans` once this spec is approved. Rough task breakdown:

1. `BenchProvider` interface (incl. `listCategories()`) + `ZeroevalProvider` + recorded fixture
2. Bench cache with TTL
3. `resolve.ts` — alias resolution pipeline (user file → exact → heuristic → fuzzy → null). No hardcoded names.
4. `RegistryModelEntry.benchAlias?: string` field + drop-in merge from `~/.chanakya/agents.d/*.json`
5. `ParamScorer` interface + 5 built-in scorers (availability, quota, effort, bench, priority) + scorer registry
6. **Expert router** (`router-expert.ts`) + `skills/model-router.md` prompt + subprocess spawn + recursion-guard env var + fallback chain
7. **Decision cache** (`decision-cache.ts`) — context-hash keyed, TTL 24h, invalidated on registry/bench changes
8. **Blockers** (`blockers.ts`) — detection + message formatter; non-zero exit per condition
9. `selectModel()` — expert-primary flow with degraded deterministic fallback
10. `chanakya bench` CLI — `fetch | show | clear | categories | resolve [--auto]`
11. `chanakya select` CLI — `--json | --refresh | --no-expert`
12. `chanakya decisions` CLI — `list | clear`
13. Wire into existing `selectAgent()` harness; respect `--agent`/`--model` overrides
14. CI guard test (no hardcoded provider IDs); integration test for agent drop-in; test counting expert spawns across identical calls (must be 1); tests for each blocker condition
15. E2E test against live API (opt-in); update `skills/spawn-agent.md` to mention `selectModel`
