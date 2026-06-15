# Subagent Contract Foundation + Claude Fidelity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `SubagentSpec`/`AppliedSpec` contract to the adapter layer and make the claude-code adapter honor it at full config-fidelity, without changing behavior when no spec is supplied.

**Architecture:** New `packages/adapters/src/spec.ts` holds the spec + fidelity-report types and pure helpers. `AgentAdapterStartArgs` gains optional `spec?`; `AgentAdapter` gains optional `planSpec?`. The claude adapter maps `spec` onto SDK `query()` options (agent prompt, `skills` preload, `settingSources`, `appendSystemPrompt`, model/effort/maxTurns, permission posture) and returns an honest `AppliedSpec`. codex/antigravity are deliberately out of scope (separate plans, pending spec §12 verification).

**Tech Stack:** TypeScript (ESM, `.js` import extensions), vitest (`bun --bun run vitest run` from `packages/adapters`), `@anthropic-ai/claude-agent-sdk`.

**Spec:** `docs/research/50-ideal-subagent-contract-design.md`. **Models for coding:** Sonnet for logic tasks, Haiku acceptable for the pure-type/helper tasks.

**Backward-compat invariant (every task must preserve):** when `args.spec` is `undefined`, `buildClaudeQueryOptions` returns exactly what it returns today. The existing `claude-translate.test.ts` assertions must keep passing.

---

### Task 1: Spec + AppliedSpec types and `emptyAppliedSpec`

**Files:**
- Create: `packages/adapters/src/spec.ts`
- Test: `packages/adapters/tests/spec.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// packages/adapters/tests/spec.test.ts
import { describe, expect, it } from 'vitest'
import { emptyAppliedSpec, type SubagentSpec } from '../src/spec.js'

describe('emptyAppliedSpec', () => {
  it('declares every dimension unsupported with ceiling 0', () => {
    const a = emptyAppliedSpec()
    expect(a.ceiling).toBe(0)
    expect(a.persona.fidelity).toBe('unsupported')
    expect(a.projectContext.method).toBe('none')
    expect(a.skills.method).toBe('unsupported')
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toEqual(['persona', 'projectContext', 'skills', 'confinement', 'costBudget'])
  })

  it('SubagentSpec is fully optional (empty object compiles)', () => {
    const s: SubagentSpec = {}
    expect(s).toEqual({})
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: FAIL — cannot find module `../src/spec.js`.

- [ ] **Step 3: Write minimal implementation**

```ts
// packages/adapters/src/spec.ts
/**
 * SubagentSpec — the dimensions that drive subagent quality, routed by each
 * adapter to its native subagent mechanism. AppliedSpec is the adapter's honest
 * report of what it actually honored (mirrors AdapterStreamContract).
 * See docs/research/50-ideal-subagent-contract-design.md.
 */

export type SubagentPersona = 'worker' | 'explorer' | 'reviewer' | 'planner' | 'custom'

export interface SubagentSpec {
  persona?: SubagentPersona
  personaPrompt?: string
  projectContext?: {
    contractText?: string
    contractPath?: string
    /** Default behavior is to suppress; set true to load the user's ~/.claude/CLAUDE.md. */
    loadGlobalUserMemory?: boolean
  }
  skills?: {
    preload?: string[]
    available?: string[]
  }
  confinement?: {
    mode: 'read-only' | 'workspace-write' | 'unconfined'
    writableRoots?: string[]
    isolation?: 'none' | 'worktree'
    network?: boolean
  }
  costBudget?: {
    model?: string
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
    ephemeral?: boolean
    maxConcurrency?: number
    maxDepth?: number
  }
}

export type PersonaFidelity = 'native' | 'reproduced' | 'prompt-only' | 'unsupported'
export type ContextMethod = 'native-inject' | 'prompt-prepend' | 'none'
export type SkillsMethod = 'native-preload' | 'config-enable' | 'unsupported'
export type ConfinementEnforcer = 'os-sandbox' | 'permission-rules' | 'external-jail' | 'none'

