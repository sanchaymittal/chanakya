# Phase 34: Model Decision Tree — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Chanakya-specific dispatch:** this project prefers Gemini via `chanakya run --agent gemini ...` over Claude sub-agents (see memory: `feedback_execution_approach`). Each task below is sized to produce one PR; dispatch tasks one at a time, wait for merge, then dispatch next.

**Goal:** Build a bench-driven, expert-primary, agent-agnostic `selectModel()` decision tree for chanakya with pluggable scorers, a swappable `BenchProvider`, and human-configured priority rules.

**Architecture:** Extend `src/agents/registry.ts` and `listModels()` from Phase 32. Add `src/bench/` (provider + cache + alias resolver), `src/agents/scorers/` (pluggable `ParamScorer` registry), `src/agents/select.ts` (expert-primary decision flow), `src/agents/decision-cache.ts` (context-hash cache), `src/agents/router-expert.ts` (subprocess expert spawn), `src/agents/blockers.ts` (blocker detection + non-zero-exit messages). All coding-agent/model identifiers live in config files (`~/.chanakya/{config,aliases,agents.d/,bench-cache,decision-cache}.json`), never in source. CI grep guard prevents regressions.

**Tech Stack:** TypeScript (Node 20+), `vitest` tests (ESM), `commander` CLI, `node:child_process` for spawning agents, `node:crypto` for context hashing, HTTP via Node 20 `fetch`.

**Spec:** `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4, commit `876d964`).

---

## File Structure

New files (all under `src/` and `skills/`):
```
src/bench/
  types.ts                  # BenchProvider, BenchRecord, CategoryScores, ProviderConfig
  zeroeval-provider.ts      # impl for llm-stats/ZeroEval
  cache.ts                  # ~/.chanakya/bench-cache.json read/write + TTL
  resolve.ts                # alias resolution pipeline (user → exact → heuristic → fuzzy → null)
  index.ts                  # getBenches(modelIds) with cache + provider glue

src/agents/scorers/
  types.ts                  # ParamScorer, SelectionCtx, ScoredModel, HARD_FILTER_WEIGHT
  availability.ts
  quota.ts
  effort.ts
  bench.ts
  priority.ts
  registry.ts               # scorers[] in evaluation order

src/agents/
  select.ts                 # selectModel(ctx) → Decision  (expert-primary + cache)
  decision-cache.ts         # ~/.chanakya/decision-cache.json
  router-expert.ts          # spawn expert subagent, parse JSON reply, fallback chain
  blockers.ts               # BlockerError class + exit formatter

src/cli/commands/
  bench.ts                  # chanakya bench fetch|show|clear|categories|resolve
  select.ts                 # chanakya select --intent --effort [--json|--refresh|--no-expert]
  decisions.ts              # chanakya decisions list|clear

skills/
  model-router.md           # expert prompt
```

Modified:
```
src/agents/registry.ts      # add benchAlias? + agents.d/ merge; strip effort/intent maps from buildDefaults (move to config seed file)
src/agents/index.ts         # hook selectModel() into existing selectAgent()
src/cli/index.ts            # register new CLI commands
tests/                      # test files per task
```

Config files (user-editable, not committed; `~/.chanakya/` gitignored):
```
~/.chanakya/config.json
~/.chanakya/aliases.json
~/.chanakya/agents.d/*.json
~/.chanakya/bench-cache.json
~/.chanakya/decision-cache.json
```

---

## Conventions

- Every task ends with `npm run build && npm test -- <relevant>` green, then commit.
- Branch naming: `feat/p34-<short-desc>` (see `project_chanakya_phase11_github_hygiene`).
- Commit messages: Conventional Commits.
- **No agent/model-id string literals** in `src/agents/` or `src/bench/`. Test fixtures excepted but only under `tests/fixtures/`.
- TDD order: failing test → minimal impl → passing test → commit.

---

## Task 1: BenchProvider interface + types

**Files:**
- Create: `src/bench/types.ts`
- Create: `tests/bench/types.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/bench/types.test.ts
import { describe, it, expect } from 'vitest'
import type { BenchProvider, BenchRecord, CategoryScores } from '../../src/bench/types'

describe('bench types', () => {
  it('CategoryScores maps string → number in [0,1]', () => {
    const cs: CategoryScores = { coding: 0.73, reasoning: 0.61 }
    expect(cs.coding).toBeGreaterThanOrEqual(0)
    expect(cs.coding).toBeLessThanOrEqual(1)
  })
  it('BenchRecord carries alias + scores + categoryScores + fetchedAt', () => {
    const rec: BenchRecord = {
      alias: 'fake-model',
      scores: { 'bench-x': 0.5 },
      categoryScores: { coding: 0.5 },
      fetchedAt: new Date().toISOString(),
      meta: { input_price_per_m: 2_000_000, open_weight: false }
    }
    expect(rec.alias).toBe('fake-model')
  })
  it('BenchProvider has name, fetchBenches, listCategories', () => {
    const p: BenchProvider = {
      name: 'stub',
      async fetchBenches(_ids) { return [] },
      async listCategories() { return [] },
    }
    expect(p.name).toBe('stub')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/bench/types.test.ts`
Expected: FAIL — module `'../../src/bench/types'` not found.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/bench/types.ts
export type CategoryScores = Record<string, number>

export interface BenchRecordMeta {
  input_price_per_m?: number
  output_price_per_m?: number
  open_weight?: boolean
  context_window?: number | null
  modalities?: string[]
  organization?: string
}

export interface BenchRecord {
  alias: string
  scores: Record<string, number>         // benchmark_id → normalized score in [0,1]
  categoryScores: CategoryScores          // category → mean of that category's benchmark scores
  fetchedAt: string                       // ISO timestamp
  meta: BenchRecordMeta
}

export interface BenchProviderConfig {
  name: string
  baseUrl: string
  apiKey: string
  timeoutMs?: number
}

export interface BenchProvider {
  name: string
  fetchBenches(aliases: string[]): Promise<BenchRecord[]>
  listCategories(): Promise<string[]>
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/bench/types.test.ts`
Expected: PASS (3/3).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-bench-types
git add src/bench/types.ts tests/bench/types.test.ts
git commit -m "feat(bench): BenchProvider interface + BenchRecord types"
```

---

## Task 2: ZeroevalProvider HTTP impl + recorded fixture

**Files:**
- Create: `src/bench/zeroeval-provider.ts`
- Create: `tests/fixtures/zeroeval-scores-sample.json`
- Create: `tests/fixtures/zeroeval-benchmarks-coding.json`
- Create: `tests/bench/zeroeval-provider.test.ts`

- [ ] **Step 1: Capture fixtures from live API**

```bash
mkdir -p tests/fixtures
/usr/bin/curl -sS -H "Authorization: Bearer $CHANAKYA_LLM_STATS_KEY" \
  "https://api.zeroeval.com/stats/v1/benchmarks?category=coding" \
  > tests/fixtures/zeroeval-benchmarks-coding.json
/usr/bin/curl -sS -H "Authorization: Bearer $CHANAKYA_LLM_STATS_KEY" \
  "https://api.zeroeval.com/stats/v1/scores?model_id=claude-opus-4-6" \
  > tests/fixtures/zeroeval-scores-sample.json
```

(Committed fixtures are one of only two places an agent/model id may appear in the repo.)

- [ ] **Step 2: Write the failing test**

```ts
// tests/bench/zeroeval-provider.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ZeroevalProvider } from '../../src/bench/zeroeval-provider'

describe('ZeroevalProvider', () => {
  const sample = JSON.parse(
    await fs.readFile(path.join('tests/fixtures/zeroeval-scores-sample.json'), 'utf-8')
  )
  const benches = JSON.parse(
    await fs.readFile(path.join('tests/fixtures/zeroeval-benchmarks-coding.json'), 'utf-8')
  )

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/scores?')) return new Response(JSON.stringify(sample), { status: 200 })
      if (url.includes('/benchmarks?')) return new Response(JSON.stringify(benches), { status: 200 })
      return new Response('', { status: 404 })
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  const provider = new ZeroevalProvider({ name: 'zeroeval', baseUrl: 'https://api.zeroeval.com', apiKey: 'k' })

  it('fetchBenches normalizes scores to [0,1]', async () => {
    const recs = await provider.fetchBenches(['claude-opus-4-6'])
    expect(recs.length).toBeGreaterThan(0)
    for (const r of recs) {
      for (const s of Object.values(r.scores)) {
        expect(s).toBeGreaterThanOrEqual(0)
        expect(s).toBeLessThanOrEqual(1)
      }
    }
  })

  it('fetchBenches drops raw scores with null normalized_score', async () => {
    const recs = await provider.fetchBenches(['claude-opus-4-6'])
    const all = recs.flatMap(r => Object.values(r.scores))
    expect(all.every(v => Number.isFinite(v) && v <= 1)).toBe(true)
  })

  it('listCategories returns distinct category names', async () => {
    const cats = await provider.listCategories()
    expect(cats.length).toBeGreaterThan(0)
    expect(new Set(cats).size).toBe(cats.length)
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/bench/zeroeval-provider.test.ts`
Expected: FAIL — `ZeroevalProvider` not exported.

- [ ] **Step 4: Implement**

```ts
// src/bench/zeroeval-provider.ts
import type { BenchProvider, BenchProviderConfig, BenchRecord, CategoryScores } from './types'

type RawScore = {
  model_id: string
  benchmark_id: string
  category: string
  score: number
  normalized_score: number | null
  max_score: number
}

export class ZeroevalProvider implements BenchProvider {
  readonly name: string
  constructor(private cfg: BenchProviderConfig) {
    this.name = cfg.name
  }

  private async get<T>(pathAndQuery: string): Promise<T> {
    const url = `${this.cfg.baseUrl}${pathAndQuery}`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.cfg.apiKey}` },
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
    })
    if (!res.ok) throw new Error(`zeroeval ${res.status} ${url}`)
    return (await res.json()) as T
  }

  async fetchBenches(aliases: string[]): Promise<BenchRecord[]> {
    const out: BenchRecord[] = []
    for (const alias of aliases) {
      let rawScores: { scores: RawScore[] }
      let rawModel: any
      try {
        rawScores = await this.get(`/stats/v1/scores?model_id=${encodeURIComponent(alias)}`)
        rawModel = await this.get(`/stats/v1/models/${encodeURIComponent(alias)}`)
      } catch {
        continue
      }

      const scores: Record<string, number> = {}
      const byCategory: Record<string, number[]> = {}
      for (const s of rawScores.scores) {
        const norm = s.normalized_score ?? (s.max_score ? s.score / s.max_score : null)
        if (norm === null || !Number.isFinite(norm) || norm < 0 || norm > 1) continue
        scores[s.benchmark_id] = norm
        ;(byCategory[s.category] ??= []).push(norm)
      }
      const categoryScores: CategoryScores = {}
      for (const [c, arr] of Object.entries(byCategory)) {
        categoryScores[c] = arr.reduce((a, b) => a + b, 0) / arr.length
      }

      const topProvider = rawModel?.providers?.[0] ?? {}
      out.push({
        alias,
        scores,
        categoryScores,
        fetchedAt: new Date().toISOString(),
        meta: {
          input_price_per_m: topProvider.input_price_per_m,
          output_price_per_m: topProvider.output_price_per_m,
          open_weight: rawModel?.open_weight,
          context_window: rawModel?.context_window ?? null,
          modalities: rawModel?.modalities ?? [],
          organization: rawModel?.organization?.id,
        },
      })
    }
    return out
  }

  async listCategories(): Promise<string[]> {
    // Enumerate via a small set of seed categories; ZeroEval filters by one category at a time.
    // Seed list comes from config, not from code — but we can synthesize from already-seen scores.
    // Fallback strategy: try a known-broad set and union the categories returned.
    const seeds = ['coding', 'reasoning', 'math', 'agents', 'multimodal']
    const cats = new Set<string>()
    for (const seed of seeds) {
      try {
        const r = await this.get<{ benchmarks: { categories: string[] }[] }>(
          `/stats/v1/benchmarks?category=${seed}`
        )
        for (const b of r.benchmarks) for (const c of b.categories) cats.add(c)
      } catch { /* ignore */ }
    }
    return [...cats]
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/bench/zeroeval-provider.test.ts`
Expected: PASS (3/3).

- [ ] **Step 6: Commit**

```bash
git checkout -b feat/p34-zeroeval-provider
git add src/bench/zeroeval-provider.ts tests/bench/zeroeval-provider.test.ts tests/fixtures/zeroeval-*.json
git commit -m "feat(bench): ZeroevalProvider impl with recorded fixtures"
```

---

## Task 3: Bench cache with TTL

**Files:**
- Create: `src/bench/cache.ts`
- Create: `tests/bench/cache.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/bench/cache.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadBenchCache, saveBenchCache, isFresh } from '../../src/bench/cache'
import type { BenchRecord } from '../../src/bench/types'

