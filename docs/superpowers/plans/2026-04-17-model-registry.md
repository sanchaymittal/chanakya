# Model Registry + Smart Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a JSON-backed model registry with intent tags, effort tiers, and live quota checking so `chanakya list --intent coding --effort medium` returns a sorted, availability-filtered list of agents and models.

**Architecture:** `~/.chanakya/models.json` is the source of truth (user-editable). `loadRegistry()` reads it, writing defaults from `catalog.ts` on first boot. `listModels()` filters + sorts by intent/effort + probes quota live with a TTL cache in `~/.chanakya/quota-cache.json`. Two new CLI commands (`chanakya list` and `chanakya agent probe`) expose this to the harness. `skills/spawn-agent.md` is rewritten to call `chanakya list` dynamically instead of using a hardcoded table.

**Tech Stack:** TypeScript, Commander.js, Vitest, Node `child_process`, `fs/promises`, `os.homedir()`

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `src/agents/registry.ts` | Create | Types + `loadRegistry()` + first-boot write |
| `src/agents/quota.ts` | Create | Cache read/write + TTL + `probeQuota()` |
| `src/agents/list.ts` | Create | `listModels()` — filter, sort, availability + quota check |
| `src/cli/commands/list-models.ts` | Create | `chanakya list` CLI command |
| `src/cli/commands/agent.ts` | Create | `chanakya agent probe <name>` CLI command |
| `src/cli/index.ts` | Modify | Register `list` and `agent` commands |
| `skills/spawn-agent.md` | Modify | Replace static table with dynamic `chanakya list` instructions |
| `tests/unit/registry.test.ts` | Create | loadRegistry, first-boot, type validation |
| `tests/unit/quota.test.ts` | Create | Cache TTL, probeQuota result parsing |
| `tests/unit/list-models.test.ts` | Create | Filter, sort, effort distance |

---

## Task 1: Types + `loadRegistry()`

**Files:**
- Create: `src/agents/registry.ts`
- Create: `tests/unit/registry.test.ts`

- [ ] **Step 1: Write failing tests for types and `loadRegistry()`**

```ts
// tests/unit/registry.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'

vi.mock('fs/promises')

describe('loadRegistry', () => {
  const mockModelsJson = {
    agents: [
      {
        name: 'gemini',
        cli: 'gemini',
        checkAvailable: 'which gemini',
        quotaCheckCmd: "gemini -p 'hi' 2>&1",
        quotaErrorPattern: 'quota',
        quotaCheckTTLHours: 6,
        models: [
          { id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] },
        ],
      },
    ],
  }

  it('reads ~/.chanakya/models.json when it exists', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(mockModelsJson) as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    expect(registry.agents).toHaveLength(1)
    expect(registry.agents[0].name).toBe('gemini')
  })

  it('writes defaults from catalog on first boot when models.json missing', async () => {
    vi.mocked(fs.readFile).mockRejectedValueOnce({ code: 'ENOENT' })
    vi.mocked(fs.mkdir).mockResolvedValueOnce(undefined as any)
    vi.mocked(fs.writeFile).mockResolvedValueOnce(undefined as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    expect(registry.agents.length).toBeGreaterThanOrEqual(3)
    expect(fs.writeFile).toHaveBeenCalledWith(
      path.join(os.homedir(), '.chanakya', 'models.json'),
      expect.any(String),
      'utf-8'
    )
  })

  it('every loaded model has effort and intents', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(mockModelsJson) as any)
    const { loadRegistry } = await import('../../src/agents/registry')
    const registry = await loadRegistry()
    for (const agent of registry.agents) {
      for (const model of agent.models) {
        expect(['low', 'medium', 'high', 'xhigh', 'max']).toContain(model.effort)
        expect(Array.isArray(model.intents)).toBe(true)
        expect(model.intents.length).toBeGreaterThan(0)
      }
    }
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /path/to/chanakya && npx vitest run tests/unit/registry.test.ts
```
Expected: FAIL — `loadRegistry` not found

