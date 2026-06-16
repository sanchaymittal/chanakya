# Antigravity SubagentSpec Fidelity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Make the antigravity (`agy`) adapter honor `SubagentSpec` to the degree its CLI allows — prompt-prefixed persona + project contract, model from costBudget — and report an honest low-fidelity `AppliedSpec`. No behavior change when no spec is supplied.

**Architecture:** `agy` has no config surface for persona/skills/confinement (spike: `docs/research/30-antigravity.md`, `50-…` §5/§7). So persona + `projectContext.contractText` are **prepended to the `--print` intent** (`fidelity: prompt-only`); `costBudget.model` maps to `--model`. **Confinement is NOT enforceable from the CLI** (`--sandbox` is terminal-only, write path unconfined) → reported `enforcedBy: 'none'` and listed `unsupported`; the real fix is an external OS-jail (deferred, §12.5). Skills have no agy mechanism → `unsupported`. Ceiling ~0.3.

**Tech Stack:** TS ESM (`.js` imports), vitest (`bun --bun run vitest run` from `packages/adapters`), `@sanchaymittal/cnk-adapters`.

**Models:** Haiku (pure helpers) Task 1; Sonnet Task 2 (wiring).

**Backward-compat:** when `args.spec` is undefined, `buildAntigravityCommand` emits exactly today's argv (intent unchanged, no model unless `args.model`). Existing `antigravity-adapter.test.ts` must keep passing.

## ⚠️ WORKTREE DISCIPLINE (every task)
Subagent default cwd = MAIN checkout `/Users/sanchaymittal/github/chanakya` — DO NOT touch it. Work ONLY in `/Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088`: absolute paths; `cd <abs-worktree> &&` on every Bash call; pre-commit assert `git branch --show-current` == `claude/trusting-lalande-fa2088` else STOP.

---

### Task 1: `buildAntigravityPersonaPrefix` + `buildAntigravityAppliedSpec` (pure)

**Files:**
- Modify: `packages/adapters/src/adapters/antigravity.ts` (add imports + 2 exports + a persona map)
- Test: `packages/adapters/tests/antigravity-spec.test.ts` (new)

- [ ] **Step 1: Write the failing test** — create `packages/adapters/tests/antigravity-spec.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { buildAntigravityPersonaPrefix, buildAntigravityAppliedSpec } from '../src/adapters/antigravity.js'

describe('buildAntigravityPersonaPrefix', () => {
  it('no spec → empty string (intent unchanged)', () => {
    expect(buildAntigravityPersonaPrefix(undefined)).toBe('')
  })
  it('reviewer persona + contract → both in prefix', () => {
    const p = buildAntigravityPersonaPrefix({ persona: 'reviewer', projectContext: { contractText: 'CONTRACT_X' } })
    expect(p).toContain('reviewer')
    expect(p).toContain('CONTRACT_X')
  })
  it('custom persona uses personaPrompt', () => {
    expect(buildAntigravityPersonaPrefix({ persona: 'custom', personaPrompt: 'CUSTOM_Y' })).toContain('CUSTOM_Y')
  })
})

describe('buildAntigravityAppliedSpec', () => {
  it('persona prompt-only, skills unsupported, confinement unenforced; low ceiling', () => {
    const a = buildAntigravityAppliedSpec({ persona: 'worker', skills: { preload: ['tdd'] }, confinement: { mode: 'workspace-write' } })
    expect(a.persona.fidelity).toBe('prompt-only')
    expect(a.skills.method).toBe('unsupported')
    expect(a.confinement.enforcedBy).toBe('none')
    expect(a.unsupported).toContain('skills')
    expect(a.unsupported).toContain('confinement')
    expect(a.ceiling).toBeLessThanOrEqual(0.4)
  })
  it('unconfined request is not flagged unsupported (matches reality)', () => {
    const a = buildAntigravityAppliedSpec({ confinement: { mode: 'unconfined' } })
    expect(a.unsupported).not.toContain('confinement')
  })
  it('costBudget.model honored; effort/ephemeral unsupported', () => {
    const a = buildAntigravityAppliedSpec({ costBudget: { model: 'antigravity-gemini-3-flash', effort: 'low', ephemeral: true } })
    expect(a.costBudget.model).toBe('antigravity-gemini-3-flash')
    expect(a.unsupported).toContain('costBudget.effort')
    expect(a.unsupported).toContain('costBudget.ephemeral')
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/antigravity-spec.test.ts`