describe('bench cache', () => {
  const home = fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-cache-'))
  let dir: string
  beforeEach(async () => {
    dir = await home
    process.env.CHANAKYA_HOME = dir
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(dir, { recursive: true, force: true })
  })

  const rec: BenchRecord = {
    alias: 'm1',
    scores: { b: 0.5 },
    categoryScores: { coding: 0.5 },
    fetchedAt: new Date().toISOString(),
    meta: {},
  }

  it('load returns {} when missing', async () => {
    const c = await loadBenchCache()
    expect(c).toEqual({})
  })
  it('save then load round-trips', async () => {
    await saveBenchCache({ m1: rec })
    expect(await loadBenchCache()).toEqual({ m1: rec })
  })
  it('isFresh true within TTL', () => {
    expect(isFresh(rec, 24)).toBe(true)
  })
  it('isFresh false after TTL', () => {
    const old = { ...rec, fetchedAt: new Date(Date.now() - 8 * 86400_000).toISOString() }
    expect(isFresh(old, 7 * 24)).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/bench/cache.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// src/bench/cache.ts
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BenchRecord } from './types'

export type BenchCache = Record<string, BenchRecord> // keyed by alias

function cachePath(): string {
  const home = process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
  return path.join(home, 'bench-cache.json')
}

export async function loadBenchCache(): Promise<BenchCache> {
  try {
    const raw = await fs.readFile(cachePath(), 'utf-8')
    return JSON.parse(raw) as BenchCache
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {}
    throw err
  }
}

export async function saveBenchCache(cache: BenchCache): Promise<void> {
  const p = cachePath()
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, JSON.stringify(cache, null, 2), 'utf-8')
}

export function isFresh(rec: BenchRecord, ttlHours: number): boolean {
  const ageMs = Date.now() - new Date(rec.fetchedAt).getTime()
  return ageMs < ttlHours * 3_600_000
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/bench/cache.test.ts`
Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-bench-cache
git add src/bench/cache.ts tests/bench/cache.test.ts
git commit -m "feat(bench): cache with TTL at ~/.chanakya/bench-cache.json"
```

---

## Task 4: Alias resolution pipeline

**Files:**
- Create: `src/bench/resolve.ts`
- Create: `tests/bench/resolve.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/bench/resolve.test.ts
import { describe, it, expect } from 'vitest'
import { resolveAlias } from '../../src/bench/resolve'

describe('resolveAlias', () => {
  const providerProbe = async (id: string) => {
    // pretend the provider exposes only a small known set
    const known = new Set(['model-a', 'model-b', 'model-cheap'])
    return known.has(id)
  }
  const userAliases: Record<string, string> = { 'our-x': 'model-b' }

  it('user file overrides everything', async () => {
    const r = await resolveAlias('our-x', 'identity', userAliases, providerProbe)
    expect(r).toEqual({ alias: 'model-b', source: 'user' })
  })
  it('exact match', async () => {
    const r = await resolveAlias('model-a', 'identity', {}, providerProbe)
    expect(r).toEqual({ alias: 'model-a', source: 'exact' })
  })
  it('strip-prefix strategy matches underlying provider id', async () => {
    const r = await resolveAlias('wrapper-model-a', 'strip-prefix:wrapper-', {}, providerProbe)
    expect(r).toEqual({ alias: 'model-a', source: 'heuristic' })
  })
  it('returns null when nothing matches', async () => {
    const r = await resolveAlias('totally-unknown', 'identity', {}, providerProbe)
    expect(r).toEqual({ alias: null, source: 'none' })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/bench/resolve.test.ts`
Expected: FAIL — not implemented.

- [ ] **Step 3: Implement**

```ts
// src/bench/resolve.ts
export type AliasStrategy = 'identity' | 'explicit' | `strip-prefix:${string}` | `strip-suffix:${string}`

export interface AliasResolution {
  alias: string | null
  source: 'user' | 'exact' | 'heuristic' | 'fuzzy' | 'none'
}

export async function resolveAlias(
  ourId: string,
  strategy: AliasStrategy,
  userAliases: Record<string, string>,
  probe: (id: string) => Promise<boolean>,
): Promise<AliasResolution> {
  if (ourId in userAliases) return { alias: userAliases[ourId], source: 'user' }
  if (strategy === 'explicit') return { alias: null, source: 'none' }

  if (await probe(ourId)) return { alias: ourId, source: 'exact' }

  if (strategy.startsWith('strip-prefix:')) {
    const p = strategy.slice('strip-prefix:'.length)
    if (ourId.startsWith(p)) {
      const stripped = ourId.slice(p.length)
      if (await probe(stripped)) return { alias: stripped, source: 'heuristic' }
    }
  }
  if (strategy.startsWith('strip-suffix:')) {
    const s = strategy.slice('strip-suffix:'.length)
    if (ourId.endsWith(s)) {
      const stripped = ourId.slice(0, -s.length)
      if (await probe(stripped)) return { alias: stripped, source: 'heuristic' }
    }
  }

  // Date-suffix heuristic: /-\d{8}$/
  const dateless = ourId.replace(/-\d{8}$/, '')
  if (dateless !== ourId && (await probe(dateless))) {
    return { alias: dateless, source: 'heuristic' }
  }

  return { alias: null, source: 'none' }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/bench/resolve.test.ts`
Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-alias-resolve
git add src/bench/resolve.ts tests/bench/resolve.test.ts
git commit -m "feat(bench): alias resolution pipeline (user → exact → heuristic → null)"
```

---

## Task 5: Registry extension + agents.d drop-in

**Files:**
- Modify: `src/agents/registry.ts` — add `benchAlias?`, `aliasStrategy?` to entries; load `~/.chanakya/agents.d/*.json`
- Create: `tests/agents/registry-dropin.test.ts`
- Create: `tests/fixtures/agents-d/stub-agent.json`

- [ ] **Step 1: Write the failing test**

```ts
// tests/agents/registry-dropin.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadRegistry } from '../../src/agents/registry'

describe('agents.d drop-in', () => {
  let home: string
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-reg-'))
    process.env.CHANAKYA_HOME = home
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('loads agent from ~/.chanakya/agents.d/*.json', async () => {
    await fs.mkdir(path.join(home, 'agents.d'), { recursive: true })
    await fs.writeFile(
      path.join(home, 'agents.d', 'stub.json'),
      JSON.stringify({
        name: 'stub', cli: 'stub-cli', checkAvailable: 'stub-cli --version',
        quotaCheckCmd: null, aliasStrategy: 'identity',
        models: [{ id: 'stub-model-1', effort: 'medium', intents: ['coding'] }]
      })
    )
    const reg = await loadRegistry()
    expect(reg.agents.find(a => a.name === 'stub')).toBeDefined()
  })

  it('drop-in agent can appear alongside built-in seeds', async () => {
    await fs.mkdir(path.join(home, 'agents.d'), { recursive: true })
    await fs.writeFile(
      path.join(home, 'agents.d', 'stub.json'),
      JSON.stringify({
        name: 'stub2', cli: 'stub2', checkAvailable: 'true', quotaCheckCmd: null,
        models: [{ id: 'stub-a', effort: 'low', intents: ['coding'] }]
      })
    )
    const reg = await loadRegistry()
    expect(reg.agents.length).toBeGreaterThanOrEqual(1)
    expect(reg.agents.some(a => a.name === 'stub2')).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/agents/registry-dropin.test.ts`
Expected: FAIL — drop-in loader not implemented; `CHANAKYA_HOME` not honored.

- [ ] **Step 3: Modify `src/agents/registry.ts`**

Add:
```ts
// near top
import type { AliasStrategy } from '../bench/resolve'

export interface RegistryModelEntry {
  id: string
  effort: Effort
  intents: string[]          // relaxed from fixed enum; user-defined intents allowed
  benchAlias?: string
}

export interface AgentConfig {
  name: string
  cli: string
  checkAvailable: string
  quotaCheckCmd: string | null
  quotaErrorPattern?: string
  quotaCheckTTLHours?: number
  aliasStrategy?: AliasStrategy
  authConfig?: { envVar: string; envValue: string }
  models: RegistryModelEntry[]
}

function chanakyaHome(): string {
  return process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
}
const MODELS_JSON_PATH = () => path.join(chanakyaHome(), 'models.json')
const AGENTS_D_PATH    = () => path.join(chanakyaHome(), 'agents.d')

async function loadDropIns(): Promise<AgentConfig[]> {
  const dir = AGENTS_D_PATH()
  try {
    const names = await fs.readdir(dir)
    const out: AgentConfig[] = []
    for (const n of names.filter(n => n.endsWith('.json'))) {
      const raw = await fs.readFile(path.join(dir, n), 'utf-8')
      out.push(JSON.parse(raw) as AgentConfig)
    }
    return out
  } catch (err: any) {
    if (err?.code === 'ENOENT') return []
    throw err
  }
}

export async function loadRegistry(): Promise<Registry> {
  const modelsPath = MODELS_JSON_PATH()
  let base: Registry
  try {
    base = JSON.parse(await fs.readFile(modelsPath, 'utf-8'))
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
    base = buildDefaults()
    await fs.mkdir(path.dirname(modelsPath), { recursive: true })
    await fs.writeFile(modelsPath, JSON.stringify(base, null, 2), 'utf-8')
  }

  const dropIns = await loadDropIns()
  const byName = new Map(base.agents.map(a => [a.name, a]))
  for (const d of dropIns) byName.set(d.name, d)  // drop-in wins
  return { agents: [...byName.values()] }
}
```

Leave `buildDefaults()` as-is for now (it still ships hardcoded maps — Task 15 moves them to a seed file).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/agents/registry-dropin.test.ts`
Expected: PASS (2/2).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-registry-dropin
git add src/agents/registry.ts tests/agents/registry-dropin.test.ts
git commit -m "feat(registry): agents.d/ drop-in + CHANAKYA_HOME override + Intent as string"
```

---

## Task 6: ParamScorer types + AvailabilityScorer + QuotaScorer

**Files:**
- Create: `src/agents/scorers/types.ts`
- Create: `src/agents/scorers/availability.ts`
- Create: `src/agents/scorers/quota.ts`
- Create: `tests/agents/scorers/hard-filters.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/agents/scorers/hard-filters.test.ts
import { describe, it, expect } from 'vitest'
import { availabilityScorer } from '../../../src/agents/scorers/availability'
import { quotaScorer } from '../../../src/agents/scorers/quota'
import { HARD_FILTER_WEIGHT } from '../../../src/agents/scorers/types'

const model: any = { agent: 'x', id: 'y', available: true, quotaOk: true }

describe('hard filters', () => {
  it('availabilityScorer returns 1 when available, 0 otherwise; weight=HARD', () => {
    expect(availabilityScorer.weight).toBe(HARD_FILTER_WEIGHT)
    expect(availabilityScorer.score({ ...model, available: true }, {} as any)).toBe(1)
    expect(availabilityScorer.score({ ...model, available: false }, {} as any)).toBe(0)
  })
  it('quotaScorer returns 1 when quotaOk, 0 otherwise; weight=HARD', () => {
    expect(quotaScorer.weight).toBe(HARD_FILTER_WEIGHT)
    expect(quotaScorer.score({ ...model, quotaOk: true }, {} as any)).toBe(1)
    expect(quotaScorer.score({ ...model, quotaOk: false }, {} as any)).toBe(0)
  })
})
```

- [ ] **Step 2: Run to verify fail**

Run: `npx vitest run tests/agents/scorers/hard-filters.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement**

```ts
// src/agents/scorers/types.ts
import type { BenchRecord } from '../../bench/types'
import type { RegistryModelEntry } from '../registry'

export const HARD_FILTER_WEIGHT = Number.POSITIVE_INFINITY

export interface EnrichedModel {
  agent: string
  id: string
  effort: RegistryModelEntry['effort']
  intents: string[]
  benchAlias?: string
  available: boolean
  quotaOk: boolean
  bench: BenchRecord | null
}

export interface SelectionCtx {
  intent?: string
  effort?: RegistryModelEntry['effort']
  constraints?: Record<string, unknown>
  intentBenchCategories: string[]   // resolved from config
  priorityRules: PriorityRule[]
}

export interface PriorityRule {
  name: string
  match: {
    agent?: string
    org?: string
    modelIdGlob?: string
    maxInputPricePerM?: number
    maxOutputPricePerM?: number
    open_weight?: boolean
    minContextWindow?: number
    modality?: string
  }
  boost: number
}

export interface ParamScorer {
  name: string
  weight: number
  score(model: EnrichedModel, ctx: SelectionCtx): number | null
}
```

```ts
// src/agents/scorers/availability.ts
import { HARD_FILTER_WEIGHT, type ParamScorer } from './types'
export const availabilityScorer: ParamScorer = {
  name: 'availability',
  weight: HARD_FILTER_WEIGHT,
  score: (m) => (m.available ? 1 : 0),
}
```

```ts
// src/agents/scorers/quota.ts
import { HARD_FILTER_WEIGHT, type ParamScorer } from './types'
export const quotaScorer: ParamScorer = {
  name: 'quota',
  weight: HARD_FILTER_WEIGHT,
  score: (m) => (m.quotaOk ? 1 : 0),
}
```

- [ ] **Step 4: Run to verify pass**

Run: `npx vitest run tests/agents/scorers/hard-filters.test.ts`
Expected: PASS (2/2).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-scorer-base
git add src/agents/scorers/ tests/agents/scorers/hard-filters.test.ts
git commit -m "feat(scorers): ParamScorer types + availability + quota hard filters"
```

---

## Task 7: EffortScorer

**Files:**
- Create: `src/agents/scorers/effort.ts`
- Create: `tests/agents/scorers/effort.test.ts`

- [ ] **Step 1: Write failing test**

```ts
// tests/agents/scorers/effort.test.ts
import { describe, it, expect } from 'vitest'
import { effortScorer } from '../../../src/agents/scorers/effort'
import { EFFORT_ORDER } from '../../../src/agents/registry'

describe('effortScorer', () => {
  it('exact match scores 1', () => {
    const m: any = { effort: 'medium' }
    const ctx: any = { effort: 'medium' }
    expect(effortScorer.score(m, ctx)).toBe(1)
  })
  it('max distance (low vs max) scores 0', () => {
    expect(effortScorer.score({ effort: 'low' } as any, { effort: 'max' } as any)).toBe(0)
  })
  it('null when ctx.effort missing', () => {
    expect(effortScorer.score({ effort: 'low' } as any, {} as any)).toBeNull()
  })
  it('distance 2 of 4 → 0.5', () => {
    const m: any = { effort: 'low' }      // idx 0
    const ctx: any = { effort: 'high' }   // idx 2
    expect(effortScorer.score(m, ctx)).toBeCloseTo(0.5, 5)
  })
})
```

- [ ] **Step 2: Run to fail**: `npx vitest run tests/agents/scorers/effort.test.ts`

- [ ] **Step 3: Implement**

```ts
// src/agents/scorers/effort.ts
import { EFFORT_ORDER } from '../registry'
import type { ParamScorer } from './types'

export const effortScorer: ParamScorer = {
  name: 'effort',
  weight: 1.0,
  score(m, ctx) {
    if (!ctx.effort) return null
    const mi = EFFORT_ORDER.indexOf(m.effort)
    const ci = EFFORT_ORDER.indexOf(ctx.effort)
    if (mi < 0 || ci < 0) return null
    const max = EFFORT_ORDER.length - 1
    return 1 - Math.abs(mi - ci) / max
  },
}
```

- [ ] **Step 4: Run to pass**: same command → PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-scorer-effort
git add src/agents/scorers/effort.ts tests/agents/scorers/effort.test.ts
git commit -m "feat(scorers): EffortScorer — linear distance across 5 tiers"
```

---

## Task 8: BenchScorer (intent→categories composite)

**Files:**
- Create: `src/agents/scorers/bench.ts`
- Create: `tests/agents/scorers/bench.test.ts`

- [ ] **Step 1: Write failing test**

```ts
// tests/agents/scorers/bench.test.ts
import { describe, it, expect } from 'vitest'
import { benchScorer } from '../../../src/agents/scorers/bench'

describe('benchScorer', () => {
  const m: any = {
    bench: { categoryScores: { coding: 0.8, reasoning: 0.6 }, scores: {}, meta: {}, alias: 'x', fetchedAt: '' }
  }
  it('mean across requested categories', () => {
    expect(benchScorer.score(m, { intentBenchCategories: ['coding', 'reasoning'] } as any)).toBeCloseTo(0.7)
  })
  it('single category', () => {
    expect(benchScorer.score(m, { intentBenchCategories: ['coding'] } as any)).toBe(0.8)
  })
  it('null if no category matches cached bench', () => {
    expect(benchScorer.score(m, { intentBenchCategories: ['image'] } as any)).toBeNull()
  })
  it('null if bench is null', () => {
    expect(benchScorer.score({ bench: null } as any, { intentBenchCategories: ['coding'] } as any)).toBeNull()
  })
  it('null if no categories requested', () => {
    expect(benchScorer.score(m, { intentBenchCategories: [] } as any)).toBeNull()
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/scorers/bench.ts
import type { ParamScorer } from './types'

export const benchScorer: ParamScorer = {
  name: 'bench',
  weight: 2.0,
  score(m, ctx) {
    if (!m.bench || !ctx.intentBenchCategories?.length) return null
    const picks: number[] = []
    for (const c of ctx.intentBenchCategories) {
      const v = m.bench.categoryScores[c]
      if (typeof v === 'number') picks.push(v)
    }
    if (picks.length === 0) return null
    return picks.reduce((a, b) => a + b, 0) / picks.length
  },
}
```

- [ ] **Step 4: Run to pass**: PASS (5/5).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-scorer-bench
git add src/agents/scorers/bench.ts tests/agents/scorers/bench.test.ts
git commit -m "feat(scorers): BenchScorer — mean of intent-mapped category scores"
```

---

## Task 9: PriorityScorer w/ predicates

**Files:**
- Create: `src/agents/scorers/priority.ts`
- Create: `tests/agents/scorers/priority.test.ts`

- [ ] **Step 1: Write failing test**

```ts
// tests/agents/scorers/priority.test.ts
import { describe, it, expect } from 'vitest'
import { priorityScorer, matchRule, BLOCKLIST_THRESHOLD } from '../../../src/agents/scorers/priority'

const cheapModel: any = {
  agent: 'a1', id: 'm-cheap',
  bench: { meta: { input_price_per_m: 1_000_000, open_weight: false, context_window: 100_000 } }
}
const expensive: any = {
  agent: 'a1', id: 'm-exp',
  bench: { meta: { input_price_per_m: 8_000_000, open_weight: false, context_window: 100_000 } }
}

describe('priorityScorer', () => {
  it('prefer-cheap boosts cheap only', () => {
    const rules = [{ name: 'c', match: { maxInputPricePerM: 2_000_000 }, boost: 0.2 }]
    expect(priorityScorer.score(cheapModel, { priorityRules: rules } as any)).toBeCloseTo(0.2)
    expect(priorityScorer.score(expensive, { priorityRules: rules } as any)).toBeNull()
  })
  it('blocklist rule returns < BLOCKLIST_THRESHOLD', () => {
    const rules = [{ name: 'bl', match: { agent: 'a1' }, boost: -9999 }]
    const s = priorityScorer.score(cheapModel, { priorityRules: rules } as any)
    expect(s!).toBeLessThan(BLOCKLIST_THRESHOLD)
  })
  it('no rules matching → null', () => {
    expect(priorityScorer.score(cheapModel, { priorityRules: [] } as any)).toBeNull()
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/scorers/priority.ts
import type { ParamScorer, PriorityRule, EnrichedModel } from './types'

export const BLOCKLIST_THRESHOLD = -1000

export function matchRule(m: EnrichedModel, r: PriorityRule): boolean {
  const meta = m.bench?.meta ?? {}
  const tests: boolean[] = []
  if (r.match.agent != null) tests.push(m.agent === r.match.agent)
  if (r.match.org != null) tests.push(meta.organization === r.match.org)
  if (r.match.modelIdGlob != null) {
    const re = new RegExp('^' + r.match.modelIdGlob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
    tests.push(re.test(m.id))
  }
  if (r.match.maxInputPricePerM != null) {
    tests.push((meta.input_price_per_m ?? Infinity) <= r.match.maxInputPricePerM)
  }
  if (r.match.maxOutputPricePerM != null) {
    tests.push((meta.output_price_per_m ?? Infinity) <= r.match.maxOutputPricePerM)
  }
  if (r.match.open_weight != null) tests.push(meta.open_weight === r.match.open_weight)
  if (r.match.minContextWindow != null) {
    tests.push((meta.context_window ?? 0) >= r.match.minContextWindow)
  }
  if (r.match.modality != null) {
    tests.push(Array.isArray(meta.modalities) && meta.modalities.includes(r.match.modality))
  }
  return tests.length > 0 && tests.every(Boolean)
}

export const priorityScorer: ParamScorer = {
  name: 'priority',
  weight: 1.5,
  score(m, ctx) {
    if (!ctx.priorityRules?.length) return null
    let sum = 0
    let any = false
    for (const r of ctx.priorityRules) {
      if (matchRule(m, r)) {
        sum += r.boost
        any = true
      }
    }
    if (!any) return null
    return sum
  },
}
```

- [ ] **Step 4: Run to pass**: PASS (3/3).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-scorer-priority
git add src/agents/scorers/priority.ts tests/agents/scorers/priority.test.ts
git commit -m "feat(scorers): PriorityScorer with 8-predicate rules + blocklist"
```

---

## Task 10: Scorer registry + integrated getBenches

**Files:**
- Create: `src/agents/scorers/registry.ts`
- Create: `src/bench/index.ts`
- Create: `tests/agents/scorers/registry.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/scorers/registry.test.ts
import { describe, it, expect } from 'vitest'
import { SCORERS } from '../../../src/agents/scorers/registry'

describe('scorer registry', () => {
  it('contains availability, quota, effort, bench, priority in that order', () => {
    expect(SCORERS.map(s => s.name)).toEqual(['availability', 'quota', 'effort', 'bench', 'priority'])
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/scorers/registry.ts
import { availabilityScorer } from './availability'
import { quotaScorer } from './quota'
import { effortScorer } from './effort'
import { benchScorer } from './bench'
import { priorityScorer } from './priority'
import type { ParamScorer } from './types'

export const SCORERS: ParamScorer[] = [
  availabilityScorer,
  quotaScorer,
  effortScorer,
  benchScorer,
  priorityScorer,
]
```

```ts
// src/bench/index.ts
import { loadBenchCache, saveBenchCache, isFresh, type BenchCache } from './cache'
import type { BenchProvider, BenchRecord } from './types'

export async function getBenches(
  provider: BenchProvider,
  aliases: string[],
  ttlHours: number,
): Promise<BenchCache> {
  const cache = await loadBenchCache()
  const stale = aliases.filter(a => !cache[a] || !isFresh(cache[a]!, ttlHours))
  if (stale.length) {
    const fresh = await provider.fetchBenches(stale)
    for (const r of fresh) cache[r.alias] = r
    await saveBenchCache(cache)
  }
  return cache
}
```

- [ ] **Step 4: Run to pass**

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-scorers-registry
git add src/agents/scorers/registry.ts src/bench/index.ts tests/agents/scorers/registry.test.ts
git commit -m "feat(scorers): registry ordering + getBenches cache glue"
```

---

## Task 11: Decision cache

**Files:**
- Create: `src/agents/decision-cache.ts`
- Create: `tests/agents/decision-cache.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/decision-cache.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { hashContext, loadDecisions, saveDecisions, putDecision, getFreshDecision } from '../../src/agents/decision-cache'

describe('decision-cache', () => {
  let home: string
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-dec-'))
    process.env.CHANAKYA_HOME = home
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })
  it('hash is stable across key order', () => {
    const a = hashContext({ intent: 'coding', effort: 'medium', agents: ['b', 'a'] })
    const b = hashContext({ agents: ['a', 'b'], effort: 'medium', intent: 'coding' })
    expect(a).toBe(b)
  })
  it('getFreshDecision hits cache within TTL', async () => {
    const key = hashContext({ intent: 'coding' })
    const dec = { agent: 'x', model: 'y', reason: 'z', source: 'expert' as const }
    await putDecision(key, dec)
    const got = await getFreshDecision(key, 24)
    expect(got).toMatchObject(dec)
  })
  it('getFreshDecision returns null after TTL', async () => {
    const key = hashContext({ intent: 'coding' })
    const all = { [key]: { decision: { agent: 'x', model: 'y', reason: 'z', source: 'expert' as const }, at: new Date(Date.now() - 48 * 3600_000).toISOString() } }
    await saveDecisions(all)
    expect(await getFreshDecision(key, 24)).toBeNull()
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/decision-cache.ts
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export interface Decision {
  agent: string
  model: string
  reason: string
  source: 'expert' | 'expert-cache' | 'deterministic-fallback'
}

interface Stored { decision: Decision; at: string }
export type DecisionCache = Record<string, Stored>

function home(): string {
  return process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
}
const cachePath = () => path.join(home(), 'decision-cache.json')

function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + [...v].sort().map(canonical).join(',') + ']'
  if (v && typeof v === 'object') {
    const ks = Object.keys(v as object).sort()
    return '{' + ks.map(k => JSON.stringify(k) + ':' + canonical((v as any)[k])).join(',') + '}'
  }
  return JSON.stringify(v)
}

export function hashContext(ctx: unknown): string {
  return crypto.createHash('sha256').update(canonical(ctx)).digest('hex')
}

export async function loadDecisions(): Promise<DecisionCache> {
  try { return JSON.parse(await fs.readFile(cachePath(), 'utf-8')) }
  catch (e: any) { if (e?.code === 'ENOENT') return {}; throw e }
}

export async function saveDecisions(c: DecisionCache): Promise<void> {
  const p = cachePath()
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, JSON.stringify(c, null, 2), 'utf-8')
}

export async function putDecision(key: string, decision: Decision): Promise<void> {
  const c = await loadDecisions()
  c[key] = { decision, at: new Date().toISOString() }
  await saveDecisions(c)
}

export async function getFreshDecision(key: string, ttlHours: number): Promise<Decision | null> {
  const c = await loadDecisions()
  const s = c[key]
  if (!s) return null
  const ageMs = Date.now() - new Date(s.at).getTime()
  if (ageMs >= ttlHours * 3_600_000) return null
  return { ...s.decision, source: 'expert-cache' }
}
```

- [ ] **Step 4: Run to pass**: PASS (3/3).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-decision-cache
git add src/agents/decision-cache.ts tests/agents/decision-cache.test.ts
git commit -m "feat(agents): decision cache with stable context hashing"
```

---

## Task 12: Blockers module

**Files:**
- Create: `src/agents/blockers.ts`
- Create: `tests/agents/blockers.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/blockers.test.ts
import { describe, it, expect } from 'vitest'
import { BlockerError, type BlockerCode } from '../../src/agents/blockers'

describe('BlockerError', () => {
  it('carries a code + formatted message', () => {
    const e = new BlockerError('no-agents-available', { configured: 3, available: 0 })
    expect(e.code).toBe('no-agents-available')
    expect(e.message).toMatch(/blocker:/)
  })
  it('has a known set of codes', () => {
    const codes: BlockerCode[] = [
      'config-missing', 'api-key-missing', 'no-agents-available',
      'all-quota-exhausted', 'expert-and-deterministic-both-fail',
      'no-scoring-signal', 'unknown-intent',
    ]
    for (const c of codes) expect(new BlockerError(c, {}).code).toBe(c)
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/blockers.ts
export type BlockerCode =
  | 'config-missing'
  | 'api-key-missing'
  | 'no-agents-available'
  | 'all-quota-exhausted'
  | 'expert-and-deterministic-both-fail'
  | 'no-scoring-signal'
  | 'unknown-intent'

const MESSAGES: Record<BlockerCode, (ctx: any) => string> = {
  'config-missing': () => "blocker: ~/.chanakya/config.json missing; run 'chanakya config init'",
  'api-key-missing': () => "blocker: bench provider API key missing; set $CHANAKYA_LLM_STATS_KEY or config.benchProvider.apiKey",
  'no-agents-available': (c) => `blocker: no coding-agent CLI available (checked ${c.configured ?? '?'}); install one or add ~/.chanakya/agents.d/<your>.json`,
  'all-quota-exhausted': (c) => `blocker: all agents quota-exhausted; next reset ${c.nextReset ?? 'unknown'}`,
  'expert-and-deterministic-both-fail': () => 'blocker: expert unreachable AND no candidate survived hard filters',
  'no-scoring-signal': () => "blocker: no scoring signal — run 'chanakya bench fetch' or set ~/.chanakya/aliases.json",
  'unknown-intent': (c) => `blocker: intent '${c.intent}' not configured; known: ${(c.known ?? []).join(', ')}`,
}

export class BlockerError extends Error {
  constructor(public readonly code: BlockerCode, public readonly ctx: Record<string, unknown>) {
    super(MESSAGES[code](ctx))
    this.name = 'BlockerError'
  }
}
```

- [ ] **Step 4: Run to pass**

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-blockers
git add src/agents/blockers.ts tests/agents/blockers.test.ts
git commit -m "feat(agents): BlockerError class with seven typed blocker codes"
```

---

## Task 13: Expert router (subprocess spawn + recursion guard)

**Files:**
- Create: `src/agents/router-expert.ts`
- Create: `skills/model-router.md`
- Create: `tests/agents/router-expert.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/router-expert.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { askExpert } from '../../src/agents/router-expert'

describe('askExpert', () => {
  let origSpawn: any
  beforeEach(() => {
    origSpawn = process.env.CHANAKYA_EXPERT_ROUTER
  })
  afterEach(() => {
    if (origSpawn === undefined) delete process.env.CHANAKYA_EXPERT_ROUTER
    else process.env.CHANAKYA_EXPERT_ROUTER = origSpawn
  })

  it('refuses to spawn when recursion guard is set', async () => {
    process.env.CHANAKYA_EXPERT_ROUTER = '1'
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [], task: { intent: 'coding' } as any,
    })
    expect(res).toBeNull()
  })

  it('parses valid JSON {agent,model,reason} from expert stdout', async () => {
    const runner = vi.fn(async () => JSON.stringify({ agent: 'a', model: 'm', reason: 'because' }))
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [{ agent: 'a', id: 'm', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res).toMatchObject({ agent: 'a', model: 'm', source: 'expert' })
  })

  it('returns null if expert picks a model not in candidates', async () => {
    const runner = vi.fn(async () => JSON.stringify({ agent: 'a', model: 'not-in-list', reason: '' }))
    const res = await askExpert({
      expert: { agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      candidates: [{ agent: 'a', id: 'm', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res).toBeNull()
  })

  it('uses fallbacks on primary failure', async () => {
    const runner = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(JSON.stringify({ agent: 'b', model: 'n', reason: 'ok' }))
    const res = await askExpert({
      expert: {
        agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000,
        fallbacks: [{ agent: 'f', model: 'g' }],
      },
      candidates: [{ agent: 'b', id: 'n', effort: 'low', intents: ['coding'], available: true, quotaOk: true, bench: null }] as any,
      task: { intent: 'coding' } as any,
      runner,
    })
    expect(res?.agent).toBe('b')
    expect(runner).toHaveBeenCalledTimes(2)
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/router-expert.ts
import { spawn } from 'node:child_process'
import type { EnrichedModel } from './scorers/types'
import type { Decision } from './decision-cache'

export interface ExpertConfig {
  agent: string
  model: string
  temperature: number
  timeoutMs: number
  fallbacks: { agent: string; model: string }[]
}

type Runner = (cmd: string[], input: string) => Promise<string>

const defaultRunner: Runner = (cmd, input) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd[0], cmd.slice(1), {
      env: { ...process.env, CHANAKYA_EXPERT_ROUTER: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    p.stdout.on('data', d => out += d)
    p.stderr.on('data', d => err += d)
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err}`)))
    p.stdin.end(input)
  })

export async function askExpert(opts: {
  expert: ExpertConfig
  candidates: EnrichedModel[]
  task: { intent?: string; effort?: string; constraints?: unknown }
  runner?: Runner
}): Promise<Decision | null> {
  if (process.env.CHANAKYA_EXPERT_ROUTER === '1') return null
  const run = opts.runner ?? defaultRunner
  const payload = JSON.stringify({ task: opts.task, candidates: opts.candidates.slice(0, 5) })

  const attempts = [
    { agent: opts.expert.agent, model: opts.expert.model },
    ...opts.expert.fallbacks,
  ]
  for (const att of attempts) {
    try {
      const cmd = [
        'chanakya', 'run',
        '--agent', att.agent, '--model', att.model,
        '--skill', 'model-router',
        '--timeout-ms', String(opts.expert.timeoutMs),
      ]
      const stdout = await run(cmd, payload)
      const parsed = JSON.parse(stdout)
      if (!parsed || typeof parsed !== 'object') continue
      const { agent, model, reason } = parsed
      if (!agent || !model) continue
      if (!opts.candidates.some(c => c.agent === agent && c.id === model)) continue
      return { agent, model, reason: String(reason ?? ''), source: 'expert' }
    } catch { /* try next */ }
  }
  return null
}
```

```markdown
<!-- skills/model-router.md -->
---
name: model-router
description: Expert system prompt for Phase 34 selectModel expert subagent. Reads JSON on stdin, emits JSON on stdout.
---

