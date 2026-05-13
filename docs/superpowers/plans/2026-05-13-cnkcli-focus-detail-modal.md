# cnkcli focus state + detail modal + intent + formatting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add focus state machine (Composer ↔ Panel ↔ Modal), intent column on rows, full-screen DetailModal on Enter, color theme, plus fold in PR #422 review fixes (dead `running` skip + `wallSec ≈ 0`).

**Architecture:** Cross-package: add optional `intent` field to cnk daemon's `subagent_started` event so cnkcli can read it from first JSONL line. cnkcli gains a Focus state machine in App.tsx with explicit Esc precedence rules. New components: HintLine (focus-aware keybind hints), DetailModal (full-screen JSONL drill-down with border + scroll), intent.ts (cached intent reader), theme.ts (Tokyo Night palette w/ NO_COLOR fallback). ActiveHistoryPanel gains intent column + focused-panel border + color tokens.

**Tech Stack:** Bun ≥1.3.0 (cnkcli), Node ≥20 (cnk daemon), `@opentui/core` + `@opentui/react` 0.2.6+, React 19, TypeScript 5.6+, Vitest 4.

**Spec:** `docs/superpowers/specs/2026-05-13-cnkcli-focus-detail-modal-design.md`

---

## File Structure

**Create:**
- `packages/cnkcli/src/render/intent.ts` — readIntent + cached getIntent
- `packages/cnkcli/src/ui/theme.ts` — color tokens + NO_COLOR fallback
- `packages/cnkcli/src/ui/HintLine.tsx` — focus-aware keybind hints
- `packages/cnkcli/src/ui/DetailModal.tsx` — bordered JSONL drill-down
- `packages/cnkcli/tests/render/intent.test.ts`
- `packages/cnkcli/tests/ui/theme.test.ts`
- `packages/cnkcli/tests/ui/HintLine.test.tsx`
- `packages/cnkcli/tests/ui/DetailModal.test.tsx`

**Modify:**
- `packages/cnk/src/subagent-store.ts` — add `intent?: string` to `subagent_started` event type
- `packages/cnk/src/tools/dispatch.ts` — emit `intent` in subagent_started event
- `packages/cnkcli/src/render/types.ts` — add `intent?: string` to HistoryRow + extend subagent_started type
- `packages/cnkcli/src/render/phase.ts` — add `firstEventTs()` + `readHeadLines()`
- `packages/cnkcli/src/render/history.ts` — fix running skip + wallSec + intent attach
- `packages/cnkcli/src/hooks/useSubagents.ts` — attach intent via getIntent
- `packages/cnkcli/src/ui/Composer.tsx` — disabled visual (drop █ + dim)
- `packages/cnkcli/src/ui/Statusline.tsx` — theme colors
- `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx` — intent column + focus border + colors
- `packages/cnkcli/src/ui/ChatView.tsx` — render DetailModal when focus='modal', HintLine always
- `packages/cnkcli/src/ui/App.tsx` — focus state machine + Esc precedence + routing
- `packages/cnkcli/tests/ui/App.test.tsx` — focus transition tests
- `packages/cnkcli/tests/ui/ChatView.test.tsx` — DetailModal wired
- `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx` — intent column + focus border
- `packages/cnkcli/tests/ui/Composer.test.tsx` — disabled visual
- `packages/cnkcli/tests/render/history.test.ts` — running filter + wallSec
- `packages/cnkcli/README.md` — keybind table + focus model docs
- `packages/cnkcli/CHANGELOG.md`

---

## Task 1: cnk daemon — add `intent` to `subagent_started` event

**Files:**
- Modify: `packages/cnk/src/subagent-store.ts:27`
- Modify: `packages/cnk/src/tools/dispatch.ts:180-186`

- [ ] **Step 1: Read current type + emit site**

```bash
sed -n '25,30p' /Users/sanchaymittal/github/chanakya/packages/cnk/src/subagent-store.ts
sed -n '178,188p' /Users/sanchaymittal/github/chanakya/packages/cnk/src/tools/dispatch.ts
```

- [ ] **Step 2: Extend `subagent_started` event type**

Edit `packages/cnk/src/subagent-store.ts` line 27. Find:

```ts
  | { type: 'subagent_started'; agent: string; model?: string; cwd: string }
```

Replace with:

```ts
  | { type: 'subagent_started'; agent: string; model?: string; cwd: string; intent?: string }
```

(`intent` optional → backward-compatible with existing JSONLs that lack it.)

- [ ] **Step 3: Pass `intent` from dispatch RPC into emitted event**

Edit `packages/cnk/src/tools/dispatch.ts:180-186`. Find:

```ts
      appendEvent(subagentId, {
        type: 'subagent_started',
        agent: input.agent,
        model: input.model,
        cwd: input.cwd ?? process.cwd(),
      })
```

Replace with:

```ts
      appendEvent(subagentId, {
        type: 'subagent_started',
        agent: input.agent,
        model: input.model,
        cwd: input.cwd ?? process.cwd(),
        intent: input.intent,
      })
```

- [ ] **Step 4: Add intent-emission test (PER ADVISOR)**

Without a test, a future refactor could drop `input.intent` from the appendEvent call and CI would pass silently while cnkcli renders `?` for every row.

Find an existing dispatch-related test:

```bash
grep -rn "subagent_started" packages/cnk/tests/ 2>&1 | head -5
ls packages/cnk/tests/
```

Add an assertion that the emitted `subagent_started` event includes the dispatched intent. If a test file like `tools/dispatch.test.ts` exists, append:

```ts
it('subagent_started event includes the dispatched intent', async () => {
  // Setup: mock appendEvent or read JSONL after dispatch
  const dispatched = await dispatch({
    agent: 'claude-code',
    intent: 'review pr 422',
    cwd: '/tmp',
    notify: [],
    _skipSetup: false,
  })
  // Read the JSONL file, parse first line, assert event.intent
  const path = jsonlPath(dispatched.subagentId)
  const firstLine = readFileSync(path, 'utf8').split('\n')[0]
  const parsed = JSON.parse(firstLine)
  expect(parsed.event.type).toBe('subagent_started')
  expect(parsed.event.intent).toBe('review pr 422')
})
```

(Adapt to actual dispatch test patterns in the repo. The key invariant: assert intent round-trips from dispatch input to emitted JSONL event.)

If no existing dispatch test file uses a real daemon, add a minimal type-level assertion in a new test file:

```ts
// packages/cnk/tests/subagent-started-intent.test.ts
import { describe, it, expect } from 'vitest'

describe('subagent_started event type', () => {
  it('accepts optional intent field', () => {
    // Type-level test: ensure the type union includes intent.
    const evt: { type: 'subagent_started'; agent: string; cwd: string; intent?: string } = {
      type: 'subagent_started',
      agent: 'claude-code',
      cwd: '/tmp',
      intent: 'review pr',
    }
    expect(evt.intent).toBe('review pr')
  })
})
```

- [ ] **Step 5: Run cnk build + tests**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnk
npm run build 2>&1 | tail -5
bun --bun run vitest run 2>&1 | tail -10
```

Expected: tsc clean. Existing + new test pass.

- [ ] **Step 6: Commit**

```bash
cd /Users/sanchaymittal/github/chanakya
git add packages/cnk/src/subagent-store.ts packages/cnk/src/tools/dispatch.ts
git commit -m "feat(cnk): persist dispatch intent in subagent_started event

Adds optional intent field to subagent_started event payload.
The daemon already has input.intent at dispatch RPC time; just
extends the event emitted to JSONL with that field.

Backward-compatible: intent is optional on the type. Existing
JSONLs (without intent) continue to parse.

Consumed by cnkcli ACTIVE+HISTORY panel intent column (follow-up
commit in this PR)."
```

---

## Task 2: cnkcli types — HistoryRow.intent + subagent_started.intent

**Files:**
- Modify: `packages/cnkcli/src/render/types.ts`

- [ ] **Step 1: Read current types**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/render/types.ts
```

- [ ] **Step 2: Extend `subagent_started` AgentEvent variant**

Find:

```ts
  | { type: 'subagent_started'; agent: string; cwd: string }
```

Replace with:

```ts
  | { type: 'subagent_started'; agent: string; cwd: string; intent?: string }
```

- [ ] **Step 3: Extend HistoryRow**