- [ ] **Step 3: Implement** — in `packages/adapters/src/adapters/antigravity.ts`, add near the top imports:

```ts
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'
```

After `DEFAULT_MODELS`, add:

```ts
const ANTIGRAVITY_PERSONA_PREFIX: Record<SubagentPersona, string> = {
  explorer: 'Operate as an explorer subagent: read-heavy exploration. Investigate and report; avoid edits unless asked.',
  reviewer: 'Operate as a reviewer subagent: read-only critique. Do not edit files; return findings with file:line references.',
  planner: 'Operate as a planner subagent: produce a step-by-step plan; do not edit files.',
  worker: 'Operate as a worker subagent: execute the task end-to-end and verify your work before finishing.',
  custom: '',
}

/**
 * agy has no persona/skill config surface, so persona + project contract are
 * prepended to the --print intent (fidelity 'prompt-only'). Returns '' when no
 * spec → intent unchanged. Skills are omitted (agy has no skill mechanism).
 */
export function buildAntigravityPersonaPrefix(spec: SubagentSpec | undefined): string {
  if (!spec) return ''
  const parts: string[] = []
  if (spec.persona === 'custom' && spec.personaPrompt) parts.push(spec.personaPrompt)
  else if (spec.persona && spec.persona !== 'custom') parts.push(ANTIGRAVITY_PERSONA_PREFIX[spec.persona])
  else if (spec.personaPrompt) parts.push(spec.personaPrompt)
  if (spec.projectContext?.contractText) parts.push(`Project contract:\n${spec.projectContext.contractText}`)
  return parts.join('\n\n')
}

/**
 * Honest fidelity report for antigravity (ceiling ~0.3). Persona/context are
 * prompt-only; skills have no agy mechanism; confinement is unenforceable from
 * the CLI (external OS-jail is the deferred real fix). Only costBudget.model maps.
 */
export function buildAntigravityAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const confMode = spec?.confinement?.mode ?? 'unconfined'
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const unsupported: string[] = []
  if (spec?.skills?.preload && spec.skills.preload.length > 0) unsupported.push('skills')
  if (spec?.confinement?.mode && spec.confinement.mode !== 'unconfined') unsupported.push('confinement')
  if (spec?.costBudget?.effort) unsupported.push('costBudget.effort')
  if (spec?.costBudget?.maxTurns !== undefined) unsupported.push('costBudget.maxTurns')
  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')
  const ceiling = Math.max(0, 0.4 - unsupported.length * 0.1)
  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'prompt-only' },
    projectContext: { method: hasContext ? 'prompt-prepend' : 'none', globalMemorySuppressed: false },
    skills: { preloaded: [], method: 'unsupported' },
    confinement: { mode: confMode, enforcedBy: 'none' },
    costBudget: { model: spec?.costBudget?.model, effort: spec?.costBudget?.effort, ephemeral: false },
    ceiling,
    unsupported,
  }
}
```

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/antigravity-spec.test.ts` (6 tests).

- [ ] **Step 5: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/adapters/src/adapters/antigravity.ts packages/adapters/tests/antigravity-spec.test.ts && git commit -m "feat(antigravity): persona prefix + buildAntigravityAppliedSpec (prompt-only, ceiling ~0.3)"
```

---

### Task 2: `buildAntigravityCommand` honors spec + `AntigravityAgentAdapter.planSpec`

**Files:**
- Modify: `packages/adapters/src/adapters/antigravity.ts`
- Test: `packages/adapters/tests/antigravity-spec.test.ts` (append)

- [ ] **Step 1: Write the failing test** (append):