You are chanakya's model-router expert. You receive on stdin a JSON object:

```json
{ "task": {"intent": "...", "effort": "...", "constraints": {...}}, "candidates": [ { "agent": "...", "id": "...", "effort": "...", "intents": [...], "bench": {...}, "available": true, "quotaOk": true } ] }
```

Your job: pick exactly one `{agent, model}` from `candidates` best suited to `task`. Consider:

- Bench `categoryScores` aligned with the task's intent
- Effort-distance vs requested effort
- Constraints (minContextWindow, modality, etc.)

Respond on stdout with exactly one line of JSON and nothing else:

```json
{"agent":"<from candidates>","model":"<from candidates>","reason":"short justification"}
```

Rules:
- `agent` + `model` must appear together in `candidates`.
- No extra text, no markdown, no preamble.
- Temperature 0 — be deterministic.
```

- [ ] **Step 4: Run to pass**: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-router-expert
git add src/agents/router-expert.ts skills/model-router.md tests/agents/router-expert.test.ts
git commit -m "feat(agents): expert router subprocess spawn + recursion guard + fallbacks"
```

---

## Task 14: selectModel composite + decision flow

**Files:**
- Create: `src/agents/select.ts`
- Create: `tests/agents/select.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/select.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { selectModel } from '../../src/agents/select'

describe('selectModel', () => {
  let home: string
  const expertRunner = vi.fn()
  const benchProvider = {
    name: 'stub',
    async fetchBenches(ids: string[]) {
      return ids.map(id => ({
        alias: id, scores: {}, categoryScores: { coding: id === 'good' ? 0.9 : 0.4 },
        fetchedAt: new Date().toISOString(), meta: { input_price_per_m: id === 'cheap' ? 1e6 : 9e6 },
      }))
    },
    async listCategories() { return ['coding'] },
  }
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-sel-'))
    process.env.CHANAKYA_HOME = home
    expertRunner.mockReset()
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  const baseConfig = {
    cacheTtlDays: 7, decisionCache: { enabled: true, ttlHours: 24 },
    scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
    intents: { coding: { benchCategories: ['coding'] } },
    expertRouter: { enabled: true, agent: 'e', model: 'em', temperature: 0, timeoutMs: 1000, fallbacks: [] },
    priority: { rules: [] },
  }
  const agents = [
    { name: 'a', cli: 'a', checkAvailable: 'true', quotaCheckCmd: null, models: [
      { id: 'good', effort: 'medium', intents: ['coding'] },
      { id: 'bad',  effort: 'medium', intents: ['coding'] },
    ] },
  ]

  it('expert is called once across 5 identical calls (decision-cache)', async () => {
    expertRunner.mockResolvedValue(JSON.stringify({ agent: 'a', model: 'good', reason: 'top' }))
    for (let i = 0; i < 5; i++) {
      const d = await selectModel(
        { intent: 'coding', effort: 'medium' },
        { agents, config: baseConfig as any, benchProvider, expertRunner }
      )
      expect(d.agent).toBe('a')
      expect(d.model).toBe('good')
    }
    expect(expertRunner).toHaveBeenCalledTimes(1)
  })

  it('returns deterministic-fallback with source label when expert unreachable', async () => {
    expertRunner.mockRejectedValue(new Error('down'))
    const d = await selectModel(
      { intent: 'coding', effort: 'medium' },
      { agents, config: baseConfig as any, benchProvider, expertRunner }
    )
    expect(d.source).toBe('deterministic-fallback')
  })

  it('throws BlockerError when no agents available', async () => {
    const none = [{ ...agents[0], checkAvailable: 'false' }]
    await expect(selectModel(
      { intent: 'coding' },
      { agents: none, config: baseConfig as any, benchProvider, expertRunner }
    )).rejects.toMatchObject({ code: 'no-agents-available' })
  })

  it('throws unknown-intent when intent missing from config.intents', async () => {
    await expect(selectModel(
      { intent: 'podcasting' },
      { agents, config: baseConfig as any, benchProvider, expertRunner }
    )).rejects.toMatchObject({ code: 'unknown-intent' })
  })
})
```