- [ ] **Step 3: Create `src/agents/registry.ts`**

```ts
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { AGENT_CATALOG } from './catalog'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type Intent = 'coding' | 'reasoning' | 'reviewing' | 'text' | 'image'

export interface RegistryModelEntry {
  id: string
  effort: Effort
  intents: Intent[]
}

export interface AgentConfig {
  name: string
  cli: string
  checkAvailable: string
  quotaCheckCmd: string | null
  quotaErrorPattern?: string
  quotaCheckTTLHours?: number
  authConfig?: {
    envVar: string
    envValue: string
  }
  models: RegistryModelEntry[]
}

export interface Registry {
  agents: AgentConfig[]
}

const MODELS_JSON_PATH = path.join(os.homedir(), '.chanakya', 'models.json')

export const EFFORT_ORDER: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

function buildDefaults(): Registry {
  const effortMap: Record<string, Effort> = {
    'gemini-3.1-flash-lite-preview': 'low',
    'gemini-3-flash-preview': 'medium',
    'gemini-3.1-pro-preview': 'high',
    'claude-haiku-4-5-20251001': 'low',
    'claude-sonnet-4-6': 'medium',
    'claude-opus-4-5': 'high',
    'claude-opus-4-6': 'xhigh',
    'claude-opus-4-7': 'max',
    'antigravity-claude-sonnet-4-6': 'medium',
    'antigravity-claude-opus-4-6-thinking': 'xhigh',
    'antigravity-gemini-3.1-pro-high': 'high',
    'antigravity-gemini-3.1-pro-low': 'medium',
    'antigravity-gemini-3-flash': 'medium',
    'antigravity-gpt-oss-120b': 'high',
  }
  const intentMap: Record<string, Intent[]> = {
    'gemini-3.1-flash-lite-preview': ['coding'],
    'gemini-3-flash-preview': ['coding', 'reviewing'],
    'gemini-3.1-pro-preview': ['coding', 'reasoning', 'reviewing'],
    'claude-haiku-4-5-20251001': ['coding', 'reviewing', 'text'],
    'claude-sonnet-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-5': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-6': ['coding', 'reviewing', 'reasoning', 'text'],
    'claude-opus-4-7': ['coding', 'reviewing', 'reasoning', 'text'],
    'antigravity-claude-sonnet-4-6': ['coding', 'reviewing', 'text'],
    'antigravity-claude-opus-4-6-thinking': ['coding', 'reasoning'],
    'antigravity-gemini-3.1-pro-high': ['coding', 'reasoning'],
    'antigravity-gemini-3.1-pro-low': ['coding', 'reasoning'],
    'antigravity-gemini-3-flash': ['coding'],
    'antigravity-gpt-oss-120b': ['coding', 'text'],
  }

  return {
    agents: AGENT_CATALOG.map((entry) => ({
      name: entry.name,
      cli: entry.cli,
      checkAvailable: entry.name === 'antigravity' ? 'ag chat --help' : entry.checkAvailable,
      quotaCheckCmd: entry.checkQuota,
      quotaErrorPattern: entry.checkQuota ? 'quota|TerminalQuotaError|RESOURCE_EXHAUSTED' : undefined,
      quotaCheckTTLHours: entry.checkQuota ? 6 : undefined,
      models: entry.models.map((m) => ({
        id: m.id,
        effort: effortMap[m.id] ?? 'medium',
        intents: intentMap[m.id] ?? ['coding'],
      })),
    })),
  }
}

export async function loadRegistry(): Promise<Registry> {
  try {
    const raw = await fs.readFile(MODELS_JSON_PATH, 'utf-8')
    return JSON.parse(raw) as Registry
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
    const defaults = buildDefaults()
    await fs.mkdir(path.dirname(MODELS_JSON_PATH), { recursive: true })
    await fs.writeFile(MODELS_JSON_PATH, JSON.stringify(defaults, null, 2), 'utf-8')
    return defaults
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/registry.test.ts
```
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add src/agents/registry.ts tests/unit/registry.test.ts
git commit -m "feat(registry): types + loadRegistry with first-boot defaults"
```

---

## Task 2: Quota Cache + `probeQuota()`

**Files:**
- Create: `src/agents/quota.ts`
- Create: `tests/unit/quota.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
// tests/unit/quota.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs/promises'