```ts
import { buildAntigravityCommand, AntigravityAgentAdapter } from '../src/adapters/antigravity.js'

describe('buildAntigravityCommand — spec honored', () => {
  it('no spec → unchanged baseline (intent verbatim, no --model)', () => {
    const c = buildAntigravityCommand({ intent: 'hello', cwd: '/tmp' })
    const printArg = c.args.find((a) => a.startsWith('--print='))
    expect(printArg).toBe('--print=hello')
    expect(c.args).not.toContain('--model')
  })
  it('persona + contract prepended to --print; costBudget.model → --model', () => {
    const c = buildAntigravityCommand({
      intent: 'do x', cwd: '/tmp',
      spec: { persona: 'reviewer', projectContext: { contractText: 'CONTRACT_Z' }, costBudget: { model: 'antigravity-gemini-3-flash' } },
    })
    const printArg = c.args.find((a) => a.startsWith('--print='))!
    expect(printArg).toContain('reviewer')
    expect(printArg).toContain('CONTRACT_Z')
    expect(printArg).toContain('do x')
    const mi = c.args.indexOf('--model')
    expect(c.args[mi + 1]).toBe('antigravity-gemini-3-flash')
  })
})

describe('AntigravityAgentAdapter.planSpec', () => {
  it('delegates to buildAntigravityAppliedSpec', () => {
    const ad = new AntigravityAgentAdapter()
    const a = ad.planSpec!({ persona: 'explorer' }, { intent: 'x', cwd: '/tmp' })
    expect(a.persona.appliedAs).toBe('explorer')
    expect(a.persona.fidelity).toBe('prompt-only')
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — same vitest command on `tests/antigravity-spec.test.ts`.

- [ ] **Step 3: Implement** in `packages/adapters/src/adapters/antigravity.ts`:

(a) Replace the model + print-arg section of `buildAntigravityCommand`. Currently:
```ts
  if (args.model && args.model !== 'auto') {
    cliArgs.push('--model', args.model)
  }

  // Keep the user prompt in the flag value so prompts beginning with '-' do
  // not become argv flags.
  cliArgs.push(`--print=${args.intent}`)
  return { command, args: cliArgs }
```
with:
```ts
  const model = args.spec?.costBudget?.model ?? args.model
  if (model && model !== 'auto') {
    cliArgs.push('--model', model)
  }

  // Prepend persona + project contract to the prompt (agy has no config surface);
  // keep it in the flag value so prompts beginning with '-' do not become argv flags.
  const prefix = buildAntigravityPersonaPrefix(args.spec)
  const promptText = prefix ? `${prefix}\n\n${args.intent}` : args.intent
  cliArgs.push(`--print=${promptText}`)
  return { command, args: cliArgs }
```

(b) Add the `planSpec` method to `AntigravityAgentAdapter` (after the constructor):
```ts
  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildAntigravityAppliedSpec(spec)
  }
```

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/antigravity-spec.test.ts tests/antigravity-adapter.test.ts` (spec + baseline both green).

- [ ] **Step 5: Full regression + tsc:**
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run build
```
Both clean. Report tsc result.

- [ ] **Step 6: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/adapters/src/adapters/antigravity.ts packages/adapters/tests/antigravity-spec.test.ts && git commit -m "feat(antigravity): buildAntigravityCommand honors spec (prompt-prefix + model) + planSpec"
```

---

## Self-Review

**Spec coverage (`50-…` §5 antigravity row + §7):** persona/context → prompt-prefix (`prompt-only`) Tasks 1–2; model → `--model` Task 2; skills/confinement/effort → honest `unsupported` Task 1; planSpec Tasks 1–2; backward-compat (no spec → verbatim intent) Task 2 baseline test. OS-jail confinement is explicitly out of scope (deferred §12.5). ✓

**Placeholder scan:** none.

**Type consistency:** `buildAntigravityPersonaPrefix`/`buildAntigravityAppliedSpec`/`ANTIGRAVITY_PERSONA_PREFIX` consistent; `AppliedSpec`/`SubagentSpec`/`SubagentPersona` imported once.

**Watch:** `AntigravityAgentAdapter` extends `HeadlessCliAgentAdapter`; adding `planSpec` is additive (the base lacks it; `AgentAdapter.planSpec?` is optional). `buildAntigravityCommand` reads `args.spec` (now on `AgentAdapterStartArgs`).