- [ ] **Step 2: Run to fail**

- [ ] **Step 3: Implement**

```ts
// src/agents/select.ts
import { loadRegistry } from './registry'
import type { AgentConfig } from './registry'
import { SCORERS } from './scorers/registry'
import type { EnrichedModel, ParamScorer, PriorityRule, SelectionCtx } from './scorers/types'
import { HARD_FILTER_WEIGHT } from './scorers/types'
import { askExpert } from './router-expert'
import { hashContext, putDecision, getFreshDecision, type Decision } from './decision-cache'
import { BlockerError } from './blockers'
import { getBenches } from '../bench'
import type { BenchProvider } from '../bench/types'
import { exec } from 'node:child_process'

export interface SelectOptions {
  agents?: AgentConfig[]
  benchProvider: BenchProvider
  config: any
  expertRunner?: any
}

function runCheck(cmd: string): Promise<boolean> {
  return new Promise(r => exec(cmd, err => r(!err)))
}

function scoreModel(m: EnrichedModel, ctx: SelectionCtx, weights: Record<string, number>): number | null {
  let num = 0, den = 0, hardPass = true
  for (const s of SCORERS) {
    const v = s.score(m, ctx)
    if (v === null) continue
    if (s.weight === HARD_FILTER_WEIGHT) {
      if (v < 1) { hardPass = false; break }
      continue
    }
    const w = weights[s.name] ?? s.weight
    num += v * w
    den += w
  }
  if (!hardPass) return null
  return den > 0 ? num / den : null
}

export async function selectModel(
  input: { intent?: string; effort?: any; constraints?: Record<string, unknown> },
  opts: SelectOptions,
): Promise<Decision> {
  const { benchProvider, config } = opts
  const agents = opts.agents ?? (await loadRegistry()).agents

  const intents: Record<string, { benchCategories: string[] }> = config.intents ?? {}
  if (input.intent && !intents[input.intent]) {
    throw new BlockerError('unknown-intent', { intent: input.intent, known: Object.keys(intents) })
  }

  const availability = new Map<string, boolean>()
  for (const a of agents) availability.set(a.name, await runCheck(a.checkAvailable))
  if (![...availability.values()].some(Boolean)) {
    throw new BlockerError('no-agents-available', { configured: agents.length })
  }

  const allModels: EnrichedModel[] = []
  for (const a of agents) {
    for (const m of a.models) {
      allModels.push({
        agent: a.name, id: m.id, effort: m.effort, intents: m.intents, benchAlias: (m as any).benchAlias,
        available: availability.get(a.name) ?? false, quotaOk: true, // quota fold-in later; use existing quota.ts in Task 15
        bench: null,
      })
    }
  }

  const aliases = [...new Set(allModels.map(m => m.benchAlias ?? m.id))]
  const cache = await getBenches(benchProvider, aliases, (config.cacheTtlDays ?? 7) * 24)
  for (const m of allModels) m.bench = cache[m.benchAlias ?? m.id] ?? null

  const ctx: SelectionCtx = {
    intent: input.intent, effort: input.effort, constraints: input.constraints,
    intentBenchCategories: input.intent ? (intents[input.intent]?.benchCategories ?? []) : [],
    priorityRules: (config.priority?.rules ?? []) as PriorityRule[],
  }

  const weights = {
    effort: config.scorers?.effort?.weight ?? 1,
    bench: config.scorers?.bench?.weight ?? 2,
    priority: config.scorers?.priority?.weight ?? 1.5,
  }

  const scored = allModels
    .map(m => ({ m, s: scoreModel(m, ctx, weights) }))
    .filter(x => x.s !== null)
    .sort((a, b) => (b.s! - a.s!))
  if (scored.length === 0) {
    throw new BlockerError('expert-and-deterministic-both-fail', {})
  }

  const cacheKey = hashContext({
    intent: input.intent, effort: input.effort,
    constraints: input.constraints ?? {},
    agents: agents.map(a => `${a.name}:${a.models.map(m => m.id).sort().join(',')}`).sort(),
    benchVersions: Object.entries(cache).map(([k, v]) => `${k}@${v.fetchedAt}`).sort(),
  })
  const ttl = config.decisionCache?.ttlHours ?? 24
  if (config.decisionCache?.enabled !== false) {
    const cached = await getFreshDecision(cacheKey, ttl)
    if (cached) return cached
  }

  const topN = scored.slice(0, 5).map(x => x.m)
  if (config.expertRouter?.enabled !== false) {
    const d = await askExpert({
      expert: config.expertRouter, candidates: topN, task: input, runner: opts.expertRunner,
    })
    if (d) {
      await putDecision(cacheKey, d)
      return d
    }
  }

  const top1 = scored[0].m
  const fallback: Decision = {
    agent: top1.agent, model: top1.id,
    reason: 'deterministic-fallback (expert unreachable)',
    source: 'deterministic-fallback',
  }
  return fallback
}
```

