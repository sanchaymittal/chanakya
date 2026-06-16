# Daemon SubagentSpec Activation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use `- [ ]`.

**Goal:** Activate the (currently dormant) adapter `SubagentSpec` support by having the daemon **construct and pass** a `SubagentSpec` to `adapter.start()`, so claude/codex fidelity work takes effect end-to-end.

**Architecture:** Both dispatch paths (in-process + out-of-process `cnk run-subagent`) converge on `dispatch()` in `packages/daemon/src/execution/dispatch.ts`, which already creates the worktree and computes `runCwd`. A new pure-ish helper `buildEffectiveSpec(input, runCwd, isWorktree, resolvedModel)` constructs the spec from existing `DispatchInput` fields + the repo contract read from `runCwd` (`AGENTS.md`/`CLAUDE.md`). It is called once before the retry loop and passed into `adapter.start({ …, spec })`. No payload/RPC plumbing needed (the helper runs inside `dispatch()`, which the out-of-process child also runs).

**Tech Stack:** TS ESM (`.js` imports), vitest (`bun --bun run vitest run` from `packages/daemon`), adapters from `@sanchaymittal/cnk-adapters`.

**Models:** Sonnet (daemon integration + judgment).

**Backward-compat / safety:** `spec` is additive on `adapter.start`. The claude adapter does NOT change its permission posture from `spec.confinement` (only `buildClaudeQueryOptions` reads persona/skills/projectContext/costBudget), so the new default spec does not regress automation. The behavior change is intentional and beneficial: claude workers now receive the repo `AGENTS.md` via `appendSystemPrompt` and suppress the operator's global `~/.claude/CLAUDE.md` (the "wrong-layer context" fix). `DispatchInput.spec?` is optional → callers that pass nothing get daemon defaults.

## ⚠️ WORKTREE DISCIPLINE (every task)
Subagents default cwd = MAIN checkout `/Users/sanchaymittal/github/chanakya` — DO NOT touch it. Work ONLY in `/Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088`: absolute paths for file ops; prefix every Bash call with `cd <abs-worktree> && …`; pre-commit assert `git branch --show-current` == `claude/trusting-lalande-fa2088` else STOP.

---

### Task 1: `buildEffectiveSpec` helper (daemon constructs the spec)

**Files:**
- Create: `packages/daemon/src/execution/build-spec.ts`
- Test: `packages/daemon/tests/build-spec.test.ts`

- [ ] **Step 1: Write the failing test** — create `packages/daemon/tests/build-spec.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildEffectiveSpec } from '../src/execution/build-spec.js'
import type { DispatchInput } from '../src/execution/dispatch.js'

const baseInput = (over: Partial<DispatchInput> = {}): DispatchInput => ({
  intent: 'do x',
  agent: 'claude-code',
  ...over,
})

describe('buildEffectiveSpec', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cnk-spec-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('injects AGENTS.md from runCwd as projectContext + suppresses global memory', () => {
    writeFileSync(join(dir, 'AGENTS.md'), '# AGENTS.md\nrules here')
    const s = buildEffectiveSpec(baseInput(), dir, false, 'claude-sonnet-4-6')
    expect(s.projectContext?.contractText).toContain('rules here')
    expect(s.projectContext?.loadGlobalUserMemory).toBe(false)
    expect(s.persona).toBe('worker')
  })

  it('falls back to CLAUDE.md when AGENTS.md absent; none when neither', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), 'claude rules')
    expect(buildEffectiveSpec(baseInput(), dir, false, undefined).projectContext?.contractText).toContain('claude rules')
    const empty = mkdtempSync(join(tmpdir(), 'cnk-spec-empty-'))
    expect(buildEffectiveSpec(baseInput(), empty, false, undefined).projectContext?.contractText).toBeUndefined()
    rmSync(empty, { recursive: true, force: true })
  })

  it('maps sandboxMode→confinement.mode + worktree→isolation + effort/model→costBudget', () => {
    const s = buildEffectiveSpec(
      baseInput({ sandboxMode: 'read-only', effort: 'low' as DispatchInput['effort'] }),
      dir, true, 'gpt-5',
    )
    expect(s.confinement?.mode).toBe('read-only')
    expect(s.confinement?.isolation).toBe('worktree')
    expect(s.costBudget?.effort).toBe('low')
    expect(s.costBudget?.model).toBe('gpt-5')
  })

  it('folds legacy skillManifest into spec.skills.available', () => {
    const s = buildEffectiveSpec(baseInput({ skillManifest: [{ name: 'tdd' }] }), dir, false, undefined)
    expect(s.skills?.available).toEqual(['tdd'])
  })

  it('honors a caller-supplied input.spec over defaults', () => {
    writeFileSync(join(dir, 'AGENTS.md'), 'repo')
    const s = buildEffectiveSpec(
      baseInput({ spec: { persona: 'explorer', projectContext: { loadGlobalUserMemory: true } } }),
      dir, false, undefined,
    )
    expect(s.persona).toBe('explorer')
    expect(s.projectContext?.loadGlobalUserMemory).toBe(true)
  })
})
```

