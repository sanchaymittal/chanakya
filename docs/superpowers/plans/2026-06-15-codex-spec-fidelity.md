# Codex SubagentSpec Fidelity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make the codex adapter honor `SubagentSpec` — reproducing codex's tuned worker behavior via prompt-prefixed persona/context/skills + native `ThreadOptions` confinement/cost — without changing behavior when no spec is supplied.

**Architecture:** Builds on the contract already in this branch (`packages/adapters/src/spec.ts`, `adapter.ts`). Codex has no headless persona-selection (spike, `docs/research/50-…` §12), so persona/projectContext/skills are **prompt-prefixed onto the intent** (additive on codex's tuned base — `fidelity: reproduced`), while confinement/cost map to native SDK `ThreadOptions` (`sandboxMode, modelReasoningEffort, additionalDirectories, networkAccessEnabled, model`). Codex ceiling ~0.85.

**Tech Stack:** TypeScript ESM (`.js` imports), vitest (`bun --bun run vitest run` from `packages/adapters`), `@openai/codex-sdk@0.128`.

**Models for coding:** Haiku for Task 1 (pure helpers), Sonnet for Tasks 2–3 (adapter integration).

**Backward-compat invariant:** when `args.spec` is undefined, `buildCodexStartOptions` returns the same 3 fields it returns today and `start()` passes the same `startThread`/`runStreamed` arguments. Existing `codex-adapter.test.ts` must keep passing.

## ⚠️ WORKTREE DISCIPLINE (every task)
Subagents' default cwd is the MAIN checkout `/Users/sanchaymittal/github/chanakya` — DO NOT touch it. Work ONLY in `/Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088`: absolute paths for file ops, `cd <abs-worktree> &&` on every Bash call, and a pre-commit `git branch --show-current` assert (must be `claude/trusting-lalande-fa2088`).

---

### Task 1: `buildCodexAppliedSpec` + codex persona prefix (pure)

**Files:**
- Modify: `packages/adapters/src/adapters/codex.ts` (add imports + 3 exports near the top, after `DEFAULT_MODELS`)
- Test: `packages/adapters/tests/codex-spec.test.ts` (new)

- [ ] **Step 1: Write the failing test** — create `packages/adapters/tests/codex-spec.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { buildCodexAppliedSpec, buildCodexPersonaPrefix } from '../src/adapters/codex.js'

describe('buildCodexAppliedSpec', () => {
  it('reproduced persona + os-sandbox + config-enable skills; ceiling 0.85 when fully honored', () => {
    const a = buildCodexAppliedSpec({
      persona: 'reviewer',
      skills: { preload: ['code-review'] },
      confinement: { mode: 'workspace-write' },
      projectContext: { contractText: '# AGENTS.md' },
    })
    expect(a.persona.fidelity).toBe('reproduced')
    expect(a.persona.appliedAs).toBe('reviewer')
    expect(a.skills.method).toBe('config-enable')
    expect(a.projectContext.method).toBe('prompt-prepend')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
    expect(a.ceiling).toBeCloseTo(0.85)
    expect(a.unsupported).toEqual([])
  })

  it('marks SDK-0.128-unsupported cost knobs', () => {
    const a = buildCodexAppliedSpec({ costBudget: { ephemeral: true, maxConcurrency: 4, maxDepth: 2 } })
    expect(a.costBudget.ephemeral).toBe(false)
    expect(a.unsupported).toContain('costBudget.ephemeral')
    expect(a.unsupported).toContain('costBudget.maxConcurrency')
    expect(a.unsupported).toContain('costBudget.maxDepth')
  })

  it('unconfined → enforcedBy none', () => {
    expect(buildCodexAppliedSpec({ confinement: { mode: 'unconfined' } }).confinement.enforcedBy).toBe('none')
  })
})

describe('buildCodexPersonaPrefix', () => {
  it('no spec → empty string (back-compat: intent unchanged)', () => {
    expect(buildCodexPersonaPrefix(undefined)).toBe('')
  })
  it('reviewer persona → read-only instruction prefix', () => {
    expect(buildCodexPersonaPrefix({ persona: 'reviewer' })).toContain('reviewer')
  })
  it('custom persona uses personaPrompt; includes contract + skills', () => {
    const p = buildCodexPersonaPrefix({
      persona: 'custom',
      personaPrompt: 'CUSTOM_BODY',
      projectContext: { contractText: 'CONTRACT' },
      skills: { preload: ['tdd', 'debug'] },
    })
    expect(p).toContain('CUSTOM_BODY')
    expect(p).toContain('CONTRACT')
    expect(p).toContain('tdd, debug')
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts`

- [ ] **Step 3: Implement** — in `packages/adapters/src/adapters/codex.ts`, add near the top imports:

```ts
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'
```

Immediately after the `DEFAULT_MODELS` constant, add:

```ts
const CODEX_PERSONA_PREFIX: Record<SubagentPersona, string> = {
  explorer: 'You are operating as an explorer subagent: read-heavy codebase exploration. Investigate and report; do not make edits unless explicitly asked.',
  reviewer: 'You are operating as a reviewer subagent: read-only critique. Do not edit files; return findings with file:line references, then residual risks.',
  planner: 'You are operating as a planner subagent: produce a step-by-step plan; do not edit files.',
  worker: 'You are operating as a worker subagent: execute the task end-to-end and verify your work before reporting done.',
  custom: '',
}

/**
 * Codex cannot select a persona in headless exec (spike: docs/research/50-… §12),
 * so persona/context/skills are prepended to the intent (additive on codex's tuned
 * base — fidelity 'reproduced'). Returns '' when no spec → intent unchanged.
 */
export function buildCodexPersonaPrefix(spec: SubagentSpec | undefined): string {
  if (!spec) return ''
  const parts: string[] = []
  if (spec.persona === 'custom' && spec.personaPrompt) parts.push(spec.personaPrompt)
  else if (spec.persona && spec.persona !== 'custom') parts.push(CODEX_PERSONA_PREFIX[spec.persona])
  else if (spec.personaPrompt) parts.push(spec.personaPrompt)
  if (spec.projectContext?.contractText) parts.push(`Project contract:\n${spec.projectContext.contractText}`)
  if (spec.skills?.preload && spec.skills.preload.length > 0) {
    parts.push(`Use these skills as relevant: ${spec.skills.preload.join(', ')}.`)
  }
  return parts.join('\n\n')
}

/**
 * Pure fidelity report for codex. Persona is 'reproduced' (prompt-prefix, not native
 * selection) so the base ceiling is 0.85; confinement maps to a real OS sandbox.
 * ephemeral / maxConcurrency / maxDepth are not in SDK-0.128 ThreadOptions → unsupported.
 */
export function buildCodexAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const confMode = spec?.confinement?.mode ?? 'workspace-write'
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const preload = spec?.skills?.preload ?? []
  const unsupported: string[] = []
  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')
  const ceiling = Math.max(0, 0.85 - unsupported.length * 0.1)
  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'reproduced' },
    projectContext: { method: hasContext ? 'prompt-prepend' : 'none', globalMemorySuppressed: false },
    skills: { preloaded: preload, method: 'config-enable' },
    confinement: { mode: confMode, enforcedBy: confMode === 'unconfined' ? 'none' : 'os-sandbox' },
    costBudget: { model: spec?.costBudget?.model, effort: spec?.costBudget?.effort, ephemeral: false },
    ceiling,
    unsupported,
  }
}
```

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts` (6 tests).

- [ ] **Step 5: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/adapters/src/adapters/codex.ts packages/adapters/tests/codex-spec.test.ts && git commit -m "feat(codex): persona prefix + buildCodexAppliedSpec fidelity report"
```

---

### Task 2: `buildCodexStartOptions` maps spec → native ThreadOptions

**Files:**
- Modify: `packages/adapters/src/adapters/codex.ts` (`buildCodexStartOptions` + 2 small map helpers)
- Test: `packages/adapters/tests/codex-spec.test.ts` (append)

- [ ] **Step 1: Write the failing test** (append):

```ts
import { buildCodexStartOptions } from '../src/adapters/codex.js'

describe('buildCodexStartOptions — spec → ThreadOptions', () => {
  it('no spec → unchanged baseline (workspace-write, never, no extras)', () => {
    const o = buildCodexStartOptions({})
    expect(o.sandboxMode).toBe('workspace-write')
    expect(o.approvalPolicy).toBe('never')
    expect(o.modelReasoningEffort).toBeUndefined()
    expect(o.additionalDirectories).toBeUndefined()
    expect(o.networkAccessEnabled).toBeUndefined()
  })

  it('confinement.mode read-only → sandbox read-only; unconfined → danger-full-access', () => {
    expect(buildCodexStartOptions({}, { confinement: { mode: 'read-only' } }).sandboxMode).toBe('read-only')
    expect(buildCodexStartOptions({}, { confinement: { mode: 'unconfined' } }).sandboxMode).toBe('danger-full-access')
  })

  it('costBudget.effort max → xhigh; writableRoots/network/model threaded', () => {
    const o = buildCodexStartOptions({}, {
      costBudget: { effort: 'max', model: 'gpt-5' },
      confinement: { mode: 'workspace-write', writableRoots: ['/tmp/x'], network: true },
    })
    expect(o.modelReasoningEffort).toBe('xhigh')
    expect(o.additionalDirectories).toEqual(['/tmp/x'])
    expect(o.networkAccessEnabled).toBe(true)
    expect(o.model).toBe('gpt-5')
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts`

- [ ] **Step 3: Implement** — REPLACE the existing `buildCodexStartOptions` function in `packages/adapters/src/adapters/codex.ts` with:

```ts
function mapConfinementToSandbox(
  mode: SubagentSpec['confinement'] extends infer C ? (C extends { mode: infer M } ? M : never) : never | undefined,
): 'read-only' | 'workspace-write' | 'danger-full-access' | undefined {
  if (mode === 'read-only') return 'read-only'
  if (mode === 'workspace-write') return 'workspace-write'
  if (mode === 'unconfined') return 'danger-full-access'
  return undefined
}

function mapEffort(
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined,
): 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | undefined {
  if (effort === undefined) return undefined
  if (effort === 'max') return 'xhigh'
  return effort
}

/**
 * Build the options passed to codex.startThread(). Extracted for unit tests.
 * When `spec` is omitted the result mirrors the previous hardcoded posture
 * (no regression). When present, confinement/cost map to native ThreadOptions.
 */
export function buildCodexStartOptions(opts: CodexAdapterOptions = {}, spec?: SubagentSpec): {
  sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access'
  approvalPolicy: 'never' | 'on-request' | 'on-failure' | 'untrusted'
  skipGitRepoCheck: boolean
  model?: string
  modelReasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
  additionalDirectories?: string[]
  networkAccessEnabled?: boolean
} {
  const sandboxMode = mapConfinementToSandbox(spec?.confinement?.mode) ?? opts.sandboxMode ?? 'workspace-write'
  return {
    sandboxMode,
    approvalPolicy: opts.approvalPolicy ?? 'never',
    skipGitRepoCheck: opts.skipGitRepoCheck ?? false,
    model: spec?.costBudget?.model,
    modelReasoningEffort: mapEffort(spec?.costBudget?.effort),
    additionalDirectories: spec?.confinement?.writableRoots,
    networkAccessEnabled: spec?.confinement?.network,
  }
}
```

> If the `mapConfinementToSandbox` parameter type above is awkward in practice, simplify its signature to `(mode: string | undefined)` — behavior is identical. Keep the body exactly as shown.

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts tests/codex-adapter.test.ts` (codex-spec 9 + codex-adapter baseline all green).

- [ ] **Step 5: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/adapters/src/adapters/codex.ts packages/adapters/tests/codex-spec.test.ts && git commit -m "feat(codex): buildCodexStartOptions maps spec to native ThreadOptions"
```

---

### Task 3: `start()` applies persona prefix + threads ThreadOptions; `CodexAgentAdapter.planSpec`

**Files:**
- Modify: `packages/adapters/src/adapters/codex.ts` (`start()` body + add `planSpec` method)
- Test: `packages/adapters/tests/codex-spec.test.ts` (append)

- [ ] **Step 1: Write the failing test** (append):

```ts
import { CodexAgentAdapter } from '../src/adapters/codex.js'

describe('CodexAgentAdapter.planSpec', () => {
  it('delegates to buildCodexAppliedSpec', () => {
    const ad = new CodexAgentAdapter()
    const a = ad.planSpec!({ persona: 'explorer', confinement: { mode: 'read-only' } }, { intent: 'x', cwd: '/tmp' })
    expect(a.persona.appliedAs).toBe('explorer')
    expect(a.persona.fidelity).toBe('reproduced')
    expect(a.confinement.enforcedBy).toBe('os-sandbox')
  })
})

describe('CodexAgentAdapter.start — spec applied to thread (via fake SDK)', () => {
  it('persona prefix prepended to intent + ThreadOptions threaded', async () => {
    const ad = new CodexAgentAdapter()
    let capturedThreadOpts: Record<string, unknown> | undefined
    let capturedInput: string | undefined
    ad._loadCodex = async () => ({
      Codex: class {
        constructor(_o: Record<string, unknown>) {}
        startThread(o: Record<string, unknown>) {
          capturedThreadOpts = o
          return {
            runStreamed: async (input: string, _opts: { signal: AbortSignal }) => {
              capturedInput = input
              return { events: (async function* () {})() }
            },
          }
        }
      },
    })
    const it2 = ad.start({
      intent: 'do the thing',
      cwd: '/tmp',
      spec: { persona: 'reviewer', confinement: { mode: 'read-only' }, costBudget: { effort: 'low' } },
    })
    for await (const _ of it2) { /* drain */ }
    expect(capturedInput).toContain('reviewer')
    expect(capturedInput).toContain('do the thing')
    expect(capturedThreadOpts?.sandboxMode).toBe('read-only')
    expect(capturedThreadOpts?.modelReasoningEffort).toBe('low')
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts`

- [ ] **Step 3: Implement** — in `packages/adapters/src/adapters/codex.ts`, inside `start()`:

(a) Replace the `startThread({...})` call (currently passing `model: args.model, workingDirectory, skipGitRepoCheck, sandboxMode, approvalPolicy`) so it uses the spec-aware options. Change the `const startOpts = buildCodexStartOptions(this._options)` line to:
```ts
      const startOpts = buildCodexStartOptions(this._options, args.spec)
```
and replace the `codex.startThread({...})` object with:
```ts
      codexThread = codex.startThread({
        model: startOpts.model ?? args.model,
        workingDirectory: args.cwd,
        skipGitRepoCheck: startOpts.skipGitRepoCheck,
        sandboxMode: startOpts.sandboxMode,
        approvalPolicy: startOpts.approvalPolicy,
        ...(startOpts.modelReasoningEffort ? { modelReasoningEffort: startOpts.modelReasoningEffort } : {}),
        ...(startOpts.additionalDirectories ? { additionalDirectories: startOpts.additionalDirectories } : {}),
        ...(startOpts.networkAccessEnabled !== undefined ? { networkAccessEnabled: startOpts.networkAccessEnabled } : {}),
      }) as unknown as typeof codexThread
```

(b) Replace the `runStreamed` call. Just before the existing `stream = await codexThread.runStreamed(args.intent, { signal: ac.signal })`, build the effective intent and use it:
```ts
    const personaPrefix = buildCodexPersonaPrefix(args.spec)
    const effectiveIntent = personaPrefix ? `${personaPrefix}\n\n${args.intent}` : args.intent
```
then change `runStreamed(args.intent, ...)` to `runStreamed(effectiveIntent, ...)`.

(c) Add the `planSpec` method to the `CodexAgentAdapter` class (after `cancel()`):
```ts
  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildCodexAppliedSpec(spec)
  }
```
(Note: the intent length/empty validation stays on `args.intent` — do not move it to `effectiveIntent`.)

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run tests/codex-spec.test.ts tests/codex-adapter.test.ts`.

- [ ] **Step 5: Full regression + tsc:**
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run vitest run
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/adapters && bun --bun run build
```
Both must be clean. If tsc surfaces a type error from the `startThread` Record cast or the helper signatures, fix it minimally (the cast `as unknown as typeof codexThread` already exists) and re-run. Report the tsc result explicitly.

- [ ] **Step 6: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/adapters/src/adapters/codex.ts packages/adapters/tests/codex-spec.test.ts && git commit -m "feat(codex): start() applies persona prefix + ThreadOptions; CodexAgentAdapter.planSpec"
```

---

## Self-Review

**Spec coverage (`docs/research/50-…` §5 codex row + §12 resolutions):**
- persona prompt-prefix (`reproduced`) → Task 1 (`buildCodexPersonaPrefix`) + Task 3 (applied in start). ✓
- projectContext prompt-prepend → Task 1 prefix + Task 3. ✓
- skills `config-enable` (named in prefix) → Task 1. ✓
- confinement → native sandboxMode/additionalDirectories/networkAccessEnabled → Task 2 + Task 3. ✓
- costBudget model/effort → ThreadOptions; ephemeral/maxConcurrency/maxDepth reported unsupported → Tasks 1–2. ✓
- planSpec returns AppliedSpec → Tasks 1 + 3. ✓
- Backward-compat (spec absent → unchanged) → Task 2 baseline test + Task 3 (prefix '' ⇒ intent unchanged). ✓

**Placeholder scan:** none — full code in every step.

**Type consistency:** `buildCodexAppliedSpec`/`buildCodexPersonaPrefix`/`buildCodexStartOptions`/`CODEX_PERSONA_PREFIX` names consistent across tasks; `SubagentSpec`/`AppliedSpec`/`SubagentPersona` imported once in Task 1 and reused.

**Watch:** the SDK `startThread` fake type in `_loadCodex` is `(opts: Record<string, unknown>)`, so extra ThreadOptions keys type-check. The real SDK 0.128 `ThreadOptions` includes all keys used. `mapEffort` maps spec `'max'`→codex `'xhigh'` (codex has no `'max'`).