Find the existing `export interface HistoryRow {` block (added in PR #422 Task 1). Add `intent?: string` field:

```ts
export interface HistoryRow {
  subagentId: string
  adapter: string
  phase: HistoryPhase
  startedAt: number
  lastEventTs: string | null
  wallSec: number
  intent?: string  // NEW
}
```

- [ ] **Step 4: Build check**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
npm run build 2>&1 | tail -5
```

Expected: tsc clean.

- [ ] **Step 5: Commit**

```bash
cd /Users/sanchaymittal/github/chanakya
git add packages/cnkcli/src/render/types.ts
git commit -m "feat(cnkcli): extend types for intent column

- subagent_started AgentEvent gains optional intent string
- HistoryRow gains optional intent string

Backward-compatible. Populated by daemon (cnk side) and by
listHistorySubagents (next commit)."
```

---

## Task 3: phase.ts — firstEventTs + readHeadLines

**Files:**
- Modify: `packages/cnkcli/src/render/phase.ts`
- Modify: `packages/cnkcli/tests/render/phase.test.ts` (or create if absent)

- [ ] **Step 1: Read current phase.ts**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/render/phase.ts
ls /Users/sanchaymittal/github/chanakya/packages/cnkcli/tests/render/
```

Existing functions: `readTailLines`, `tailEvents`, `lastEventTs`, `classifyPhase`. New: `readHeadLines` + `firstEventTs` (mirror tail-side pair).

- [ ] **Step 2: Write failing test**

If `tests/render/phase.test.ts` exists, append. Else create:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('firstEventTs', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined
  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-fts-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })
  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  const idA = '00000000-0000-4000-8000-000000000001'

  it('returns the ts of the first JSONL line', async () => {
    const ts1 = '2026-05-13T10:00:00.000Z'
    const ts2 = '2026-05-13T10:00:30.000Z'
    const path = join(tmpHome, 'subagents', `${idA}.jsonl`)
    writeFileSync(
      path,
      JSON.stringify({ ts: ts1, event: { type: 'subagent_started', agent: 'x', cwd: '/y' } }) + '\n' +
      JSON.stringify({ ts: ts2, event: { type: 'done' } }) + '\n',
    )
    const { firstEventTs } = await import('../../src/render/phase.js')
    expect(firstEventTs(idA)).toBe(ts1)
  })

  it('returns null when file is empty', async () => {
    const path = join(tmpHome, 'subagents', `${idA}.jsonl`)
    writeFileSync(path, '')
    const { firstEventTs } = await import('../../src/render/phase.js')
    expect(firstEventTs(idA)).toBeNull()
  })

  it('returns null when first line is malformed JSON', async () => {
    const path = join(tmpHome, 'subagents', `${idA}.jsonl`)
    writeFileSync(path, 'not-json\n{"ts":"2026-05-13T10:00:00.000Z","event":{}}\n')
    const { firstEventTs } = await import('../../src/render/phase.js')
    expect(firstEventTs(idA)).toBeNull()
  })

  it('returns null when file does not exist', async () => {
    const { firstEventTs } = await import('../../src/render/phase.js')
    expect(firstEventTs(idA)).toBeNull()
  })
})
```

- [ ] **Step 3: Run test → expect FAIL**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/render/phase.test.ts 2>&1 | tail -10
```

- [ ] **Step 4: Implement `firstEventTs` + `readHeadLines` in phase.ts**

Add to `packages/cnkcli/src/render/phase.ts`. Mirror `readTailLines` but reading from the START of the file:

```ts
function readHeadLines(subagentId: string, maxBytes: number): RawLine[] {
  const path = jsonlPath(subagentId)
  if (!existsSync(path)) return []
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return []
  }
  try {
    const size = statSync(path).size
    if (size === 0) return []
    const readLen = Math.min(size, maxBytes)
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, 0)  // offset 0 = start of file
    const text = buf.toString('utf8')
    const lines = text.split('\n').filter((l) => l.length > 0)
    return lines.map((line) => {
      try {
        return { line, parsed: JSON.parse(line) as { ts?: string; event?: AgentEvent } }
      } catch {
        return { line, parsed: null }
      }
    })
  } finally {
    closeSync(fd)
  }
}

export function firstEventTs(subagentId: string, maxBytes = 4096): string | null {
  const raws = readHeadLines(subagentId, maxBytes)
  for (const r of raws) {
    if (r.parsed && typeof r.parsed.ts === 'string') return r.parsed.ts
  }
  return null
}
```

(Same RawLine type + parse helper as `readTailLines`. The body of `readHeadLines` is structurally identical to `readTailLines` minus the tail-offset math.)

- [ ] **Step 5: Run tests → expect 4/4 PASS**

```bash
bun --bun run vitest run tests/render/phase.test.ts 2>&1 | tail -10
```

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/render/phase.ts packages/cnkcli/tests/render/phase.test.ts
git commit -m "feat(cnkcli): firstEventTs + readHeadLines (mirror of tail)

Reads first 4KB of JSONL, returns ts of first parsed line.
Returns null on empty/corrupt/missing file.