vi.mock('fs/promises')

describe('loadQuotaCache', () => {
  it('returns empty object when cache file missing', async () => {
    vi.mocked(fs.readFile).mockRejectedValueOnce({ code: 'ENOENT' })
    const { loadQuotaCache } = await import('../../src/agents/quota')
    const cache = await loadQuotaCache()
    expect(cache).toEqual({})
  })

  it('returns parsed cache when file exists', async () => {
    const data = {
      gemini: { exhausted: false, checkedAt: '2026-04-17T10:00:00Z', resetAt: '2026-04-18T10:00:00Z' },
    }
    vi.mocked(fs.readFile).mockResolvedValueOnce(JSON.stringify(data) as any)
    const { loadQuotaCache } = await import('../../src/agents/quota')
    const cache = await loadQuotaCache()
    expect(cache.gemini.exhausted).toBe(false)
  })
})

describe('isCacheExpired', () => {
  it('returns true when checkedAt is older than TTL hours', async () => {
    const { isCacheExpired } = await import('../../src/agents/quota')
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
    expect(isCacheExpired({ exhausted: false, checkedAt: old, resetAt: old }, 6)).toBe(true)
  })

  it('returns false when checkedAt is within TTL', async () => {
    const { isCacheExpired } = await import('../../src/agents/quota')
    const recent = new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString()
    expect(isCacheExpired({ exhausted: false, checkedAt: recent, resetAt: recent }, 6)).toBe(false)
  })
})

describe('parseQuotaExhausted', () => {
  it('returns true when stdout matches error pattern', async () => {
    const { parseQuotaExhausted } = await import('../../src/agents/quota')
    expect(parseQuotaExhausted('Error: TerminalQuotaError exceeded', 'quota|TerminalQuotaError')).toBe(true)
  })

  it('returns false when stdout has no match', async () => {
    const { parseQuotaExhausted } = await import('../../src/agents/quota')
    expect(parseQuotaExhausted('Hello, how can I help?', 'quota|TerminalQuotaError')).toBe(false)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/quota.test.ts
```
Expected: FAIL — `loadQuotaCache` not found

- [ ] **Step 3: Create `src/agents/quota.ts`**

```ts
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { exec } from 'child_process'
import type { AgentConfig } from './registry'

const QUOTA_CACHE_PATH = path.join(os.homedir(), '.chanakya', 'quota-cache.json')

export interface QuotaCacheEntry {
  exhausted: boolean
  checkedAt: string
  resetAt: string
}

export type QuotaCache = Record<string, QuotaCacheEntry>

export async function loadQuotaCache(): Promise<QuotaCache> {
  try {
    const raw = await fs.readFile(QUOTA_CACHE_PATH, 'utf-8')
    return JSON.parse(raw) as QuotaCache
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {}
    throw err
  }
}

export async function saveQuotaCache(cache: QuotaCache): Promise<void> {
  await fs.mkdir(path.dirname(QUOTA_CACHE_PATH), { recursive: true })
  await fs.writeFile(QUOTA_CACHE_PATH, JSON.stringify(cache, null, 2), 'utf-8')
}

export function isCacheExpired(entry: QuotaCacheEntry, ttlHours: number): boolean {
  const checkedAt = new Date(entry.checkedAt).getTime()
  const ttlMs = ttlHours * 60 * 60 * 1000
  return Date.now() - checkedAt > ttlMs
}

export function parseQuotaExhausted(stdout: string, pattern: string): boolean {
  return new RegExp(pattern, 'i').test(stdout)
}

function execCmd(cmd: string, env?: Record<string, string>): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { env: { ...process.env, ...env } }, (_err, stdout, stderr) => {
      resolve(stdout + stderr)
    })
  })
}