- [ ] **Step 2: Run, expect FAIL** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/daemon && bun --bun run vitest run tests/build-spec.test.ts`

- [ ] **Step 3: Implement** — create `packages/daemon/src/execution/build-spec.ts`:

```ts
/**
 * buildEffectiveSpec — the daemon constructs the SubagentSpec it passes to
 * adapter.start(), so adapter config-fidelity activates end-to-end. Merges any
 * caller-supplied input.spec over daemon defaults: persona 'worker', the repo
 * contract (AGENTS.md/CLAUDE.md from runCwd) injected as projectContext with the
 * operator's global memory suppressed, confinement from sandboxMode + worktree
 * isolation, and costBudget from effort/model.
 * See docs/research/50-ideal-subagent-contract-design.md.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mergeLegacySkillManifest, type SubagentSpec } from '@sanchaymittal/cnk-adapters'
import type { DispatchInput } from './dispatch.js'

const MAX_CONTRACT_BYTES = 32_768

function mapSandboxToConfinement(
  m: DispatchInput['sandboxMode'],
): 'read-only' | 'workspace-write' | 'unconfined' | undefined {
  if (m === 'read-only') return 'read-only'
  if (m === 'workspace-write') return 'workspace-write'
  if (m === 'danger-full-access') return 'unconfined'
  return undefined
}

function readProjectContract(runCwd: string): string | undefined {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const p = join(runCwd, name)
    try {
      if (existsSync(p)) {
        const text = readFileSync(p, 'utf8')
        return text.length > MAX_CONTRACT_BYTES ? text.slice(0, MAX_CONTRACT_BYTES) : text
      }
    } catch { /* unreadable contract → treat as absent */ }
  }
  return undefined
}