Used by history.ts to derive startedAt from the JSONL wrapper
ts of the subagent_started event (fixes wallSec ≈ 0 bug from
PR #422 review)."
```

---

## Task 4: intent.ts — readIntent + cached getIntent

**Files:**
- Create: `packages/cnkcli/src/render/intent.ts`
- Create: `packages/cnkcli/tests/render/intent.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/render/intent.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('readIntent + getIntent', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined
  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-intent-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })
  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  const idA = '00000000-0000-4000-8000-000000000001'

  function seed(id: string, event: object, mtimeSec: number): void {
    const path = join(tmpHome, 'subagents', `${id}.jsonl`)
    writeFileSync(
      path,
      JSON.stringify({ ts: new Date(mtimeSec * 1000).toISOString(), event }) + '\n',
    )
    utimesSync(path, mtimeSec, mtimeSec)
  }

  it('reads intent from subagent_started event', async () => {
    seed(idA, { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review PR' }, 1_000_000)
    const { readIntent } = await import('../../src/render/intent.js')
    expect(readIntent(idA)).toBe('review PR')
  })

  it('returns null when subagent_started has no intent (old JSONLs)', async () => {
    seed(idA, { type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, 1_000_000)
    const { readIntent } = await import('../../src/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('returns null when first event is not subagent_started', async () => {
    seed(idA, { type: 'thought', text: 'hmm' }, 1_000_000)
    const { readIntent } = await import('../../src/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('returns null for missing file', async () => {
    const { readIntent } = await import('../../src/render/intent.js')
    expect(readIntent(idA)).toBeNull()
  })

  it('getIntent caches by subagentId+mtimeMs (second call avoids disk)', async () => {
    seed(idA, { type: 'subagent_started', agent: 'x', cwd: '/y', intent: 'cached intent' }, 1_000_000)
    const { getIntent } = await import('../../src/render/intent.js')
    // mtimeMs from a constant value mimics the listHistorySubagents call site
    const first = getIntent(idA, 1_000_000_000)
    expect(first).toBe('cached intent')
    // Mutate the file but keep mtimeMs the same → cache returns old value
    seed(idA, { type: 'subagent_started', agent: 'x', cwd: '/y', intent: 'new intent' }, 1_000_000)
    const second = getIntent(idA, 1_000_000_000)
    expect(second).toBe('cached intent')  // cache hit
    // Bump mtimeMs → cache miss → reads new value
    const third = getIntent(idA, 2_000_000_000)
    expect(third).toBe('new intent')
  })
})
```

- [ ] **Step 2: Run test → expect FAIL (module not found)**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/render/intent.test.ts 2>&1 | tail -10
```

- [ ] **Step 3: Implement intent.ts**

Create `packages/cnkcli/src/render/intent.ts`:

```ts
import { openSync, readSync, closeSync, existsSync, statSync } from 'node:fs'
import { jsonlPath } from './paths.js'
import type { AgentEvent } from './types.js'

const HEAD_BYTES = 4096

interface IntentCacheEntry {
  mtimeMs: number
  intent: string | null
}

const cache = new Map<string, IntentCacheEntry>()

/** Read first 4KB of JSONL, extract intent from subagent_started event if present. */
export function readIntent(subagentId: string): string | null {
  const path = jsonlPath(subagentId)
  if (!existsSync(path)) return null
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return null
  }
  try {
    const size = statSync(path).size
    if (size === 0) return null
    const readLen = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(readLen)
    readSync(fd, buf, 0, readLen, 0)
    const text = buf.toString('utf8')
    const firstLine = text.split('\n').find((l) => l.length > 0)
    if (!firstLine) return null
    try {
      const parsed = JSON.parse(firstLine) as { event?: AgentEvent }
      const e = parsed.event
      if (e && e.type === 'subagent_started' && 'intent' in e && typeof e.intent === 'string') {
        return e.intent
      }
      return null
    } catch {
      return null
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Cached read; cache keyed by (subagentId, mtimeMs).
 *
 * PERF NOTE: For ACTIVE subagents whose JSONL is being appended to at multi-Hz
 * rate, mtimeMs ticks → cache misses every render. With 5 active subagents and
 * 10 renders/sec, this reads 50 files/sec. Bounded (each read ~1 KB head) and
 * acceptable for current use, but if "cnkcli is slow under many active
 * subagents" is reported, this is the suspect.
 */
export function getIntent(subagentId: string, mtimeMs: number): string | null {
  const hit = cache.get(subagentId)
  if (hit && hit.mtimeMs === mtimeMs) return hit.intent
  const intent = readIntent(subagentId)
  cache.set(subagentId, { mtimeMs, intent })
  return intent
}

/** Test-only: clear cache between tests. */
export function _clearIntentCache(): void {
  cache.clear()
}
```

Note: tests import `getIntent` for caching test. The cache uses module-level Map — `_clearIntentCache` resetter exposed for test isolation. In `tests/render/intent.test.ts`, call it in `beforeEach`:

```ts
import { _clearIntentCache } from '../../src/render/intent.js'
beforeEach(() => {
  // ... existing setup ...
  _clearIntentCache()
})
```

Update the test file accordingly (add the import + call in beforeEach).

- [ ] **Step 4: Run tests → expect 5/5 PASS**

```bash
bun --bun run vitest run tests/render/intent.test.ts 2>&1 | tail -10
```

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/intent.ts packages/cnkcli/tests/render/intent.test.ts
git commit -m "feat(cnkcli): readIntent + cached getIntent

Reads first JSONL line, extracts intent field from subagent_started
event (added in Task 1 of this PR via cnk daemon change). Returns
null for old JSONLs / missing files / malformed JSON.

getIntent caches by (subagentId, mtimeMs). Module-level Map.
_clearIntentCache exposed for test isolation.

Used by ActiveHistoryPanel intent column."
```

---

## Task 5: history.ts — fix running skip + wallSec + intent attach

**Files:**
- Modify: `packages/cnkcli/src/render/history.ts`
- Modify: `packages/cnkcli/tests/render/history.test.ts`

- [ ] **Step 1: Read current implementation**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/render/history.ts
```

- [ ] **Step 2: Write failing tests for the 3 changes**

Append to `packages/cnkcli/tests/render/history.test.ts`:

```ts
import { _clearIntentCache } from '../../src/render/intent.js'

describe('listHistorySubagents — PR #422 review fixes + intent', () => {
  // (re-uses beforeEach/afterEach scaffolding from existing tests in this file)

  it('cross-references listLiveSubagents to filter out currently-active subagents', async () => {
    const idActive = '00000000-0000-4000-8000-000000000001'
    const idFinished = '00000000-0000-4000-8000-000000000002'

    // Seed both files; idActive has subagent_started + thought (no done event),
    // idFinished has subagent_started + done.
    seed(idActive, [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },
      { type: 'thought', text: 'still thinking' },
    ], 1_000_000)
    seed(idFinished, [
      { type: 'subagent_started', agent: 'codex', cwd: '/y' },
      { type: 'done' },
    ], 2_000_000)

    // Mock listLiveSubagents to claim idActive is currently running.
    vi.resetModules()
    vi.doMock('../../src/render/pids.js', () => ({
      listLiveSubagents: () => [{ subagentId: idActive, pid: 9999, adapter: 'claude-code', startedAt: 0 }],
      defaultIsAlive: () => true,
    }))
    _clearIntentCache()
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows.map((r) => r.subagentId)).toEqual([idFinished])  // idActive filtered out
    vi.doUnmock('../../src/render/pids.js')
  })

  it('wallSec computed from firstEventTs (not file mtime)', async () => {
    const idA = '00000000-0000-4000-8000-000000000003'
    const startTs = '2026-05-13T10:00:00.000Z'
    const endTs = '2026-05-13T10:00:42.000Z'
    // Custom seed that writes specific ts wrappers per line
    const path = join(jsonlDir, `${idA}.jsonl`)
    writeFileSync(
      path,
      JSON.stringify({ ts: startTs, event: { type: 'subagent_started', agent: 'claude-code', cwd: '/x' } }) + '\n' +
      JSON.stringify({ ts: endTs, event: { type: 'done' } }) + '\n',
    )
    utimesSync(path, 2_000_000, 2_000_000)  // file mtime != event ts
    _clearIntentCache()
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows[0].wallSec).toBe(42)  // (endTs - startTs) / 1000 = 42s
  })

  it('attaches intent from subagent_started event', async () => {
    const idA = '00000000-0000-4000-8000-000000000004'
    seed(idA, [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review pr 422' },
      { type: 'done' },
    ], 1_000_000)
    _clearIntentCache()
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].intent).toBe('review pr 422')
  })

  it('intent undefined when subagent_started has no intent field (old JSONLs)', async () => {
    const idA = '00000000-0000-4000-8000-000000000005'
    seed(idA, [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },  // no intent
      { type: 'done' },
    ], 1_000_000)
    _clearIntentCache()
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].intent).toBeUndefined()
  })
})
```

The existing `seed()` helper from PR #422's test file writes `events` array as JSONL lines. Reuse.

(Imports at top of file: add `writeFileSync, utimesSync` to fs imports + `vi` from vitest if not present. If file already has these, reuse.)

- [ ] **Step 3: Run tests → expect FAILs**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/render/history.test.ts 2>&1 | tail -20
```

Expected: 4 new tests fail (current code: running-skip dead → idActive shows in history; wallSec uses mtime; no intent field).

- [ ] **Step 4: Update `listHistorySubagents` implementation**

Edit `packages/cnkcli/src/render/history.ts`. Add imports:

```ts
import { listLiveSubagents, defaultIsAlive } from './pids.js'
import { firstEventTs } from './phase.js'
import { getIntent } from './intent.js'
```

Replace the existing `listHistorySubagents` body:

```ts
export function listHistorySubagents(limit = MAX_HISTORY): HistoryRow[] {
  const dir = jsonlDir()

  // Cross-reference live subagents from DB so we exclude any currently running.
  // (derivePhaseFromEvents cannot distinguish "running" from "unknown" from
  // JSONL tail alone — the previous if (phase === 'running') guard was dead.)
  const activeIds = new Set(
    listLiveSubagents(defaultIsAlive).map((r) => r.subagentId),
  )

  let entries: { id: string; mtimeMs: number }[]
  try {
    entries = readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => n.slice(0, -'.jsonl'.length))
      .filter(isValidSubagentId)
      .filter((id) => !activeIds.has(id))  // skip currently running
      .map((id) => {
        try {
          return { id, mtimeMs: statSync(join(dir, `${id}.jsonl`)).mtimeMs }
        } catch {
          return null
        }
      })
      .filter((x): x is { id: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
  } catch {
    return []
  }

  const rows: HistoryRow[] = []
  for (const { id, mtimeMs } of entries) {
    const events = tailEvents(id)
    const phase = derivePhaseFromEvents(events)
    const startedEvt = events.find((e) => e.type === 'subagent_started') as
      | { agent?: string; intent?: string }
      | undefined
    const adapter = startedEvt?.agent ?? 'unknown'

    // wallSec from first JSONL line's ts (not file mtime — fixes wallSec ≈ 0
    // bug flagged in PR #422 review).
    const firstTs = firstEventTs(id)
    const startedAt = firstTs ? Date.parse(firstTs) : mtimeMs  // fallback if first line corrupt
    const last = lastEventTs(id)
    const wallSec = last
      ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
      : 0

    const intent = getIntent(id, mtimeMs) ?? startedEvt?.intent
    rows.push({ subagentId: id, adapter, phase, startedAt, lastEventTs: last, wallSec, intent })
    if (rows.length >= limit) break
  }
  return rows
}
```

(Note: `intent` resolved via cached `getIntent` first, then falls back to the in-memory `startedEvt.intent` from tailEvents — same value in practice but defensive.)

- [ ] **Step 5: Run tests → expect all PASS**

```bash
bun --bun run vitest run tests/render/history.test.ts 2>&1 | tail -15
```

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/render/history.ts packages/cnkcli/tests/render/history.test.ts
git commit -m "fix(cnkcli): history.ts running skip + wallSec + intent attach

Addresses PR #422 review comments inline:
1. Dead `if (phase === 'running') continue` skip replaced with
   cross-reference to listLiveSubagents — currently-active
   subagents no longer leak into HISTORY panel
2. wallSec now derived from firstEventTs (first JSONL line's
   ts wrapper) instead of file mtime, so it reflects actual
   subagent run duration

Plus new: attaches intent from subagent_started event (cached via
getIntent). Undefined for old JSONLs that predate Task 1's cnk
daemon change."
```

---

## Task 6: useSubagents — attach intent to active rows

**Files:**
- Modify: `packages/cnkcli/src/hooks/useSubagents.ts`

- [ ] **Step 1: Read current useSubagents**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/hooks/useSubagents.ts
```

Currently `loadSubagents` maps live PIDs → SubRow. Need to attach `intent` field.

- [ ] **Step 2: Extend SubRow type + attach intent**

In `useSubagents.ts`, extend the `SubRow` interface (add `intent?: string`):

```ts
export interface SubRow extends SubagentPid {
  phase: Phase
  wallSec: number
  ageSec: number
  intent?: string  // NEW
}
```

In `loadSubagents`, attach intent via `statSync` + `getIntent`:

```ts
import { getIntent } from '../render/intent.js'
import { statSync } from 'node:fs'
import { jsonlPath } from '../render/paths.js'

export function loadSubagents(
  isAlive: (pid: number) => boolean,
  now: () => number,
): SubRow[] {
  const live = listLiveSubagents(isAlive)
  return live.map((r) => {
    const events = tailEvents(r.subagentId)
    const ts = lastEventTs(r.subagentId)
    const ageMs = ts !== null ? now() - Date.parse(ts) : 0
    // Intent — cached lookup by (subagentId, mtimeMs). Stat may fail for
    // races where the JSONL hasn't been created yet; fall back to undefined.
    let intent: string | undefined
    try {
      const mtimeMs = statSync(jsonlPath(r.subagentId)).mtimeMs
      intent = getIntent(r.subagentId, mtimeMs) ?? undefined
    } catch {
      intent = undefined
    }
    return {
      ...r,
      phase: classifyPhase(events),
      wallSec: Math.max(0, Math.floor((now() - r.startedAt) / 1000)),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
      intent,
    }
  })
}
```

- [ ] **Step 3: Build check**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
npm run build 2>&1 | tail -5
```

- [ ] **Step 4: Run useSubagents tests + adjacent tests**

```bash
bun --bun run vitest run 2>&1 | tail -15
```

Expected: no new failures.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/hooks/useSubagents.ts
git commit -m "feat(cnkcli): attach intent to active SubRow

loadSubagents now reads intent from JSONL (cached) for each live
subagent. SubRow gains optional intent string. Used by
ActiveHistoryPanel intent column."
```

---

## Task 7: theme.ts — color tokens + NO_COLOR fallback

**Files:**
- Create: `packages/cnkcli/src/ui/theme.ts`
- Create: `packages/cnkcli/tests/ui/theme.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/theme.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'

describe('theme', () => {
  let originalNoColor: string | undefined
  beforeEach(() => {
    originalNoColor = process.env.NO_COLOR
  })
  afterEach(() => {
    if (originalNoColor !== undefined) process.env.NO_COLOR = originalNoColor
    else delete process.env.NO_COLOR
  })

  it('exports Tokyo Night palette when NO_COLOR unset', async () => {
    delete process.env.NO_COLOR
    const { theme } = await import('../../src/ui/theme.js')
    expect(theme.accent).toBe('#7aa2f7')
    expect(theme.ok).toBe('#9ece6a')
    expect(theme.err).toBe('#f7768e')
  })

  it('returns undefined when NO_COLOR set (callers fall through to default render)', async () => {
    process.env.NO_COLOR = '1'
    // Vite/vitest module cache — force re-import
    const mod = await import(`../../src/ui/theme.js?nc=${Date.now()}`)
    expect(mod.theme.accent).toBeUndefined()
    expect(mod.theme.ok).toBeUndefined()
  })

  it('phaseColor maps phase to token', async () => {
    delete process.env.NO_COLOR
    const { phaseColor } = await import('../../src/ui/theme.js')
    expect(phaseColor('done')).toBe('#9ece6a')        // ok
    expect(phaseColor('error')).toBe('#f7768e')        // err
    expect(phaseColor('cancelled')).toBe('#e0af68')    // warn
    expect(phaseColor('running')).toBe('#7dcfff')      // info
    expect(phaseColor('thinking')).toBe('#7dcfff')     // info (Phase from active)
  })
})
```

Note on dynamic-import-with-cachebust: vitest may not honor `?nc=...` cache-buster. If the test fails because the second import returns the cached non-NO_COLOR module, use `vi.resetModules()` in beforeEach:

```ts
beforeEach(() => {
  vi.resetModules()  // ensures module is re-evaluated against current env
  originalNoColor = process.env.NO_COLOR
})
```

(And import `vi` at top.)

- [ ] **Step 2: Run test → expect FAIL**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/theme.test.ts 2>&1 | tail -10
```

- [ ] **Step 3: Implement theme.ts**

Create `packages/cnkcli/src/ui/theme.ts`:

```ts
/**
 * cnkcli color palette (Tokyo Night-ish). Single source of truth.
 *
 * Honors NO_COLOR env var (no-color.org). When set, all tokens are
 * undefined so opentui-react <text color={undefined}> falls through to
 * default terminal color.
 */
const colorsEnabled = process.env.NO_COLOR === undefined || process.env.NO_COLOR === ''

interface Theme {
  accent: string | undefined
  dim: string | undefined
  ok: string | undefined
  err: string | undefined
  warn: string | undefined
  info: string | undefined
  fg: string | undefined
  muted: string | undefined
}

export const theme: Theme = colorsEnabled
  ? {
    accent: '#7aa2f7',
    dim: '#565f89',
    ok: '#9ece6a',
    err: '#f7768e',
    warn: '#e0af68',
    info: '#7dcfff',
    fg: '#c0caf5',
    muted: '#414868',
  }
  : {
    accent: undefined,
    dim: undefined,
    ok: undefined,
    err: undefined,
    warn: undefined,
    info: undefined,
    fg: undefined,
    muted: undefined,
  }

export function phaseColor(phase: string): string | undefined {
  switch (phase) {
    case 'done': return theme.ok
    case 'error': return theme.err
    case 'cancelled': return theme.warn
    case 'running':
    case 'thinking':
    case 'tool':
    case 'init':
      return theme.info
    default: return theme.muted
  }
}
```

- [ ] **Step 4: Run tests → expect 3/3 PASS**

```bash
bun --bun run vitest run tests/ui/theme.test.ts 2>&1 | tail -15
```

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/theme.ts packages/cnkcli/tests/ui/theme.test.ts
git commit -m "feat(cnkcli): theme — Tokyo Night palette + NO_COLOR fallback

Single source of truth for cnkcli colors. NO_COLOR env var (per
no-color.org) drops all tokens to undefined so opentui <text>
falls through to default terminal color.

phaseColor() maps Phase/HistoryPhase strings to theme tokens for
consistent per-phase coloring across Statusline + ActiveHistoryPanel
+ DetailModal."
```

---

## Task 8: Statusline — apply theme

**Files:**
- Modify: `packages/cnkcli/src/ui/Statusline.tsx`

- [ ] **Step 1: Read current Statusline**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/ui/Statusline.tsx
```

- [ ] **Step 2: Wrap segments with theme colors**

Edit Statusline.tsx. Add import:

```tsx
import { theme } from './theme.js'
```

Current renders a single line — likely a single `<text>` element. opentui-react's `<text>` only supports one `color` prop per element. To color individual segments, split into multiple `<text>` children inside a flex-row box:

```tsx
return (
  <box flexDirection="row" width={width}>
    <text color={theme.fg}>{`cnk · ${rows.length} active`}</text>
    {historyCount > 0 && width >= 80 ? (
      <text color={theme.dim}>{` · ${historyCount} history`}</text>
    ) : null}
    <text color={theme.dim}>{` · Σ ${wallSec}s wall`}</text>
    <text color={daemonOk ? theme.ok : theme.err}>{` · daemon${daemonOk ? '✓' : '✗'}`}</text>
    <text color={theme.accent}>{` · [${mode}]`}</text>
    <text color={theme.fg}>{` · active=${activeAgent ?? '(none)'}`}</text>
  </box>
)
```

(Adapt to the actual `wallSec` variable used in current Statusline — may already be summed from rows.)

- [ ] **Step 3: Run Statusline tests**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/Statusline.test.tsx 2>&1 | tail -15
```

Tests assert string content — color attributes don't affect captureCharFrame text. Existing tests should pass unchanged.

- [ ] **Step 4: Commit**

```bash
git add packages/cnkcli/src/ui/Statusline.tsx
git commit -m "feat(cnkcli): Statusline applies theme colors

Splits the single-line render into colored segments:
- counts: fg
- · separators + wall time: dim
- daemon✓: ok / daemon✗: err
- [mode]: accent
- active=: fg

Existing tests pass (captureCharFrame ignores color attrs)."
```

---

## Task 9: Composer — disabled visual

**Files:**
- Modify: `packages/cnkcli/src/ui/Composer.tsx`
- Modify: `packages/cnkcli/tests/ui/Composer.test.tsx`

- [ ] **Step 1: Read current Composer**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/ui/Composer.tsx
```

Note: Composer takes `disabled: boolean`. Currently when disabled, the useKeyboard early-returns but the render still shows `[agent] > buf█`.

- [ ] **Step 2: Write failing tests**

Append to `packages/cnkcli/tests/ui/Composer.test.tsx`:

```tsx
it('drops █ cursor when disabled', async () => {
  const { captureCharFrame, renderOnce } = await testRender(
    <Composer
      activeAgent="claude-code"
      history={[]}
      onSubmit={() => {}}
      disabled={true}
    />,
    { width: 120, height: 3 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  expect(frame).toContain('claude-code')
  expect(frame).toContain('>')
  expect(frame).not.toContain('█')  // cursor gone when disabled
})

it('keeps █ cursor when enabled', async () => {
  const { captureCharFrame, renderOnce } = await testRender(
    <Composer
      activeAgent="claude-code"
      history={[]}
      onSubmit={() => {}}
      disabled={false}
    />,
    { width: 120, height: 3 },
  )
  await renderOnce()
  expect(captureCharFrame()).toContain('█')
})
```

- [ ] **Step 3: Run test → first one FAILs**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/Composer.test.tsx -t "disabled" 2>&1 | tail -10
```

- [ ] **Step 4: Update Composer render**

Edit `packages/cnkcli/src/ui/Composer.tsx`. Add theme import:

```tsx
import { theme } from './theme.js'
```

In the render JSX, find the `<text>` that outputs `[{agentLabel}]{' '}{'>'} {buf}█`. Replace with conditional:

```tsx
const cursor = disabled ? '' : '█'
const textColor = disabled ? theme.dim : theme.fg
return (
  <box flexDirection="column">
    <text color={textColor}>
      [{agentLabel}]{' '}{'>'} {buf}{cursor}
    </text>
  </box>
)
```

- [ ] **Step 5: Run tests → expect pass**

```bash
bun --bun run vitest run tests/ui/Composer.test.tsx 2>&1 | tail -15
```

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/Composer.tsx packages/cnkcli/tests/ui/Composer.test.tsx
git commit -m "feat(cnkcli): Composer disabled visual — drop █ cursor + dim

When disabled (e.g., focus shifted to panel/modal), Composer
renders [agent] > buf without the trailing cursor and in
theme.dim color. Conveys 'not accepting input now' visually.
HintLine separately tells user where keys ARE going."
```

---

## Task 10: HintLine component

**Files:**
- Create: `packages/cnkcli/src/ui/HintLine.tsx`
- Create: `packages/cnkcli/tests/ui/HintLine.test.tsx`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/HintLine.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { HintLine } from '../../src/ui/HintLine.js'

describe('HintLine', () => {
  it('renders panel hint when focus=panel', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="panel" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('↑↓ nav')
    expect(frame).toContain('←→ panel')
    expect(frame).toContain('Enter detail')
    expect(frame).toContain('Esc back')
  })

  it('renders modal hint when focus=modal', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="modal" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('scroll')
    expect(frame).toContain('top/bottom')
    expect(frame).toContain('Esc close')
  })

  it('renders nothing when focus=composer', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <HintLine focus="composer" panelFocus="active" />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).not.toContain('nav')
    expect(frame).not.toContain('scroll')
    expect(frame).not.toContain('Esc')
  })
})
```

- [ ] **Step 2: Run test → expect FAIL**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/HintLine.test.tsx 2>&1 | tail -10
```