export async function probeQuota(agent: AgentConfig): Promise<boolean> {
  if (!agent.quotaCheckCmd) return false
  const env = agent.authConfig
    ? { [agent.authConfig.envVar]: agent.authConfig.envValue }
    : undefined
  const output = await execCmd(agent.quotaCheckCmd, env)
  return parseQuotaExhausted(output, agent.quotaErrorPattern ?? 'quota')
}

export async function getCachedOrProbeQuota(
  agent: AgentConfig,
  cache: QuotaCache
): Promise<boolean> {
  const entry = cache[agent.name]
  const ttl = agent.quotaCheckTTLHours ?? 6
  if (entry && !isCacheExpired(entry, ttl)) return entry.exhausted

  const exhausted = await probeQuota(agent)
  const now = new Date().toISOString()
  const resetAt = new Date(Date.now() + ttl * 60 * 60 * 1000).toISOString()
  cache[agent.name] = { exhausted, checkedAt: now, resetAt }
  await saveQuotaCache(cache)
  return exhausted
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/quota.test.ts
```
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add src/agents/quota.ts tests/unit/quota.test.ts
git commit -m "feat(registry): quota cache + probeQuota with TTL"
```

---

## Task 3: `listModels()`

**Files:**
- Create: `src/agents/list.ts`
- Create: `tests/unit/list-models.test.ts`

- [ ] **Step 1: Write failing tests**

```ts
// tests/unit/list-models.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/agents/registry', () => ({
  loadRegistry: vi.fn(),
  EFFORT_ORDER: ['low', 'medium', 'high', 'xhigh', 'max'],
}))
vi.mock('../../src/agents/quota', () => ({
  loadQuotaCache: vi.fn().mockResolvedValue({}),
  getCachedOrProbeQuota: vi.fn().mockResolvedValue(false),
}))
vi.mock('child_process', () => ({
  exec: vi.fn((_cmd: string, _opts: any, cb: Function) => cb(null, '/usr/bin/gemini', '')),
}))

import { loadRegistry } from '../../src/agents/registry'
import type { Registry } from '../../src/agents/registry'

const mockRegistry: Registry = {
  agents: [
    {
      name: 'gemini',
      cli: 'gemini',
      checkAvailable: 'which gemini',
      quotaCheckCmd: "gemini -p 'hi' 2>&1",
      quotaErrorPattern: 'quota',
      quotaCheckTTLHours: 6,
      models: [
        { id: 'gemini-3.1-flash-lite-preview', effort: 'low', intents: ['coding'] },
        { id: 'gemini-3.1-pro-preview', effort: 'high', intents: ['coding', 'reasoning'] },
      ],
    },
    {
      name: 'claude-code',
      cli: 'claude',
      checkAvailable: 'which claude',
      quotaCheckCmd: null,
      models: [
        { id: 'claude-sonnet-4-6', effort: 'medium', intents: ['coding', 'reviewing', 'text'] },
        { id: 'claude-opus-4-6', effort: 'xhigh', intents: ['coding', 'reasoning'] },
      ],
    },
  ],
}

describe('listModels', () => {
  beforeEach(() => {
    vi.mocked(loadRegistry).mockResolvedValue(mockRegistry)
  })

  it('returns all models when no filters given', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({})
    expect(results).toHaveLength(4)
  })

  it('filters by intent', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ intent: 'reasoning' })
    const ids = results.map((r) => r.model)
    expect(ids).toContain('gemini-3.1-pro-preview')
    expect(ids).toContain('claude-opus-4-6')
    expect(ids).not.toContain('gemini-3.1-flash-lite-preview')
  })

  it('filters by exact effort tier', async () => {
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ effort: 'medium' })
    expect(results[0].model).toBe('claude-sonnet-4-6')
  })

  it('available + quota-ok entries appear before exhausted', async () => {
    const { getCachedOrProbeQuota } = await import('../../src/agents/quota')
    vi.mocked(getCachedOrProbeQuota).mockImplementation(async (agent) =>
      agent.name === 'gemini'
    )
    const { listModels } = await import('../../src/agents/list')
    const results = await listModels({ intent: 'coding' })
    const firstAgent = results[0].agent
    expect(firstAgent).toBe('claude-code')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npx vitest run tests/unit/list-models.test.ts
```
Expected: FAIL — `listModels` not found

- [ ] **Step 3: Create `src/agents/list.ts`**

```ts
import { exec } from 'child_process'
import { loadRegistry, EFFORT_ORDER } from './registry'
import { loadQuotaCache, getCachedOrProbeQuota } from './quota'
import type { Effort, Intent } from './registry'

export interface ListedModel {
  agent: string
  model: string
  effort: Effort
  intents: Intent[]
  available: boolean
  quotaOk: boolean
}

function checkAvailable(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    exec(cmd, (err) => resolve(!err))
  })
}

function effortDistance(a: Effort, b: Effort): number {
  return Math.abs(EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
}

export async function listModels(opts: {
  intent?: string
  effort?: Effort
}): Promise<ListedModel[]> {
  const registry = await loadRegistry()
  const cache = await loadQuotaCache()

  const results: (ListedModel & { _idx: number })[] = []
  let idx = 0

  for (const agent of registry.agents) {
    const available = await checkAvailable(agent.checkAvailable)
    const exhausted = available ? await getCachedOrProbeQuota(agent, cache) : true

    for (const model of agent.models) {
      if (opts.intent && !model.intents.includes(opts.intent as Intent)) {
        idx++
        continue
      }
      results.push({
        agent: agent.name,
        model: model.id,
        effort: model.effort,
        intents: model.intents,
        available,
        quotaOk: !exhausted,
        _idx: idx++,
      })
    }
  }

  results.sort((a, b) => {
    // 1. available + quotaOk first
    const aOk = a.available && a.quotaOk ? 0 : a.available ? 1 : 2
    const bOk = b.available && b.quotaOk ? 0 : b.available ? 1 : 2
    if (aOk !== bOk) return aOk - bOk
    // 2. effort distance (exact match = 0 distance)
    if (opts.effort) {
      const aDist = effortDistance(a.effort, opts.effort)
      const bDist = effortDistance(b.effort, opts.effort)
      if (aDist !== bDist) return aDist - bDist
    }
    // 3. preserve JSON order
    return a._idx - b._idx
  })

  return results.map(({ _idx: _i, ...r }) => r)
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/list-models.test.ts
```
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add src/agents/list.ts tests/unit/list-models.test.ts
git commit -m "feat(registry): listModels with intent+effort filter and quota-aware sort"
```

---

## Task 4: `chanakya list` CLI Command

**Files:**
- Create: `src/cli/commands/list-models.ts`
- Modify: `src/cli/index.ts`

- [ ] **Step 1: Create `src/cli/commands/list-models.ts`**

```ts
import chalk from 'chalk'
import { listModels } from '../../agents/list'
import type { Effort } from '../../agents/registry'

const VALID_INTENTS = ['coding', 'reasoning', 'reviewing', 'text', 'image']
const VALID_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export async function listModelsCommand(opts: {
  intent?: string
  effort?: string
  json?: boolean
}): Promise<void> {
  if (opts.intent && !VALID_INTENTS.includes(opts.intent)) {
    console.error(chalk.red(`Invalid intent "${opts.intent}". Valid: ${VALID_INTENTS.join(', ')}`))
    process.exit(1)
  }
  if (opts.effort && !VALID_EFFORTS.includes(opts.effort as Effort)) {
    console.error(chalk.red(`Invalid effort "${opts.effort}". Valid: ${VALID_EFFORTS.join(', ')}`))
    process.exit(1)
  }

  const results = await listModels({
    intent: opts.intent,
    effort: opts.effort as Effort | undefined,
  })

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2))
    return
  }

  if (results.length === 0) {
    console.log(chalk.yellow('No models match the given filters.'))
    return
  }

  const col = (s: string, w: number) => s.padEnd(w)
  console.log(chalk.dim(col('agent', 20) + col('model', 38) + col('effort', 8) + 'status'))
  console.log(chalk.dim('─'.repeat(80)))

  for (const r of results) {
    const status = r.available && r.quotaOk
      ? chalk.green('✓ available')
      : r.available
        ? chalk.yellow('~ quota exhausted')
        : chalk.red('✗ not installed')
    console.log(col(r.agent, 20) + col(r.model, 38) + col(r.effort, 8) + status)
  }
}
```

- [ ] **Step 2: Register in `src/cli/index.ts`**

Add after the existing imports:
```ts
import { listModelsCommand } from './commands/list-models'
```

Add before `program.parseAsync`:
```ts
program
  .command('list')
  .description('List available models filtered by intent and effort tier')
  .option('--intent <type>', 'Filter by intent: coding, reasoning, reviewing, text, image')
  .option('--effort <tier>', 'Filter by effort tier: low, medium, high, xhigh, max')
  .option('--json', 'Output as JSON (for harness use)', false)
  .action(async (opts: { intent?: string; effort?: string; json: boolean }) => {
    await listModelsCommand(opts)
  })