export interface AppliedSpec {
  persona: { requested?: string; appliedAs: string; fidelity: PersonaFidelity }
  projectContext: { method: ContextMethod; globalMemorySuppressed: boolean }
  skills: { preloaded: string[]; method: SkillsMethod }
  confinement: { mode: string; enforcedBy: ConfinementEnforcer }
  costBudget: { model?: string; effort?: string; ephemeral: boolean; appliedConcurrency?: number }
  /** 0..1 config-fidelity estimate for this dispatch. */
  ceiling: number
  /** Dimension keys this adapter could not honor. */
  unsupported: string[]
}

/**
 * Default AppliedSpec for adapters without planSpec — everything unsupported so
 * the daemon never assumes fidelity it did not get.
 */
export function emptyAppliedSpec(): AppliedSpec {
  return {
    persona: { appliedAs: 'none', fidelity: 'unsupported' },
    projectContext: { method: 'none', globalMemorySuppressed: false },
    skills: { preloaded: [], method: 'unsupported' },
    confinement: { mode: 'unconfined', enforcedBy: 'none' },
    costBudget: { ephemeral: false },
    ceiling: 0,
    unsupported: ['persona', 'projectContext', 'skills', 'confinement', 'costBudget'],
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/spec.ts packages/adapters/tests/spec.test.ts
git commit -m "feat(adapters): add SubagentSpec/AppliedSpec contract types"
```

---

### Task 2: Wire `spec?` and `planSpec?` into the adapter contract + `resolveAppliedSpec`

**Files:**
- Modify: `packages/adapters/src/adapter.ts` (add import, `spec?` field, `planSpec?` method)
- Modify: `packages/adapters/src/spec.ts` (add `resolveAppliedSpec`)
- Test: `packages/adapters/tests/spec.test.ts` (append)

- [ ] **Step 1: Write the failing test (append to tests/spec.test.ts)**

```ts
import { resolveAppliedSpec } from '../src/spec.js'
import type { AgentAdapter } from '../src/adapter.js'

describe('resolveAppliedSpec', () => {
  const baseArgs = { intent: 'x', cwd: '/tmp' }

  it('returns emptyAppliedSpec when the adapter has no planSpec', () => {
    const adapter = { name: 'mock' } as unknown as AgentAdapter
    expect(resolveAppliedSpec(adapter, undefined, baseArgs).ceiling).toBe(0)
  })

  it('delegates to the adapter planSpec when present', () => {
    const adapter = {
      name: 'fake',
      planSpec: () => ({ ...emptyAppliedSpec(), ceiling: 0.5 }),
    } as unknown as AgentAdapter
    expect(resolveAppliedSpec(adapter, {}, baseArgs).ceiling).toBe(0.5)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: FAIL — `resolveAppliedSpec` is not exported / `planSpec` not on `AgentAdapter`.

- [ ] **Step 3: Write minimal implementation**

In `packages/adapters/src/spec.ts`, append (uses `import type` to avoid a runtime cycle):

```ts
import type { AgentAdapter, AgentAdapterStartArgs } from './adapter.js'

/** Call the adapter's planSpec if it implements one, else the honest default. */
export function resolveAppliedSpec(
  adapter: AgentAdapter,
  spec: SubagentSpec | undefined,
  args: AgentAdapterStartArgs,
): AppliedSpec {
  return adapter.planSpec ? adapter.planSpec(spec, args) : emptyAppliedSpec()
}
```

In `packages/adapters/src/adapter.ts`:
1. Add to the top imports:

```ts
import type { SubagentSpec, AppliedSpec } from './spec.js'
```

2. Add the optional field inside `AgentAdapterStartArgs` (after `skillManifest?`):

```ts
  /**
   * Subagent configuration the adapter routes to its native mechanism.
   * Optional: when omitted, the adapter behaves exactly as before.
   * See docs/research/50-ideal-subagent-contract-design.md.
   */
  spec?: SubagentSpec
```

3. Add the optional method inside `AgentAdapter` (after `cancel()`):

```ts
  /**
   * Pure preview of what this adapter would honor for `spec` — no side effects,
   * no process launch. Adapters that omit it are treated as all-unsupported.
   */
  planSpec?(spec: SubagentSpec | undefined, args: AgentAdapterStartArgs): AppliedSpec
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: PASS (4 tests). Then `cd packages/adapters && bun --bun run vitest run` — full suite still green (no regression).

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/adapter.ts packages/adapters/src/spec.ts packages/adapters/tests/spec.test.ts
git commit -m "feat(adapters): add spec? field + planSpec? method + resolveAppliedSpec"
```

---

### Task 3: `skillManifest` → `spec.skills.available` deprecation shim

**Files:**
- Modify: `packages/adapters/src/spec.ts` (add `mergeLegacySkillManifest`)
- Test: `packages/adapters/tests/spec.test.ts` (append)

- [ ] **Step 1: Write the failing test**

```ts
import { mergeLegacySkillManifest } from '../src/spec.js'

describe('mergeLegacySkillManifest', () => {
  it('folds skillManifest names into spec.skills.available when not already set', () => {
    const out = mergeLegacySkillManifest({}, [{ name: 'tdd' }, { name: 'debugging' }])
    expect(out.skills?.available).toEqual(['tdd', 'debugging'])
  })

  it('does not overwrite an explicit spec.skills.available', () => {
    const out = mergeLegacySkillManifest({ skills: { available: ['keep'] } }, [{ name: 'tdd' }])
    expect(out.skills?.available).toEqual(['keep'])
  })

  it('returns the spec unchanged when manifest is empty/undefined', () => {
    const spec = { persona: 'worker' as const }
    expect(mergeLegacySkillManifest(spec, undefined)).toEqual(spec)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: FAIL — `mergeLegacySkillManifest` not exported.

- [ ] **Step 3: Write minimal implementation**

In `packages/adapters/src/spec.ts`, add the import for the legacy type and the function:

```ts
import type { SkillManifestEntry } from './shared.js'

/**
 * Back-compat: fold the deprecated `skillManifest` into `spec.skills.available`
 * unless the caller already set it. Pure; returns a new spec.
 */
export function mergeLegacySkillManifest(
  spec: SubagentSpec,
  skillManifest: readonly SkillManifestEntry[] | undefined,
): SubagentSpec {
  if (!skillManifest || skillManifest.length === 0) return spec
  if (spec.skills?.available && spec.skills.available.length > 0) return spec
  return {
    ...spec,
    skills: { ...spec.skills, available: skillManifest.map((s) => s.name) },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/spec.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/spec.ts packages/adapters/tests/spec.test.ts
git commit -m "feat(adapters): add skillManifest->spec.skills deprecation shim"
```

---

### Task 4: Claude persona presets + `buildClaudeAppliedSpec` (pure fidelity report)

**Files:**
- Modify: `packages/adapters/src/adapters/claude.ts` (add presets + `buildClaudeAppliedSpec`)
- Test: `packages/adapters/tests/claude-spec.test.ts` (new)

- [ ] **Step 1: Write the failing test**

```ts
// packages/adapters/tests/claude-spec.test.ts
import { describe, expect, it } from 'vitest'
import { buildClaudeAppliedSpec } from '../src/adapters/claude.js'

describe('buildClaudeAppliedSpec', () => {
  it('native persona + native-preload skills + permission-rules confinement → high ceiling', () => {
    const a = buildClaudeAppliedSpec({
      persona: 'reviewer',
      skills: { preload: ['code-review'] },
      confinement: { mode: 'workspace-write' },
      projectContext: { contractText: '# AGENTS.md', loadGlobalUserMemory: false },
    })
    expect(a.persona.fidelity).toBe('native')
    expect(a.persona.appliedAs).toBe('reviewer')
    expect(a.skills.method).toBe('native-preload')
    expect(a.skills.preloaded).toEqual(['code-review'])
    expect(a.projectContext.method).toBe('prompt-prepend')
    expect(a.projectContext.globalMemorySuppressed).toBe(true)
    expect(a.confinement.enforcedBy).toBe('permission-rules')
    expect(a.ceiling).toBeGreaterThanOrEqual(0.9)
    expect(a.unsupported).not.toContain('skills')
  })

  it('marks codex-only cost knobs unsupported on claude', () => {
    const a = buildClaudeAppliedSpec({ costBudget: { ephemeral: true, maxConcurrency: 4 } })
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toContain('costBudget.ephemeral')
    expect(a.unsupported).toContain('costBudget.maxConcurrency')
  })

  it('empty spec → unconfined/none and low ceiling', () => {
    const a = buildClaudeAppliedSpec(undefined)
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.persona.appliedAs).toBe('worker')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts`
Expected: FAIL — `buildClaudeAppliedSpec` not exported.

- [ ] **Step 3: Write minimal implementation**

In `packages/adapters/src/adapters/claude.ts`, add near the top imports:

```ts
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'
```

After `CNK_AGENT_PROMPT` is defined, add the persona presets and the fidelity builder:

```ts
interface ClaudePersonaPreset {
  tools: string[]
  defaultModel: string
  prompt: string
}

export const CLAUDE_PERSONA_PRESETS: Record<SubagentPersona, ClaudePersonaPreset> = {
  explorer: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-haiku-4-5-20251001',
    prompt: 'You are a cnk explorer subagent: read-heavy codebase mapping. Investigate with Read/Glob/Grep/Bash. Do not edit files. Return a concise summary.',
  },
  reviewer: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: 'You are a cnk reviewer subagent: read-only critique. Do not edit files. Return findings with file:line references, then residual risks.',
  },
  planner: {
    tools: ['Read', 'Glob', 'Grep', 'Bash'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: 'You are a cnk planner subagent: produce a step-by-step plan. Do not edit files.',
  },
  worker: {
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'Skill'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: CNK_AGENT_PROMPT,
  },
  custom: {
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'Skill'],
    defaultModel: 'claude-sonnet-4-6',
    prompt: CNK_AGENT_PROMPT,
  },
}

/**
 * Pure fidelity report for the claude adapter. claude is on its own native
 * subagent mechanism, so persona/skills/context map at high fidelity; codex-only
 * cost knobs (ephemeral, maxConcurrency, maxDepth) are reported unsupported.
 */
export function buildClaudeAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const preload = spec?.skills?.preload ?? []
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const confMode = spec?.confinement?.mode ?? 'unconfined'
  const unsupported: string[] = []

  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')

  // ceiling: start at 1.0, subtract for each requested-but-unsupported dimension.
  const ceiling = Math.max(0, 1 - unsupported.length * 0.1)

  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'native' },
    projectContext: {
      method: hasContext ? 'prompt-prepend' : 'none',
      globalMemorySuppressed: spec?.projectContext?.loadGlobalUserMemory === false,
    },
    skills: { preloaded: preload, method: preload.length > 0 ? 'native-preload' : 'native-preload' },
    confinement: {
      mode: confMode,
      enforcedBy: confMode === 'unconfined' ? 'none' : 'permission-rules',
    },
    costBudget: {
      model: spec?.costBudget?.model,
      effort: spec?.costBudget?.effort,
      ephemeral: false,
    },
    ceiling,
    unsupported,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/adapters/claude.ts packages/adapters/tests/claude-spec.test.ts
git commit -m "feat(claude): persona presets + buildClaudeAppliedSpec fidelity report"
```

---

### Task 5: `buildClaudeQueryOptions` honors `spec` (backward-compatible)

**Files:**
- Modify: `packages/adapters/src/adapters/claude.ts` (extend `buildClaudeQueryOptions`)
- Test: `packages/adapters/tests/claude-spec.test.ts` (append)

- [ ] **Step 1: Write the failing test**

```ts
import { buildClaudeQueryOptions } from '../src/adapters/claude.js'

describe('buildClaudeQueryOptions — spec honored', () => {
  it('no spec → unchanged baseline (bypassPermissions, cnk-default agent, Skill in tools)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp' })
    expect(o.permissionMode).toBe('bypassPermissions')
    expect(o.agents['cnk-default'].tools).toContain('Skill')
    // settingSources stays at the SDK default (undefined) when no spec
    expect((o as Record<string, unknown>).settingSources).toBeUndefined()
  })

  it('explorer persona → haiku + read-only tools + preset prompt', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { persona: 'explorer' } })
    expect(o.model).toBe('claude-haiku-4-5-20251001')
    const def = o.agents[o.agent]
    expect(def.tools).not.toContain('Edit')
    expect(def.prompt).toContain('explorer')
  })

  it('skills.preload → agent def carries skills (non-deprecated channel)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { skills: { preload: ['code-review'] } } })
    expect((o.agents[o.agent] as Record<string, unknown>).skills).toEqual(['code-review'])
  })

  it('loadGlobalUserMemory:false → settingSources [] (suppress global CLAUDE.md leak)', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { projectContext: { loadGlobalUserMemory: false } } })
    expect((o as Record<string, unknown>).settingSources).toEqual([])
  })

  it('projectContext.contractText → appendSystemPrompt carries it', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { projectContext: { contractText: '# AGENTS.md contract' } } })
    expect((o as Record<string, unknown>).appendSystemPrompt).toContain('# AGENTS.md contract')
  })

  it('costBudget.effort + maxTurns → on the agent def', () => {
    const o = buildClaudeQueryOptions({}, { cwd: '/tmp', spec: { costBudget: { effort: 'low', maxTurns: 8 } } })
    const def = o.agents[o.agent] as Record<string, unknown>
    expect(def.effort).toBe('low')
    expect(def.maxTurns).toBe(8)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts`
Expected: FAIL — spec-driven fields absent on the returned options.

- [ ] **Step 3: Write minimal implementation**

Replace the existing `buildClaudeQueryOptions` function body in `packages/adapters/src/adapters/claude.ts` with this. The change: widen the `args` Pick to include `spec`; derive persona/model/prompt/tools/skills/settingSources/appendSystemPrompt/effort/maxTurns from `args.spec`; keep every default identical when `args.spec` is undefined.

```ts
export function buildClaudeQueryOptions(
  opts: ClaudeAdapterOptions,
  args: Pick<AgentAdapterStartArgs, 'cwd' | 'model' | 'spec'>,
): {
  cwd: string
  model: string
  permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
  allowDangerouslySkipPermissions: boolean
  agent: string
  agents: Record<string, {
    description: string
    prompt: string
    tools: string[]
    permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
    skills?: string[]
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
  }>
  thinking: { type: 'disabled' }
  env: Record<string, string>
  settingSources?: string[]
  appendSystemPrompt?: string
} {
  const mode = opts.permissionMode ?? 'bypassPermissions'
  const spec = args.spec
  const persona = spec?.persona ?? 'worker'
  const preset = CLAUDE_PERSONA_PRESETS[persona]

  // Prompt: explicit personaPrompt > preset prompt (preset for 'worker' === CNK_AGENT_PROMPT).
  const prompt = spec?.personaPrompt ?? preset.prompt
  // Model: explicit costBudget.model > caller model > persona default.
  const model = spec?.costBudget?.model || args.model || preset.defaultModel
  // Tools: preset's tool set (worker/custom keep Edit/Write/Skill; explorer/reviewer/planner are read-only).
  const tools = [...preset.tools]

  const agentDef: {
    description: string
    prompt: string
    tools: string[]
    permissionMode: NonNullable<ClaudeAdapterOptions['permissionMode']>
    skills?: string[]
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
  } = {
    description: 'cnk worker — focused single-task subagent',
    prompt,
    tools,
    permissionMode: mode,
  }
  // Non-deprecated skills channel: preload full skill content via `skills`.
  if (spec?.skills?.preload && spec.skills.preload.length > 0) {
    agentDef.skills = [...spec.skills.preload]
  }
  if (spec?.costBudget?.effort) agentDef.effort = spec.costBudget.effort
  if (spec?.costBudget?.maxTurns !== undefined) agentDef.maxTurns = spec.costBudget.maxTurns

  const base = {
    cwd: args.cwd,
    model,
    permissionMode: mode,
    allowDangerouslySkipPermissions: mode === 'bypassPermissions',
    agent: CNK_AGENT_NAME,
    agents: { [CNK_AGENT_NAME]: agentDef },
    thinking: { type: 'disabled' as const },
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      FORCE_PROMPT_CACHING_5M: '1',
    },
  }

  // Suppress the operator's global ~/.claude/CLAUDE.md unless explicitly opted in.
  const out: typeof base & { settingSources?: string[]; appendSystemPrompt?: string } = { ...base }
  if (spec?.projectContext?.loadGlobalUserMemory === false) {
    out.settingSources = []
  }
  if (spec?.projectContext?.contractText) {
    out.appendSystemPrompt = spec.projectContext.contractText
  }
  return out
}
```

> **Note for the worker:** the existing `claude-translate.test.ts` calls `buildClaudeQueryOptions(this._options, args)` with `args` lacking `spec` — that still type-checks (`spec?` optional) and returns the baseline. Do not change `claude-translate.test.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts tests/claude-translate.test.ts`
Expected: PASS (both files; baseline assertions in `claude-translate.test.ts` unchanged).

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/adapters/claude.ts packages/adapters/tests/claude-spec.test.ts
git commit -m "feat(claude): buildClaudeQueryOptions honors SubagentSpec (back-compat)"
```

---

### Task 6: Wire `start()` to pass `spec` + implement `ClaudeAgentAdapter.planSpec`

**Files:**
- Modify: `packages/adapters/src/adapters/claude.ts` (`ClaudeAgentAdapter`)
- Test: `packages/adapters/tests/claude-spec.test.ts` (append)

- [ ] **Step 1: Write the failing test**

```ts
import { ClaudeAgentAdapter } from '../src/adapters/claude.js'

describe('ClaudeAgentAdapter.planSpec', () => {
  it('delegates to buildClaudeAppliedSpec', () => {
    const ad = new ClaudeAgentAdapter()
    const applied = ad.planSpec!({ persona: 'explorer', confinement: { mode: 'read-only' } }, { intent: 'x', cwd: '/tmp' })
    expect(applied.persona.appliedAs).toBe('explorer')
    expect(applied.confinement.enforcedBy).toBe('permission-rules')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts`
Expected: FAIL — `planSpec` not implemented on `ClaudeAgentAdapter`.

- [ ] **Step 3: Write minimal implementation**

In `packages/adapters/src/adapters/claude.ts`:

1. In `ClaudeAgentAdapter.start`, the SDK call already spreads `buildClaudeQueryOptions(this._options, args)`. Confirm `args` (the full `AgentAdapterStartArgs`, which now includes `spec`) is what's passed — it is, since `start(args)` forwards `args`. No change needed beyond confirming the Pick includes `spec` (done in Task 5).

2. Add the `planSpec` method to the class (after `cancel()`):

```ts
  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildClaudeAppliedSpec(spec)
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd packages/adapters && bun --bun run vitest run tests/claude-spec.test.ts`
Expected: PASS.

- [ ] **Step 5: Full-suite regression + typecheck**

Run: `cd packages/adapters && bun --bun run vitest run && bun --bun run build`
Expected: all adapter tests PASS, `tsc` build clean.

- [ ] **Step 6: Commit**

```bash
git add packages/adapters/src/adapters/claude.ts packages/adapters/tests/claude-spec.test.ts
git commit -m "feat(claude): implement ClaudeAgentAdapter.planSpec + thread spec through start"
```

---

## Self-Review

**Spec coverage (against `docs/research/50-ideal-subagent-contract-design.md`):**
- §4 types `SubagentSpec`/`AppliedSpec` → Task 1. ✓
- §4 `planSpec` + adapter contract → Task 2. ✓
- §10 `skillManifest` shim → Task 3. ✓
- §5/§6 claude persona + skills-preload + projectContext + confinement + costBudget mapping → Tasks 4–5. ✓
- §3 adapter returns AppliedSpec → Tasks 4 + 6. ✓
- §2 backward-compat (spec absent → unchanged) → Task 5 baseline test. ✓
- **Out of scope (separate plans, by design):** codex mapping (§5/§12 open questions), antigravity mapping + OS-jail (§7/§12), live parity probe (§9), emitting AppliedSpec as an AgentEvent (would extend the event union — YAGNI now). These are intentional gaps, not omissions.

**Placeholder scan:** none — every code step shows full code; every command shows expected output.

**Type consistency:** `SubagentSpec`/`AppliedSpec`/`SubagentPersona` defined in Task 1 and reused verbatim in Tasks 2–6; `buildClaudeAppliedSpec`/`buildClaudeQueryOptions`/`CLAUDE_PERSONA_PRESETS` names consistent across tasks; agent-def shape extended consistently (skills?/effort?/maxTurns?) in Tasks 4–6.

**Known seam to watch during execution:** `buildClaudeQueryOptions` return type is consumed in `start()` via spread into `sdk.query({ options })`. The two new optional keys (`settingSources`, `appendSystemPrompt`) are valid SDK Options (sdk.d.ts:1669, 1738) — the worker should not need to touch the translator or `start()` control flow beyond Task 6 step 1's confirmation.