- [ ] **Step 4: Run to pass**: PASS (4/4 including the 5-calls → 1-spawn assertion).

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-select-model
git add src/agents/select.ts tests/agents/select.test.ts
git commit -m "feat(agents): selectModel — expert-primary, cached by context hash, 3 blocker paths"
```

---

## Task 15: Fold quota checks + move buildDefaults to seed file

**Files:**
- Modify: `src/agents/select.ts` — call `getCachedOrProbeQuota` from existing `quota.ts`
- Modify: `src/agents/registry.ts` — move hardcoded `effortMap`/`intentMap` into `config/default-registry.json`, load if present else fall back to empty
- Create: `config/default-registry.json` (first-install seed; declared data, not code)
- Create: `tests/agents/quota-integration.test.ts`

- [ ] **Step 1: Failing test**

```ts
// tests/agents/quota-integration.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { selectModel } from '../../src/agents/select'

describe('quota integration', () => {
  let home: string
  beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-qi-')); process.env.CHANAKYA_HOME = home })
  afterEach(async () => { delete process.env.CHANAKYA_HOME; await fs.rm(home, { recursive: true, force: true }) })

  it('filters quota-exhausted agents out of the ranking', async () => {
    await fs.mkdir(path.join(home), { recursive: true })
    await fs.writeFile(path.join(home, 'quota-cache.json'), JSON.stringify({
      bad: { exhausted: true, checkedAt: new Date().toISOString(), resetAt: new Date(Date.now() + 3600_000).toISOString() }
    }))
    const agents = [
      { name: 'bad', cli: 'true', checkAvailable: 'true', quotaCheckCmd: 'true', quotaErrorPattern: 'quota', quotaCheckTTLHours: 1, models: [{ id: 'm', effort: 'medium', intents: ['coding'] }] },
      { name: 'good', cli: 'true', checkAvailable: 'true', quotaCheckCmd: null, models: [{ id: 'n', effort: 'medium', intents: ['coding'] }] },
    ]
    const config = {
      cacheTtlDays: 7, decisionCache: { enabled: false },
      scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
      intents: { coding: { benchCategories: ['coding'] } },
      expertRouter: { enabled: false, agent: 'x', model: 'y', temperature: 0, timeoutMs: 1000, fallbacks: [] },
      priority: { rules: [] },
    }
    const provider = { name: 's', async fetchBenches() { return [] }, async listCategories() { return [] } }
    const d = await selectModel({ intent: 'coding', effort: 'medium' }, { agents: agents as any, config, benchProvider: provider })
    expect(d.agent).toBe('good')
  })
})
```

- [ ] **Step 2: Run to fail** (bad is currently picked because quota integration isn't wired)

- [ ] **Step 3: Wire quota**

Update `select.ts` enrich step:
```ts
import { loadQuotaCache, getCachedOrProbeQuota } from './quota'
// ...
const quotaCache = await loadQuotaCache()
for (const a of agents) {
  const exhausted = await getCachedOrProbeQuota(a, quotaCache)
  for (const m of a.models) {
    const idx = allModels.findIndex(e => e.agent === a.name && e.id === m.id)
    if (idx >= 0) allModels[idx].quotaOk = !exhausted
  }
}
if (!allModels.some(m => m.quotaOk && m.available)) {
  throw new BlockerError('all-quota-exhausted', {})
}
```

- [ ] **Step 4: Move buildDefaults seed to config/default-registry.json**

```json
// config/default-registry.json
{ "agents": [] }
```

Update `buildDefaults()` to read this file at runtime; keep current hardcoded behavior behind `if (seedFile exists)` fallback for back-compat. The point: **source file has no model ids.**

- [ ] **Step 5: Run tests to pass + CI grep**

Run: `npx vitest run tests/agents/quota-integration.test.ts && rg -n '"(claude-|gemini-|gpt-|antigravity-|opencode-|codex-|cursor-)' src/agents/ src/bench/ && echo "FAIL: IDs leaked"`
Expected: vitest PASS; rg returns 1 (no match).

- [ ] **Step 6: Commit**

```bash
git checkout -b feat/p34-quota-and-seed
git add src/agents/select.ts src/agents/registry.ts config/default-registry.json tests/agents/quota-integration.test.ts
git commit -m "feat(agents): wire quota into selectModel + move seed to config/default-registry.json"
```

---

## Task 16: CLI — `chanakya bench`, `chanakya select`, `chanakya decisions`

**Files:**
- Create: `src/cli/commands/bench.ts`
- Create: `src/cli/commands/select.ts`
- Create: `src/cli/commands/decisions.ts`
- Modify: `src/cli/index.ts`
- Create: `tests/cli/bench.test.ts`, `tests/cli/select.test.ts`, `tests/cli/decisions.test.ts`

- [ ] **Step 1: Failing tests (snapshot on `--help` for each)**

```ts
// tests/cli/bench.test.ts
import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
describe('chanakya bench', () => {
  it('--help lists subcommands', () => {
    const out = execSync('node dist/cli/index.js bench --help').toString()
    expect(out).toMatch(/fetch/)
    expect(out).toMatch(/show/)
    expect(out).toMatch(/clear/)
    expect(out).toMatch(/categories/)
    expect(out).toMatch(/resolve/)
  })
})
```

(Similar files for `select` and `decisions`.)

- [ ] **Step 2: Run to fail** (commands not registered; build fails).

- [ ] **Step 3: Implement three command modules**

```ts
// src/cli/commands/bench.ts
import { Command } from 'commander'
import { loadBenchCache, saveBenchCache } from '../../bench/cache'
import { getBenches } from '../../bench'
import { ZeroevalProvider } from '../../bench/zeroeval-provider'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function loadConfig(): Promise<any> {
  const p = path.join(process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya'), 'config.json')
  return JSON.parse(await fs.readFile(p, 'utf-8'))
}

export function registerBench(program: Command) {
  const bench = program.command('bench')
  bench.command('fetch').action(async () => {
    const cfg = await loadConfig()
    const provider = new ZeroevalProvider({
      name: cfg.benchProvider.name,
      baseUrl: cfg.benchProvider.baseUrl,
      apiKey: process.env.CHANAKYA_LLM_STATS_KEY ?? cfg.benchProvider.apiKey,
    })
    // Resolve alias list from registry; fetch; persist.
    // (impl left minimal here — follow Task 10 getBenches signature)
  })
  bench.command('show <model>').action(async (model: string) => {
    const c = await loadBenchCache()
    process.stdout.write(JSON.stringify(c[model] ?? null, null, 2) + '\n')
  })
  bench.command('clear').action(async () => { await saveBenchCache({}) })
  bench.command('categories').action(async () => {
    const cfg = await loadConfig()
    const provider = new ZeroevalProvider({
      name: cfg.benchProvider.name,
      baseUrl: cfg.benchProvider.baseUrl,
      apiKey: process.env.CHANAKYA_LLM_STATS_KEY ?? cfg.benchProvider.apiKey,
    })
    process.stdout.write((await provider.listCategories()).join('\n') + '\n')
  })
  bench.command('resolve').option('--auto').action(async () => {
    // Enumerate registry, run resolve.ts pipeline, print + optionally write
    process.stdout.write('TODO: alias resolve UX\n') // replace with full impl
  })
}
```

```ts
// src/cli/commands/select.ts
import { Command } from 'commander'
import { selectModel } from '../../agents/select'
import { ZeroevalProvider } from '../../bench/zeroeval-provider'
import { loadRegistry } from '../../agents/registry'
import fs from 'node:fs/promises'; import path from 'node:path'; import os from 'node:os'

async function loadConfig(): Promise<any> {
  const p = path.join(process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya'), 'config.json')
  return JSON.parse(await fs.readFile(p, 'utf-8'))
}

export function registerSelect(program: Command) {
  program.command('select')
    .option('--intent <s>', 'task intent')
    .option('--effort <s>', 'effort tier')
    .option('--json', 'machine-readable output')
    .option('--refresh', 'bypass decision-cache')
    .option('--no-expert', 'deterministic only')
    .action(async (opts) => {
      const cfg = await loadConfig()
      if (opts.refresh) cfg.decisionCache = { ...cfg.decisionCache, enabled: false }
      if (opts.noExpert === false) cfg.expertRouter = { ...cfg.expertRouter, enabled: false }
      const provider = new ZeroevalProvider({
        name: cfg.benchProvider.name, baseUrl: cfg.benchProvider.baseUrl,
        apiKey: process.env.CHANAKYA_LLM_STATS_KEY ?? cfg.benchProvider.apiKey,
      })
      const reg = await loadRegistry()
      const d = await selectModel(
        { intent: opts.intent, effort: opts.effort },
        { agents: reg.agents, config: cfg, benchProvider: provider },
      )
      if (opts.json) process.stdout.write(JSON.stringify(d) + '\n')
      else process.stdout.write(`${d.agent} ${d.model}\n  ${d.reason} [${d.source}]\n`)
    })
}
```

```ts
// src/cli/commands/decisions.ts
import { Command } from 'commander'
import { loadDecisions, saveDecisions } from '../../agents/decision-cache'

export function registerDecisions(program: Command) {
  const d = program.command('decisions')
  d.command('list').action(async () => {
    const c = await loadDecisions()
    for (const [k, v] of Object.entries(c)) {
      process.stdout.write(`${k.slice(0, 12)}  ${v.at}  ${v.decision.agent} ${v.decision.model}\n`)
    }
  })
  d.command('clear').action(async () => { await saveDecisions({}) })
}
```

Modify `src/cli/index.ts` to call `registerBench`, `registerSelect`, `registerDecisions`.

- [ ] **Step 4: Build & run**

```bash
npm run build && npx vitest run tests/cli/
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-cli
git add src/cli/ tests/cli/
git commit -m "feat(cli): chanakya bench|select|decisions commands"
```

---

## Task 17: Role-symmetry + drop-in integration test

**Files:**
- Create: `tests/integration/role-symmetry.test.ts`
- Create: `tests/fixtures/synth-agents/{a,b,c}.json`

- [ ] **Step 1: Failing test**

```ts
// tests/integration/role-symmetry.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'
import { selectModel } from '../../src/agents/select'

describe('role symmetry', () => {
  let home: string
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-rs-'))
    process.env.CHANAKYA_HOME = home
    const ad = path.join(home, 'agents.d'); await fs.mkdir(ad, { recursive: true })
    for (const name of ['alpha', 'beta', 'gamma']) {
      await fs.writeFile(path.join(ad, `${name}.json`), JSON.stringify({
        name, cli: 'true', checkAvailable: 'true', quotaCheckCmd: null,
        models: [{ id: `${name}-m`, effort: 'medium', intents: ['coding'] }],
      }))
    }
    await fs.writeFile(path.join(home, 'models.json'), JSON.stringify({ agents: [] }))
  })
  afterEach(async () => { delete process.env.CHANAKYA_HOME; await fs.rm(home, { recursive: true, force: true }) })

  const provider = {
    name: 's',
    async fetchBenches(ids: string[]) {
      return ids.map(id => ({ alias: id, scores: {}, categoryScores: { coding: 0.5 + (id.length % 3) * 0.1 }, fetchedAt: new Date().toISOString(), meta: {} }))
    },
    async listCategories() { return ['coding'] },
  }

  it('each agent can serve as the expert while the other two are candidates', async () => {
    for (const expertAgent of ['alpha', 'beta', 'gamma']) {
      const config: any = {
        cacheTtlDays: 7, decisionCache: { enabled: false },
        scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
        intents: { coding: { benchCategories: ['coding'] } },
        expertRouter: { enabled: true, agent: expertAgent, model: `${expertAgent}-m`, temperature: 0, timeoutMs: 1000, fallbacks: [] },
        priority: { rules: [] },
      }
      const otherAgents = ['alpha', 'beta', 'gamma'].filter(a => a !== expertAgent)
      const expertRunner = async (cmd: string[]) => {
        const picked = otherAgents[0]
        return JSON.stringify({ agent: picked, model: `${picked}-m`, reason: 'role-test' })
      }
      const d = await selectModel({ intent: 'coding', effort: 'medium' }, { config, benchProvider: provider, expertRunner })
      expect(otherAgents).toContain(d.agent)
    }
  })
})
```

- [ ] **Step 2: Run to fail** (if anything in selectModel leaks hardcoded names or doesn't load agents.d, it fails).

- [ ] **Step 3: Fix anything the test surfaces** (usually none, but confirm).

- [ ] **Step 4: Run to pass**

- [ ] **Step 5: Commit**

```bash
git checkout -b feat/p34-role-symmetry-test
git add tests/integration/role-symmetry.test.ts
git commit -m "test(p34): three synthetic agents cycle through expert/subagent roles"
```

---

## Task 18: CI grep guard + wire selectAgent() + skills doc update

**Files:**
- Modify: `src/agents/index.ts` — call `selectModel` when `--agent` and `--model` not passed
- Create: `tests/ci/no-id-literals.test.ts`
- Modify: `skills/spawn-agent.md`

- [ ] **Step 1: Failing test**

```ts
// tests/ci/no-id-literals.test.ts
import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'