```

- [ ] **Step 3: Build and smoke-test**

```bash
npm run build
node dist/cli/index.js list
node dist/cli/index.js list --intent coding --effort medium
node dist/cli/index.js list --intent coding --effort medium --json
```
Expected: table output, then JSON output

- [ ] **Step 4: Commit**

```bash
git add src/cli/commands/list-models.ts src/cli/index.ts
git commit -m "feat(cli): chanakya list --intent --effort --json"
```

---

## Task 5: `chanakya agent probe` CLI Command

**Files:**
- Create: `src/cli/commands/agent.ts`
- Modify: `src/cli/index.ts`

- [ ] **Step 1: Create `src/cli/commands/agent.ts`**

```ts
import { Command } from 'commander'
import chalk from 'chalk'
import { loadRegistry } from '../../agents/registry'
import { loadQuotaCache, probeQuota, saveQuotaCache } from '../../agents/quota'

export function agentCommand(): Command {
  const cmd = new Command('agent').description('Manage registered agents')

  cmd
    .command('probe <name>')
    .description('Force quota re-check for an agent and update cache')
    .action(async (name: string) => {
      const registry = await loadRegistry()
      const agent = registry.agents.find((a) => a.name === name)
      if (!agent) {
        console.error(chalk.red(`Unknown agent "${name}". Registered: ${registry.agents.map((a) => a.name).join(', ')}`))
        process.exit(1)
      }
      if (!agent.quotaCheckCmd) {
        console.log(chalk.dim(`Agent "${name}" has no quota check configured.`))
        return
      }
      console.log(chalk.cyan(`Probing quota for "${name}"...`))
      const exhausted = await probeQuota(agent)
      const cache = await loadQuotaCache()
      const now = new Date().toISOString()
      const ttl = agent.quotaCheckTTLHours ?? 6
      cache[name] = {
        exhausted,
        checkedAt: now,
        resetAt: new Date(Date.now() + ttl * 60 * 60 * 1000).toISOString(),
      }
      await saveQuotaCache(cache)
      const icon = exhausted ? chalk.red('✗ quota exhausted') : chalk.green('✓ quota available')
      console.log(`  ${icon}`)
    })

  return cmd
}
```

- [ ] **Step 2: Register in `src/cli/index.ts`**

Add import:
```ts
import { agentCommand } from './commands/agent'
```

Add before `program.parseAsync`:
```ts
program.addCommand(agentCommand())
```

- [ ] **Step 3: Build and smoke-test**

```bash
npm run build
node dist/cli/index.js agent probe gemini
node dist/cli/index.js agent probe unknown-agent
```
Expected: first shows quota state, second shows error with registered agents list

- [ ] **Step 4: Commit**

```bash
git add src/cli/commands/agent.ts src/cli/index.ts
git commit -m "feat(cli): chanakya agent probe <name> for forced quota re-check"
```

---

## Task 6: Rewrite `skills/spawn-agent.md`

**Files:**
- Modify: `skills/spawn-agent.md`

- [ ] **Step 1: Replace static model table with dynamic query instructions**

Replace the entire content of `skills/spawn-agent.md` with:

```markdown
# Selecting a Coding Agent