export function buildEffectiveSpec(
  input: DispatchInput,
  runCwd: string,
  isWorktree: boolean,
  resolvedModel: string | undefined,
): SubagentSpec {
  const base: SubagentSpec = input.spec ?? {}
  const contractText = base.projectContext?.contractText ?? readProjectContract(runCwd)
  const withSkills = mergeLegacySkillManifest(base, input.skillManifest)
  return {
    ...withSkills,
    persona: base.persona ?? 'worker',
    projectContext: {
      ...base.projectContext,
      ...(contractText !== undefined ? { contractText } : {}),
      loadGlobalUserMemory: base.projectContext?.loadGlobalUserMemory ?? false,
    },
    confinement: {
      mode: base.confinement?.mode ?? mapSandboxToConfinement(input.sandboxMode) ?? 'workspace-write',
      isolation: base.confinement?.isolation ?? (isWorktree ? 'worktree' : 'none'),
      ...(base.confinement?.writableRoots ? { writableRoots: base.confinement.writableRoots } : {}),
      ...(base.confinement?.network !== undefined ? { network: base.confinement.network } : {}),
    },
    costBudget: {
      ...base.costBudget,
      effort: base.costBudget?.effort ?? (input.effort as SubagentSpec['costBudget'] & { effort?: unknown })['effort'] as ('low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined),
      model: base.costBudget?.model ?? resolvedModel,
    },
  }
}
```

> If the `effort` cast above triggers a tsc error, simplify it to:
> `effort: (base.costBudget?.effort ?? input.effort) as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined,`
> (ModelEffort and the spec effort union are compatible value sets.)

- [ ] **Step 4: Run, expect PASS** — `cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/daemon && bun --bun run vitest run tests/build-spec.test.ts` (5 tests).

- [ ] **Step 5: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/daemon/src/execution/build-spec.ts packages/daemon/tests/build-spec.test.ts && git commit -m "feat(daemon): buildEffectiveSpec constructs SubagentSpec from dispatch input + repo contract"
```

---

### Task 2: Wire `buildEffectiveSpec` into `dispatch()` + add `DispatchInput.spec?`

**Files:**
- Modify: `packages/daemon/src/execution/dispatch.ts`
- Test: existing daemon suite (regression) + tsc

- [ ] **Step 1: Implement (no new test — Task 1 covers the logic; this is mechanical wiring verified by the full suite + tsc):**

(a) Add to the imports in `dispatch.ts`. The adapter-package import block ends at line ~17 (`} from '@sanchaymittal/cnk-adapters'`). Add `SubagentSpec` to that import block (as a type) and import the helper:
```ts
import type { SubagentSpec } from '@sanchaymittal/cnk-adapters'
import { buildEffectiveSpec } from './build-spec.js'
```
(If `@sanchaymittal/cnk-adapters` is imported as a value block, add `type SubagentSpec` inside it instead — match the existing style, e.g. the `type ModelEffort` entry.)

(b) Add the optional field to `DispatchInput` (after `skillManifest?`):
```ts
  /**
   * Subagent configuration. When omitted, the daemon constructs defaults
   * (persona + repo contract + confinement + costBudget) via buildEffectiveSpec.
   */
  spec?: SubagentSpec
```

(c) In the pump, just after `const runCwd = worktreePath ?? originalCwd` (≈ line 396) and before the `while (true)` retry loop, construct the spec once:
```ts
      const effectiveSpec = buildEffectiveSpec(input, runCwd, worktreePath !== undefined, resolvedModel)
```

(d) In the `adapter.start({ … })` call (≈ line 418), add the `spec` field:
```ts
          for await (const evt of adapter.start({
            intent: input.intent,
            model: resolvedModel,
            cwd: runCwd,
            signal: ac.signal,
            skillManifest: input.skillManifest,
            spec: effectiveSpec,
          })) {
```

- [ ] **Step 2: Full regression + tsc (both clean):**
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/daemon && bun --bun run vitest run
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088/packages/daemon && bun --bun run build
```
Both must pass. If tsc flags the `effort` cast or a `DispatchInput`↔`build-spec` import cycle, fix minimally (the `import type` for `DispatchInput` in build-spec.ts prevents a runtime cycle). Report tsc result explicitly.

- [ ] **Step 3: Commit** (assert branch first):
```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git branch --show-current
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/trusting-lalande-fa2088 && git add packages/daemon/src/execution/dispatch.ts && git commit -m "feat(daemon): pass constructed SubagentSpec into adapter.start (activates fidelity)"
```

---

## Self-Review

**Spec coverage:** activates the contract from PR #456 (`docs/research/50-…` §0/§11 — "richer contract that the daemon constructs and enforces"). Daemon now builds persona + projectContext (repo AGENTS.md, global memory suppressed) + confinement (sandbox + worktree isolation) + costBudget (effort/model) and passes it through both dispatch paths. ✓

**Placeholder scan:** none.

**Type consistency:** `buildEffectiveSpec` signature identical across Task 1 (def) and Task 2 (call); `DispatchInput.spec?` typed `SubagentSpec`; `import type { DispatchInput }` in build-spec.ts avoids a runtime cycle with dispatch.ts.

**Out of scope (follow-on):** user-supplied spec overrides via the dispatch RPC / CLI flags (`dispatch-contract.ts`); claude adapter actually enforcing `confinement` (currently reported but not applied to permissionMode); live parity probe. The default-spec construction here is the activation; overrides are additive later.