describe('CI guard — no agent/model id literals in source', () => {
  it('finds zero matches in src/agents and src/bench', () => {
    const cmd = 'rg -n \'"(claude-|gemini-|gpt-|antigravity-|opencode-|codex-|cursor-)\' src/agents/ src/bench/ || true'
    const out = execSync(cmd).toString().trim()
    expect(out).toBe('')
  })
})
```

- [ ] **Step 2: Run to see current state** (may fail if any strays remain — scrub them)

- [ ] **Step 3: Wire selectAgent()**

Modify `src/agents/index.ts` selection path so that when the caller didn't pass `--agent`+`--model`, it invokes `selectModel()` and returns `{agent: d.agent, model: d.model}`. Preserve the override behavior.

- [ ] **Step 4: Update `skills/spawn-agent.md`**

Replace any hardcoded model ids with a short paragraph: "Use `chanakya list` for live catalog; `chanakya select --intent X --effort Y` for autonomous pick."

- [ ] **Step 5: Run full suite + build**

```bash
npm run build && npm test
```

- [ ] **Step 6: Commit + prepare PR**

```bash
git checkout -b feat/p34-wire-and-guard
git add src/agents/index.ts tests/ci/no-id-literals.test.ts skills/spawn-agent.md
git commit -m "feat(p34): wire selectAgent → selectModel, ship CI grep guard, update spawn-agent skill"
```

---

## Self-Review Checklist

Before handoff, verify:

- Every spec requirement has a task:
  - Agnostic principle → Task 5 + Task 15 + Task 18 (CI guard)
  - Role symmetry → Task 17
  - Expert-primary + cache → Task 11 + Task 13 + Task 14
  - Priority scorer → Task 9
  - Blocker list (7 codes) → Task 12 (+ integrated into Task 14 throughout)
  - ZeroEval provider w/ normalization → Task 2
  - Alias resolver → Task 4
  - Bench cache TTL → Task 3
  - Scorer registry extensibility → Task 10
  - CLI (bench/select/decisions) → Task 16
- No `TBD` / `TODO` placeholders in tasks.
- Type consistency: `EnrichedModel`, `Decision`, `SelectionCtx`, `BenchRecord`, `AliasStrategy` all defined in earliest task that uses them.
- Function signatures match across tasks: `selectModel(input, opts)`, `askExpert({expert, candidates, task, runner})`, `getBenches(provider, aliases, ttlHours)`, `hashContext(obj)`.

---

## Execution Handoff

Plan committed to `docs/superpowers/plans/2026-04-20-model-decision-tree.md`. Two execution options:

**1. Subagent-Driven (recommended per superpowers)** — dispatch a fresh subagent per task, review between tasks.

**2. Chanakya-Harness (project standard per `feedback_execution_approach`)** — dispatch each task file to Gemini via `chanakya run --agent gemini --model <cheap-impl-model>` and let it produce a PR per task. Each PR merges to `main`, then next task dispatches.

**Recommendation:** Chanakya-Harness — matches the project's established pattern and the agnostic principle. Tasks 1–18 are sequenced; tasks within a phase (e.g. all scorers) can be parallelized across Gemini accounts if quota allows.

Reply with choice (or "dispatch task 1" to start).