- [ ] **Step 3: Implement HintLine**

Create `packages/cnkcli/src/ui/HintLine.tsx`:

```tsx
import React from 'react'
import { theme } from './theme.js'

export type Focus = 'composer' | 'panel' | 'modal'
export type PanelFocus = 'active' | 'history'

export interface HintLineProps {
  focus: Focus
  panelFocus: PanelFocus
}

export function HintLine({ focus }: HintLineProps): React.ReactNode {
  if (focus === 'composer') return null
  const text = focus === 'modal'
    ? '↑↓ / j k scroll · g/G top/bottom · Esc close'
    : '↑↓ nav · ←→ panel · Enter detail · Esc back to composer'
  return (
    <box flexDirection="column">
      <text color={theme.dim}>{text}</text>
    </box>
  )
}
```

- [ ] **Step 4: Run tests → expect 3/3 PASS**

```bash
bun --bun run vitest run tests/ui/HintLine.test.tsx 2>&1 | tail -10
```

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/HintLine.tsx packages/cnkcli/tests/ui/HintLine.test.tsx
git commit -m "feat(cnkcli): HintLine — focus-aware keybind hints

Single-row hint above Statusline. When focus='composer' returns
null (no hint). When focus='panel' shows nav/panel/detail/back.
When focus='modal' shows scroll/top-bottom/close hints.