Load this skill before spawning any agent. Use `chanakya list` to get a live, availability-filtered list of agents and models instead of relying on hardcoded values.

## Step 1 — Query available models for your task

```bash
chanakya list --intent <intent> --effort <effort> --json
```

**intent** — pick the one that best matches the task:
- `coding` — implement, fix, refactor code
- `reasoning` — design decisions, architecture, analysis
- `reviewing` — code review, audit, quality check
- `text` — documentation, prose, summaries
- `image` — image generation or analysis

**effort** — pick based on task complexity:
- `low` — fast, cheap; good for straightforward impl tasks
- `medium` — balanced; good for most tasks
- `high` — more capable; use for complex logic or large context
- `xhigh` — near-max capability; use for hard reasoning or nuanced review
- `max` — maximum capability; use sparingly, most expensive

## Step 2 — Pick the top result

Use the first entry in the returned JSON array (sorted: available + quota-ok first, then closest effort match).

If the list is empty or all entries are unavailable/exhausted → **stop and report to user**. Do NOT fallback silently.

## Step 3 — Spawn

```bash
chanakya run --agent <agent> --model <model> '<task intent>'
```

## Example

```bash
# Task: implement a new TypeScript utility function
chanakya list --intent coding --effort medium --json
# → [{ "agent": "gemini", "model": "gemini-3-flash-preview", ... }, ...]

chanakya run --agent gemini --model gemini-3-flash-preview 'implement parseConfig() in src/config.ts'
```
```

- [ ] **Step 2: Verify skill file reads cleanly**

```bash
cat skills/spawn-agent.md
```
Expected: no hardcoded model IDs in the table, only the `chanakya list` flow

- [ ] **Step 3: Commit**

```bash
git add skills/spawn-agent.md
git commit -m "docs(skills): rewrite spawn-agent to use dynamic chanakya list"
```

---

## Task 7: Full Test Run + Build Verification

- [ ] **Step 1: Run all unit tests**

```bash
npx vitest run tests/unit/
```
Expected: all existing tests pass + new tests pass (no regressions in `catalog.test.ts`)

- [ ] **Step 2: Run full test suite**

```bash
npm test
```
Expected: all tests pass

- [ ] **Step 3: Build**

```bash
npm run build
```
Expected: clean build, no TypeScript errors

- [ ] **Step 4: End-to-end smoke test**

```bash
# List all models
node dist/cli/index.js list

# Filter by intent + effort
node dist/cli/index.js list --intent coding --effort low

# JSON output
node dist/cli/index.js list --intent reasoning --effort high --json

# Probe quota
node dist/cli/index.js agent probe gemini

# Verify models.json was created
cat ~/.chanakya/models.json | head -20
```

- [ ] **Step 5: Final commit**

```bash
git add .
git commit -m "chore: final build verification for model registry"
```