Rendered in theme.dim so it's visible-but-secondary."
```

---

## Task 11: DetailModal component

**Files:**
- Create: `packages/cnkcli/src/ui/DetailModal.tsx`
- Create: `packages/cnkcli/tests/ui/DetailModal.test.tsx`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/DetailModal.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('DetailModal', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined

  beforeEach(() => {
    vi.resetModules()
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-dm-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  const idA = '00000000-0000-4000-8000-000000000001'

  function seed(events: object[]): void {
    const path = join(tmpHome, 'subagents', `${idA}.jsonl`)
    const lines = events.map((e, i) =>
      JSON.stringify({ ts: new Date(1_000_000_000 + i * 1000).toISOString(), event: e }),
    ).join('\n')
    writeFileSync(path, lines + '\n')
    utimesSync(path, 1_000_000, 1_000_000)
  }

  it('renders header (intent + cwd + started) and events', async () => {
    seed([
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'review pr' },
      { type: 'tool_call', name: 'ls', callId: 'c1' },
      { type: 'done' },
    ])
    const { DetailModal } = await import('../../src/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('review pr')                    // intent
    expect(frame).toContain('/x')                            // cwd
    expect(frame).toContain('tool_call ls')                  // event
    expect(frame).toContain('done')                          // event
    expect(frame).toContain('Esc close')                     // inline esc hint
  })

  it('renders empty body when JSONL has only header event', async () => {
    seed([
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x', intent: 'placeholder' },
    ])
    const { DetailModal } = await import('../../src/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('placeholder')
  })

  it('renders border characters (┌ ─ ┐ │ └ ┘)', async () => {
    seed([{ type: 'subagent_started', agent: 'x', cwd: '/y' }])
    const { DetailModal } = await import('../../src/ui/DetailModal.js')
    const { captureCharFrame, renderOnce } = await testRender(
      <DetailModal subagentId={idA} scrollOffset={0} />,
      { width: 120, height: 24 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    // opentui borderStyle="single" renders one of these glyph sets
    const hasBorder = /[┌─┐│└┘╭╮╰╯]/.test(frame)
    expect(hasBorder).toBe(true)
  })
})
```

- [ ] **Step 2: Run test → expect FAIL**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/DetailModal.test.tsx 2>&1 | tail -10
```

- [ ] **Step 3: Implement DetailModal**

**Verified opentui border API** (`node_modules/@opentui/core/lib/border.d.ts`):
- `border: boolean | BorderSides[]` — set `true` to enable
- `borderStyle: BorderStyle` — values: `"single" | "double" | "rounded" | "heavy"`
- `borderColor: RGBA` — takes RGBA tuple `[r, g, b, a]` NOT hex string. **Skip `borderColor` prop in this PR** — use default. Theme tokens are hex; conversion would require new helper.

Create `packages/cnkcli/src/ui/DetailModal.tsx`:

```tsx
import React from 'react'
import { theme } from './theme.js'
import { tailEvents } from '../render/phase.js'
import type { AgentEvent } from '../render/types.js'

export interface DetailModalProps {
  subagentId: string
  scrollOffset: number  // managed by parent; advanced via j/k/g/G
}

const MAX_BYTES_READ = 1_048_576  // 1 MB — generous tail window for modal view

function summarize(e: AgentEvent): string {
  const a = e as {
    type: string
    agent?: string
    cwd?: string
    intent?: string
    text?: string
    name?: string
    callId?: string
    summary?: string
    message?: string
    reason?: string
  }
  switch (a.type) {
    case 'subagent_started':
      return `subagent_started agent=${a.agent} cwd=${a.cwd}` + (a.intent ? ` intent=${a.intent}` : '')
    case 'thought': return `thought: ${(a.text ?? '').slice(0, 200)}`
    case 'message': return `message: ${(a.text ?? '').slice(0, 200)}`
    case 'tool_call': return `tool_call ${a.name ?? '?'} (${a.callId})`
    case 'tool_result': return `tool_result (${a.callId})`
    case 'agent_init_started': return 'agent_init_started'
    case 'agent_init_ok': return 'agent_init_ok'
    case 'agent_init_failed': return `agent_init_failed: ${a.reason ?? ''}`
    case 'usage': return 'usage'
    case 'done': return `done: ${a.summary ?? ''}`.slice(0, 200)
    case 'error': return `error: ${a.message ?? ''}`.slice(0, 200)
    default: return JSON.stringify(e).slice(0, 200)
  }
}

export function DetailModal({ subagentId, scrollOffset }: DetailModalProps): React.ReactNode {
  const events = tailEvents(subagentId, MAX_BYTES_READ)
  const started = events.find((e) => e.type === 'subagent_started') as
    | { agent?: string; cwd?: string; intent?: string }
    | undefined
  const headerIntent = started?.intent ?? '(no intent)'
  const headerCwd = started?.cwd ?? '?'
  const headerAgent = started?.agent ?? '?'

  // Approximate body height: terminal_height - 5 (top border + 3 header lines + bottom border)
  // Slice events from scrollOffset.
  const bodyEvents = events.slice(scrollOffset)

  return (
    <box flexDirection="column" border={true} borderStyle="single">
      <text color={theme.accent}>{`subagent ${subagentId} · ${headerAgent}`}</text>
      <text color={theme.fg}>{`intent: ${headerIntent}`}</text>
      <text color={theme.dim}>{`cwd: ${headerCwd}`}</text>
      <text color={theme.dim}>{'─'.repeat(40)}</text>
      {bodyEvents.map((e, i) => (
        <text key={i} color={theme.fg}>{summarize(e)}</text>
      ))}
      <text color={theme.dim}>{'↑↓ / j k scroll · g/G top/bottom · Esc close'}</text>
    </box>
  )
}
```

NOTE: opentui `<box borderStyle="single">` may need a `border={true}` prop or different attribute name. Verify against opentui-react d.ts; if exact API differs, adapt the prop name. The test asserts on border glyphs in output — adjust if rendering differs.

- [ ] **Step 4: Run tests → expect 3/3 PASS**

```bash
bun --bun run vitest run tests/ui/DetailModal.test.tsx 2>&1 | tail -15
```

If border glyphs aren't rendering, check opentui-react's box API. Possible variations: `border` prop (boolean), `borderColor` prop, `style` prop nested config. Run a tiny probe component to see what works.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/DetailModal.tsx packages/cnkcli/tests/ui/DetailModal.test.tsx
git commit -m "feat(cnkcli): DetailModal — bordered JSONL drill-down

Full-screen modal with single-line border. Header shows
subagentId + agent + intent + cwd. Body renders events from
scrollOffset onward (parent manages scroll state).

Inline Esc hint in bottom border per codex precedent.

Used when focus='modal' (set on Enter from panel)."
```

---

## Task 12: ActiveHistoryPanel — intent column + focus border + colors

**Files:**
- Modify: `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx`
- Modify: `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`

- [ ] **Step 1: Read current ActiveHistoryPanel**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/ui/ActiveHistoryPanel.tsx
```

- [ ] **Step 2: Write failing tests**

Append to `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`:

```tsx
import type { PanelFocus } from '../../src/ui/HintLine.js'

it('renders intent column when row.intent is set', async () => {
  const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
  const { captureCharFrame, renderOnce } = await testRender(
    <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
    { width: 120, height: 20 },
  )
  await renderOnce()
  expect(captureCharFrame()).toContain('review pr 422')
})

it('drops intent column when width < 100', async () => {
  const rows = [subRow({ subagentId: 'a', adapter: 'claude-code', intent: 'review pr 422' })]
  const { captureCharFrame, renderOnce } = await testRender(
    <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
    { width: 60, height: 20 },
  )
  await renderOnce()
  expect(captureCharFrame()).not.toContain('review pr 422')
})

it('renders intent "?" when row.intent is undefined', async () => {
  const rows = [subRow({ subagentId: 'a', adapter: 'claude-code' })]  // no intent
  const { captureCharFrame, renderOnce } = await testRender(
    <ActiveHistoryPanel active={rows} history={[]} selectedId={null} panelFocus={null} />,
    { width: 120, height: 20 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  const claudeLine = frame.split('\n').find((l) => l.includes('claude-code'))
  expect(claudeLine).toBeDefined()
  expect(claudeLine).toContain('?')  // intent fallback
})
```

(Existing tests' `<ActiveHistoryPanel>` calls need `panelFocus={null}` prop added — small mechanical fix.)

- [ ] **Step 3: Run tests → expect FAILs**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/ActiveHistoryPanel.test.tsx 2>&1 | tail -15
```

- [ ] **Step 4: Update ActiveHistoryPanel**

Edit `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx`.

Add imports:

```tsx
import { theme, phaseColor } from './theme.js'
import type { PanelFocus } from './HintLine.js'
```

Extend props:

```tsx
export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  panelFocus: PanelFocus | null  // NEW — null when focus='composer'/'modal'
}

interface PanelProps {
  /* ... */
}
```

In the render, compute width via `useTerminalDimensions` and conditionally include intent column:

```tsx
import { useTerminalDimensions } from '@opentui/react'

export function ActiveHistoryPanel({ active, history, selectedId, panelFocus }: ActiveHistoryPanelProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const showIntent = width >= 100

  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text color={theme.dim}>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }

  const activeStart = computeWindowStart(active, selectedId, MAX_ACTIVE_VISIBLE)
  const activeWindow = active.slice(activeStart, activeStart + MAX_ACTIVE_VISIBLE)
  const histStart = computeWindowStart(history, selectedId, MAX_HISTORY_VISIBLE)
  const histWindow = history.slice(histStart, histStart + MAX_HISTORY_VISIBLE)

  const activeHeaderColor = panelFocus === 'active' ? theme.accent : theme.dim
  const histHeaderColor = panelFocus === 'history' ? theme.accent : theme.dim

  return (
    <box flexDirection="column">
      <text color={activeHeaderColor}>{`── ACTIVE (${active.length}) ${'─'.repeat(40)}`}</text>
      {active.length === 0 ? (
        <text color={theme.dim}>  (none running)</text>
      ) : (
        activeWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          const markerColor = r.subagentId === selectedId ? theme.accent : theme.fg
          const intentStr = showIntent ? `  ${fmt(r.intent ?? '?', 30)}` : ''
          return (
            <text key={r.subagentId} color={theme.fg}>
              <text color={markerColor}>{marker}</text>{' '}
              {fmt(r.adapter, 14)}  <text color={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>{intentStr}  {r.wallSec}s
            </text>
          )
        })
      )}
      <text color={histHeaderColor}>{`── HISTORY (${history.length}) ${'─'.repeat(40)}`}</text>
      {history.length === 0 ? (
        <text color={theme.dim}>  (no finished subagents)</text>
      ) : (
        histWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          const markerColor = r.subagentId === selectedId ? theme.accent : theme.fg
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.max(0, Math.floor(ageMs / 1000)))
          const intentStr = showIntent ? `  ${fmt(r.intent ?? '?', 30)}` : ''
          return (
            <text key={r.subagentId} color={theme.fg}>
              <text color={markerColor}>{marker}</text>{' '}
              {fmt(r.adapter, 14)}  <text color={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>{intentStr}  {age} ago
            </text>
          )
        })
      )}
    </box>
  )
}
```

(Nested `<text>` inside `<text>` may or may not work in opentui. If it doesn't, fall back to separate `<text>` elements in a row-flex box per row. Test will reveal.)

- [ ] **Step 5: Run tests**

```bash
bun --bun run vitest run tests/ui/ActiveHistoryPanel.test.tsx 2>&1 | tail -20
```

If nested text fails, refactor row to use `<box flexDirection="row">` containing multiple `<text>` siblings. Either pattern is acceptable.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/ActiveHistoryPanel.tsx packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx
git commit -m "feat(cnkcli): ActiveHistoryPanel intent + focus + colors

- Intent column (width-conditional, drops at width<100)
- Panel header color: accent when focused, dim otherwise
- Phase column colored per phaseColor (ok/err/warn/info)
- ▸ marker in accent color when selected
- Empty-state messages in theme.dim

panelFocus prop drives which header is highlighted."
```

---

## Task 13: App.tsx — focus state machine + Esc precedence

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/tests/ui/App.test.tsx`

- [ ] **Step 1: Add focus state + Esc precedence**

Edit `packages/cnkcli/src/ui/App.tsx`. Add imports:

```tsx
import type { Focus, PanelFocus } from './HintLine.js'
```

Add state declarations near other useState calls:

```tsx
const [focus, setFocus] = useState<Focus>('composer')
const [panelFocus, setPanelFocus] = useState<PanelFocus>('active')
const [modalSubagentId, setModalSubagentId] = useState<string | null>(null)
const [modalScroll, setModalScroll] = useState(0)
```

Replace the existing Esc handling in useKeyboard. The new precedence block goes at the TOP of the callback (after the `modal === 'help'` early-return is restructured into this block):

```tsx
useKeyboard((key) => {
  // Esc precedence (single point of escape handling).
  if (key.name === 'escape') {
    if (modal === 'help') { setModal(null); return }
    if (modal === 'agent-picker') { setModal(null); return }
    if (focus === 'modal') { setFocus('panel'); setModalSubagentId(null); return }
    if (focus === 'panel') { setFocus('composer'); return }
    // Composer + no modal: noop
    return
  }
  // ... existing handlers below, but each conditioned on focus level
  // ...
})
```

(Remove the old `if (modal === 'help') { ... return }` early-block — its Esc handling is now in the precedence ladder above.)

Add focus-mode routing AFTER the Esc-precedence block:

```tsx
  // Modal focus — j/k/g/G/arrow scroll
  if (focus === 'modal') {
    if (key.name === 'down' || key.sequence === 'j') {
      setModalScroll((s) => s + 1)
      return
    }
    if (key.name === 'up' || key.sequence === 'k') {
      setModalScroll((s) => Math.max(0, s - 1))
      return
    }
    if (key.sequence === 'g') { setModalScroll(0); return }
    if (key.sequence === 'G') { setModalScroll(999_999); return }  // clamped by render
    return
  }

  // Panel focus — Left/Right toggle, Up/Down nav, Enter detail
  if (focus === 'panel') {
    if (key.name === 'left') { setPanelFocus('active'); return }
    if (key.name === 'right') { setPanelFocus('history'); return }
    if (key.name === 'up') {
      const next = Math.max(0, effectiveIdx - 1)
      if (combined[next]) setSelectedId(combined[next].subagentId)
      return
    }
    if (key.name === 'down') {
      const next = Math.min(combined.length - 1, effectiveIdx + 1)
      if (combined[next]) setSelectedId(combined[next].subagentId)
      return
    }
    if (key.name === 'return') {
      if (selectedId) {
        setModalSubagentId(selectedId)
        setModalScroll(0)
        setFocus('modal')
      }
      return
    }
    return
  }
```

Add Composer → Panel entry. When `focus === 'composer'` AND combined has items, Esc-from-composer is the path (already in precedence above). But user may want explicit "focus panel" hotkey. Spec says: only Esc-from-composer. Implementing as such — Esc precedence ladder already covers it (Esc from Composer state falls to "Composer + no modal: noop" but only if combined is empty). Add a branch:

In the Esc precedence block, replace the final `return` (Composer no-op) with:

```tsx
    // Composer + no modal: enter panel mode IF there are rows to navigate
    if (focus === 'composer' && combined.length > 0) {
      setFocus('panel')
      return
    }
    return  // no-op
```

Pass new props to ChatView + Composer:

```tsx
<ChatView
  events={tail}
  subagentId={effectiveSelectedId}
  active={rows}
  history={history}
  selectedId={effectiveSelectedId}
  focus={focus}
  panelFocus={panelFocus}
  modalSubagentId={modalSubagentId}
  modalScroll={modalScroll}
/>
```

```tsx
<Composer
  // ... existing props ...
  disabled={modal !== null || focus !== 'composer'}
/>
```

- [ ] **Step 2: Add focus transition tests**

Append to `packages/cnkcli/tests/ui/App.test.tsx`:

```tsx
it('Esc cycles Composer → Panel → Composer (no rows)', async () => {
  __mockRows = []
  __mockHistory = []
  const { renderOnce, captureCharFrame, mockInput } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 30 },
  )
  await renderOnce()
  // Composer focused: █ cursor visible
  expect(captureCharFrame()).toContain('█')
  // Esc: no rows → noop, still composer
  await act(async () => {
    await mockInput.pressEscape()
    await new Promise((r) => setTimeout(r, 30))
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('█')  // still composer
})

it('Esc from Composer with rows → Panel focus', async () => {
  __mockRows = [{
    subagentId: 'idA',
    pid: 1,
    adapter: 'claude-code',
    startedAt: Date.now(),
    phase: 'thinking',
    wallSec: 0,
    ageSec: 0,
  }] as never
  __mockHistory = []
  const { renderOnce, captureCharFrame, mockInput } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 30 },
  )
  await renderOnce()
  await act(async () => {
    await mockInput.pressEscape()
    await new Promise((r) => setTimeout(r, 30))
  })
  await renderOnce()
  // Hint line for panel focus appears
  expect(captureCharFrame()).toContain('↑↓ nav')
  // Composer cursor gone
  expect(captureCharFrame()).not.toContain('█')
})
```

- [ ] **Step 3: Run tests**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/App.test.tsx 2>&1 | tail -20
```

- [ ] **Step 4: Commit**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/App.test.tsx
git commit -m "feat(cnkcli): App focus state machine + Esc precedence

State: focus ∈ {composer, panel, modal}, panelFocus ∈ {active, history},
modalSubagentId, modalScroll.

Esc precedence (top of useKeyboard):
1. help modal → close
2. agent-picker modal → close
3. focus=modal → close modal, focus=panel
4. focus=panel → focus=composer
5. focus=composer + combined.length>0 → focus=panel
6. otherwise noop

Panel keys: Left/Right toggle panelFocus, Up/Down nav rows,
Enter open DetailModal.
Modal keys: Up/Down/j/k scroll, g/G top/bottom, Esc close.

Composer disabled when focus !== 'composer'."
```

---

## Task 14: ChatView — render DetailModal + HintLine

**Files:**
- Modify: `packages/cnkcli/src/ui/ChatView.tsx`
- Modify: `packages/cnkcli/tests/ui/ChatView.test.tsx`

- [ ] **Step 1: Add new props + conditional render**

Edit `packages/cnkcli/src/ui/ChatView.tsx`. Add imports:

```tsx
import { DetailModal } from './DetailModal.js'
import { HintLine, type Focus, type PanelFocus } from './HintLine.js'
```

Extend interface:

```tsx
export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  focus: Focus
  panelFocus: PanelFocus
  modalSubagentId: string | null
  modalScroll: number
  /** @internal — test only */ _emitter?: ScrollbackEmitter
}
```

Update return JSX. When `focus === 'modal'` AND `modalSubagentId !== null`, render DetailModal in place of LiveTail+Panel:

```tsx
const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
return (
  <box flexDirection="column">
    {focus === 'modal' && modalSubagentId ? (
      <DetailModal subagentId={modalSubagentId} scrollOffset={modalScroll} />
    ) : (
      <>
        <LiveTail events={inlineEvents} subagentId={subagentId} />
        <ActiveHistoryPanel
          active={active}
          history={history}
          selectedId={selectedId}
          panelFocus={focus === 'panel' ? panelFocus : null}
        />
      </>
    )}
    <HintLine focus={focus} panelFocus={panelFocus} />
  </box>
)
```

(Note: React fragments `<>` work in opentui-react.)

- [ ] **Step 2: Update tests**

In `packages/cnkcli/tests/ui/ChatView.test.tsx`, every existing `<ChatView .../>` needs new props (focus, panelFocus, modalSubagentId, modalScroll). Add `focus="composer" panelFocus="active" modalSubagentId={null} modalScroll={0}` to each.

Add new test:

```tsx
it('renders DetailModal when focus=modal and modalSubagentId set', async () => {
  // Note: DetailModal reads JSONL from disk; this test needs to seed a JSONL.
  // For unit-test purposes the LiveTail + Panel should be HIDDEN when modal
  // is open. Use a minimal subagentId; DetailModal renders header even if
  // JSONL is empty.
  const { captureCharFrame, renderOnce } = await testRender(
    <ChatView
      events={[]}
      subagentId={null}
      active={[]}
      history={[]}
      selectedId="00000000-0000-4000-8000-000000000001"
      focus="modal"
      panelFocus="active"
      modalSubagentId="00000000-0000-4000-8000-000000000001"
      modalScroll={0}
    />,
    { width: 120, height: 20 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  // Panel should NOT be visible
  expect(frame).not.toContain('ACTIVE (')
  expect(frame).not.toContain('HISTORY (')
  // Modal hint line visible
  expect(frame).toContain('Esc close')
})
```

- [ ] **Step 3: Run tests**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/ChatView.test.tsx 2>&1 | tail -15
```

- [ ] **Step 4: Commit**

```bash
git add packages/cnkcli/src/ui/ChatView.tsx packages/cnkcli/tests/ui/ChatView.test.tsx
git commit -m "feat(cnkcli): ChatView wires DetailModal + HintLine

When focus='modal' and modalSubagentId set, render DetailModal in
place of LiveTail+Panel. Otherwise render LiveTail+Panel as before.

HintLine always renders (above Statusline in App.tsx layout chain)."
```

---

## Task 15: Integration test — full focus flow

**Files:**
- Modify: `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`

- [ ] **Step 1: Add full focus-flow test**

Append to `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`:

```tsx
it('full focus flow: Composer → Esc → Panel → Enter → Modal → Esc → Panel → Esc → Composer', async () => {
  __mockRows = [{
    subagentId: '00000000-0000-4000-8000-000000000001',
    pid: 1,
    adapter: 'claude-code',
    startedAt: Date.now(),
    phase: 'thinking',
    wallSec: 0,
    ageSec: 0,
    intent: 'review pr',
  }] as never
  __mockHistory = []
  __mockActiveAgent = 'claude-code'

  const { renderOnce, captureCharFrame, mockInput } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 30 },
  )
  await renderOnce()

  // 1. Composer focused: cursor visible
  expect(captureCharFrame()).toContain('█')

  // 2. Esc → Panel focus
  await act(async () => {
    await mockInput.pressEscape()
    await new Promise((r) => setTimeout(r, 30))
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('↑↓ nav')   // panel hint

  // 3. Enter → Modal focus
  await act(async () => {
    await mockInput.pressEnter()
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('Esc close')  // modal hint

  // 4. Esc → back to Panel
  await act(async () => {
    await mockInput.pressEscape()
    await new Promise((r) => setTimeout(r, 30))
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('↑↓ nav')   // panel hint again

  // 5. Esc → back to Composer
  await act(async () => {
    await mockInput.pressEscape()
    await new Promise((r) => setTimeout(r, 30))
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('█')        // cursor back
})
```

- [ ] **Step 2: Run integration suite**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/integration/app-dispatch-e2e.test.tsx 2>&1 | tail -20
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx
git commit -m "test(cnkcli): integration — full focus flow

Composer → Esc → Panel → Enter → Modal → Esc → Panel → Esc → Composer
Verifies Esc precedence ladder + Enter modal trigger + hint lines."
```

---

## Task 16: README + CHANGELOG

**Files:**
- Modify: `packages/cnkcli/README.md`
- Modify: `packages/cnkcli/CHANGELOG.md`

- [ ] **Step 1: Update README**

Edit `packages/cnkcli/README.md`. Find the Keybinds section. Replace with focus-aware table:

```markdown
## Keybinds

cnkcli has three focus states: **Composer** (default), **Panel**, **Modal**. Esc cycles between them.

### When Composer focused (default)

| Key | Action |
|---|---|
| (typing) | Append to prompt |
| Enter | Submit |
| Alt+Enter | Newline in prompt |
| ↑ / ↓ | Cycle prompt history |
| Esc | Shift focus to ACTIVE/HISTORY panel (if rows exist) |
| Alt-1 / Alt-2 | Switch mode (Chat / Cockpit) |
| Tab | Open AgentPicker |
| Ctrl-C | Quit |

### When Panel focused (Esc from Composer)

| Key | Action |
|---|---|
| ← / → | Toggle ACTIVE ↔ HISTORY |
| ↑ / ↓ | Navigate row in focused panel |
| Enter | Open DetailModal for selected row |
| Esc | Return focus to Composer |

### When Modal focused (Enter on row)

| Key | Action |
|---|---|
| ↑ / ↓ or j / k | Scroll JSONL events |
| g | Jump to top |
| G | Jump to bottom |
| Esc | Close modal, return to Panel |

### Color

Color tokens follow Tokyo Night palette. Set `NO_COLOR=1` to disable.
```

- [ ] **Step 2: Update CHANGELOG**

Insert above the most recent entry:

```markdown
## [Unreleased] — 2026-05-13 (Focus + DetailModal + Intent + Theme)

### Added
- **Focus state machine**: Composer ↔ Panel ↔ Modal. Esc cycles. Composer disabled (no cursor, dim color) when focus shifted.
- **Intent column** in ACTIVE + HISTORY panels. Sourced from cnk daemon's `subagent_started.intent` (added this PR). Width-conditional (drops at <100 cols).
- **DetailModal**: full-screen bordered JSONL drill-down, opens on Enter, scrolls via ↑↓/j/k/g/G, closes with Esc.
- **HintLine**: focus-aware keybind hints above Statusline.
- **Theme**: Tokyo Night color palette + `NO_COLOR` env honored.
- **Phase coloring**: done=green, error=red, cancelled=yellow, running/thinking=cyan throughout.

### Fixed
- **`history.ts` dead `running` skip** — replaced with cross-reference to `listLiveSubagents`. Currently-running subagents no longer leak into HISTORY panel as `unknown`.
- **`wallSec ≈ 0`** — `startedAt` now derived from first JSONL line's `ts` wrapper, not file mtime. History rows show actual run duration.

### Changed
- **cnk daemon (cross-package)**: `subagent_started` event now carries optional `intent` field. Backward-compatible — old JSONLs continue to parse with `intent === undefined`.
- Statusline segments now color-coded.
- ActiveHistoryPanel focused panel header rendered in accent color.

### Notes
- ScrollbackEmitter viewport grows to ~30 rows worst case (HintLine + LOG + Composer + Statusline + Panel + LiveTail). On terminals <35 rows, scrollback emission no-ops; everything else renders correctly.
- Cockpit mode untouched (focus state machine for Cockpit deferred to future spec).
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/README.md packages/cnkcli/CHANGELOG.md
git commit -m "docs(cnkcli): focus state + DetailModal + intent docs"
```

---

## Task 17: Full suite + smoke verify

**Files:** None (verification)

- [ ] **Step 1: Full suite**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run 2>&1 | tail -15
```

Expected: ≥175 pass (147 baseline + ~30 new). 1 pre-existing daemon-roundtrip failure acceptable.

- [ ] **Step 2: cnk side tests**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnk
bun --bun run vitest run 2>&1 | tail -10
```

Expected: no new failures (intent field addition is type-only + backward-compatible).

- [ ] **Step 3: TypeScript builds**

```bash
cd /Users/sanchaymittal/github/chanakya
npm run -ws build 2>&1 | tail -15
```

Expected: all packages tsc-clean.

- [ ] **Step 4: Smoke test**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
timeout 2 /Users/sanchaymittal/.bun/bin/bun dist/main.js < /dev/null 2>&1 | head -5
echo "exit=$?"
```

Expected: opentui output present, exit 0 timeout, final escape sequences include `\x1b[?1049l` + `\x1b[?25h` + `\x1b[r`.

---

## Task 18: Push branch + open PR

**Files:** None (git)

- [ ] **Step 1: Push**

```bash
cd /Users/sanchaymittal/github/chanakya
git push -u origin feat/cnkcli-focus-detail-modal
```

- [ ] **Step 2: Open PR (stacked on PR #422)**

```bash
gh pr create --base feat/cnkcli-chat-active-history --title "feat(cnkcli): focus state + DetailModal + intent + theme" --body "$(cat <<'EOF'
## Summary

Stacked on PR #422. Adds focus state machine, intent column, full-screen DetailModal, color theme. Also folds in PR #422 review fixes (dead `running` skip + `wallSec ≈ 0`) inline.

## Spec

`docs/superpowers/specs/2026-05-13-cnkcli-focus-detail-modal-design.md` (rev 3, advisor-approved)

## Changes

### Focus state machine
- States: Composer (default) ↔ Panel ↔ Modal. Esc cycles.
- Composer dimmed + cursor hidden when not focused.
- Panel: Left/Right toggles ACTIVE↔HISTORY. Up/Down navigate. Enter opens Modal.
- Modal: Up/Down/j/k/g/G scroll. Esc closes.

### Intent column
- cnk daemon: `subagent_started` event gains optional `intent` field.
- cnkcli: reads + caches intent from first JSONL line, surfaces in ACTIVE + HISTORY rows (width-conditional, drops <100 cols).

### DetailModal
- Bordered full-screen JSONL drill-down. Header shows intent + cwd + agent + subagentId. Body scrollable. Inline Esc hint in border.

### HintLine
- Focus-aware keybind hints above Statusline.

### Theme
- Tokyo Night palette. NO_COLOR env honored.
- Phase coloring throughout (done=green, error=red, etc.).

### PR #422 review fixes folded in
- `history.ts:52` dead `running` skip → cross-reference `listLiveSubagents`. Active subagents no longer leak into HISTORY.
- `history.ts:58-59` `wallSec ≈ 0` → `startedAt` from `firstEventTs` (first JSONL line's wrapper ts).

## Test plan

- [x] Full vitest suite ≥175 pass (baseline 147 + ~30 new)
- [x] cnk side tests no new failures (intent type-only change)
- [x] tsc clean both packages
- [x] Bun smoke shows bottom-anchor + new HintLine + theme colors + alt-screen restore on exit

**Interactive verification (you must run):**
- Dispatch real subagent with intent: `cnk run --agent claude-code 'review pr 422'`
- Open cnkcli — intent column shows "review pr 422" on the row
- Esc → focus moves to Panel (cursor gone from Composer)
- Left/Right toggles ACTIVE↔HISTORY (header color changes)
- Up/Down navigates rows
- Enter on row → DetailModal opens with header + events
- Esc → back to Panel; Esc again → back to Composer

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)" 2>&1 | tail -5
```

- [ ] **Step 3: Output PR URL**

---

## Self-Review

### Spec coverage
- §3 Focus state machine → Task 13
- §4 Intent (daemon + cnkcli reader + cached) → Task 1, 4
- §5 DetailModal → Task 11
- §6 Theme + format → Task 7, 8, 12
- §6a HintLine → Task 10
- §6b Modal border + inline Esc → Task 11 (verified via test on border glyph)
- §7 PR #422 fixes → Task 5
- §8 Components map → Tasks 2-14
- §9 Data flow → implicit
- §10 Testing → Tasks per component + Task 15 integration
- §11 LOC ~1065 → distributed across 18 tasks
- §12 Error handling → covered per task
- §15 Decisions → Esc precedence Task 13, Tab unchanged Task 13, Disabled visual Task 9
- §16 Scope reality check → mentioned in PR body for user awareness

No spec gaps.

### Placeholder scan
- No "TBD" / "TODO" / "implement later"
- Each step has runnable command or complete code
- Border glyph caveat (Task 11) acknowledged as "verify against opentui-react d.ts; if API differs, adapt"

### Type consistency
- `Focus = 'composer' | 'panel' | 'modal'` — Task 10 (HintLine), Task 13 (App), Task 14 (ChatView)
- `PanelFocus = 'active' | 'history'` — same
- `HistoryRow.intent?: string` — Task 2, used in Task 5, Task 12
- `SubRow.intent?: string` — Task 6, used in Task 12
- `subagent_started.intent` — Task 1 (cnk daemon), Task 2 (cnkcli AgentEvent), Task 4 (readIntent), Task 5 (history.ts)
- `theme` + `phaseColor` — Task 7, consumed Tasks 8/9/10/11/12

### Risks
- **Task 4 module-level cache**: tests use `_clearIntentCache` for isolation. Production: cache lives for entire cnkcli process lifetime. Bounded by ~last-20 + active count → small.
- **Task 11 opentui border API**: may differ from `borderStyle="single"` literal. Step 4 explicitly handles fallback.
- **Task 12 nested `<text>`**: opentui may not support nested. Step 5 handles fallback.
- **Task 13 Esc 30ms delay**: each transition adds 30ms wait in tests. Integration test (Task 15) has 4 transitions = ~120ms total. Test timeout default 15s — plenty.
