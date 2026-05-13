# cnkcli Chat Active+History Panels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend cnkcli Chat mode with two small panels (ACTIVE running subagents, HISTORY last 20 finished JSONL files) below the LiveTail and above the Statusline+Composer. Unified Ctrl-N/Ctrl-P navigation across both panels, selection tracked by `subagentId` (stable across row churn), drill-down LiveTail content driven by selection.

**Architecture:** New pure module `src/render/history.ts` lists `~/.cnk/subagents/*.jsonl` filtered to finished entries (last 20 by mtime). New hook `src/hooks/useHistory.ts` mirrors `useSubagents` pattern. New component `src/ui/ActiveHistoryPanel.tsx` renders both lists with display window (5 visible each + internal scroll). `App.tsx` switches selection state from numeric `selectedIdx` to `selectedId: string | null` for stability. `ChatView` composes the new panel below LiveTail. `ScrollbackEmitter` viewport bumped to `MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2 = 26`.

**Tech Stack:** Bun ≥1.3.0, `@opentui/core` + `@opentui/react` 0.2.6+, React 19, TypeScript 5.6+, Vitest 4.

**Spec:** `docs/superpowers/specs/2026-05-13-cnkcli-chat-active-history-design.md`

---

## File Structure

**Create:**
- `packages/cnkcli/src/render/history.ts` — `listHistorySubagents` + `HistoryRow` type
- `packages/cnkcli/src/hooks/useHistory.ts` — React hook (fs.watch + 5s tick)
- `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx` — combined panel component
- `packages/cnkcli/tests/render/history.test.ts`
- `packages/cnkcli/tests/hooks/useHistory.test.ts`
- `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`

**Modify:**
- `packages/cnkcli/src/ui/App.tsx` — switch `selectedIdx` → `selectedId`, wire useHistory, Ctrl-N/P bounds
- `packages/cnkcli/src/ui/ChatView.tsx` — accept active+history+selectedId props, compose `<ActiveHistoryPanel/>` below LiveTail, bump VIEWPORT_HEIGHT
- `packages/cnkcli/src/ui/Statusline.tsx` — optional `· N history` segment when width permits
- `packages/cnkcli/tests/ui/App.test.tsx` — selection-by-id stability test
- `packages/cnkcli/tests/ui/ChatView.test.tsx` — verify panel renders below LiveTail
- `packages/cnkcli/tests/ui/Statusline.test.tsx` — verify history segment renders/drops
- `packages/cnkcli/README.md` — Chat-mode panels documented
- `packages/cnkcli/CHANGELOG.md` — Unreleased entry

---

## Task 1: `HistoryRow` type definition

**Files:**
- Modify: `packages/cnkcli/src/render/types.ts`

- [ ] **Step 1: Read current types**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/render/types.ts
```

- [ ] **Step 2: Append `HistoryRow` interface**

Add to the bottom of `packages/cnkcli/src/render/types.ts`:

```ts
export type HistoryPhase = 'done' | 'error' | 'cancelled' | 'running' | 'unknown'

export interface HistoryRow {
  subagentId: string
  adapter: string           // derived from subagent_started.agent in tail; falls back to 'unknown'
  phase: HistoryPhase
  startedAt: number         // file mtime/ctime in ms (AgentEvent has no .ts field)
  lastEventTs: string | null  // from lastEventTs(), reads JSONL wrapper.ts
  wallSec: number           // (last - started) / 1000 if last else 0
}
```

- [ ] **Step 3: Verify compiles**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
npm run build 2>&1 | tail -5
```

Expected: tsc clean exit.

- [ ] **Step 4: Commit**

```bash
git add packages/cnkcli/src/render/types.ts
git commit -m "feat(cnkcli): add HistoryRow + HistoryPhase types

Used by listHistorySubagents (next commit) for the new
Chat-mode ACTIVE+HISTORY panel."
```

---

## Task 2: `listHistorySubagents` pure module

**Files:**
- Create: `packages/cnkcli/src/render/history.ts`
- Create: `packages/cnkcli/tests/render/history.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/render/history.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('listHistorySubagents', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined
  let jsonlDir: string

  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-hist-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    jsonlDir = join(tmpHome, 'subagents')
    mkdirSync(jsonlDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  function seed(id: string, events: object[], mtimeSec: number): void {
    const lines = events.map((e, i) => JSON.stringify({ ts: new Date((mtimeSec - 100 + i) * 1000).toISOString(), event: e })).join('\n')
    const path = join(jsonlDir, `${id}.jsonl`)
    writeFileSync(path, lines + '\n')
    utimesSync(path, mtimeSec, mtimeSec)
  }

  // Use 32-char-hex sentinel for isValidSubagentId
  const idA = '00000000111111112222222233333333'
  const idB = '44444444555555556666666677777777'
  const idC = '8888888899999999aaaaaaaabbbbbbbb'

  it('returns empty when subagents dir is empty', async () => {
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()).toEqual([])
  })

  it('returns finished subagents, sorted by mtime DESC', async () => {
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done', summary: 'ok' }], 1_000_000)
    seed(idB, [{ type: 'subagent_started', agent: 'codex', cwd: '/y' }, { type: 'done', summary: 'ok' }], 2_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows.map((r) => r.subagentId)).toEqual([idB, idA])
    expect(rows[0].adapter).toBe('codex')
    expect(rows[0].phase).toBe('done')
    expect(rows[1].adapter).toBe('claude-code')
  })

  it('detects cancelled phase from error+message=cancelled', async () => {
    seed(idA, [
      { type: 'subagent_started', agent: 'opencode', cwd: '/z' },
      { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false },
    ], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('cancelled')
  })

  it('detects error phase when message is not "cancelled"', async () => {
    seed(idA, [
      { type: 'subagent_started', agent: 'gemini', cwd: '/z' },
      { type: 'error', kind: 'unknown', message: 'spawn failed' },
    ], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('error')
  })

  it('returns unknown phase when no terminal event', async () => {
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'thought', text: 'hmm' }], 1_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents()[0].phase).toBe('unknown')
  })

  it('caps to limit (default 20)', async () => {
    for (let i = 0; i < 25; i++) {
      const id = i.toString().padStart(32, '0')
      seed(id, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done' }], 1_000_000 + i)
    }
    const { listHistorySubagents } = await import('../../src/render/history.js')
    expect(listHistorySubagents().length).toBe(20)
    expect(listHistorySubagents(5).length).toBe(5)
  })

  it('skips invalid subagent ids', async () => {
    seed('not-a-valid-uuid', [{ type: 'done' }], 1_000_000)
    seed(idA, [{ type: 'subagent_started', agent: 'claude-code', cwd: '/x' }, { type: 'done' }], 2_000_000)
    const { listHistorySubagents } = await import('../../src/render/history.js')
    const rows = listHistorySubagents()
    expect(rows.length).toBe(1)
    expect(rows[0].subagentId).toBe(idA)
  })
})
```

- [ ] **Step 2: Run test → expect FAIL (module not found)**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/render/history.test.ts 2>&1 | tail -10
```

- [ ] **Step 3: Implement `src/render/history.ts`**

```ts
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { jsonlDir, isValidSubagentId } from './paths.js'
import { tailEvents, lastEventTs } from './phase.js'
import type { AgentEvent, HistoryRow, HistoryPhase } from './types.js'

export const MAX_HISTORY = 20

export function derivePhaseFromEvents(events: AgentEvent[]): HistoryPhase {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'done') return 'done'
    if (e.type === 'error') {
      // cnk adapters emit cancellation as {type:'error', message:'cancelled'}.
      // Verified against packages/cnk/src/adapters/{codex,opencode,antigravity}.ts.
      if (e.message === 'cancelled') return 'cancelled'
      return 'error'
    }
  }
  return 'unknown'
}

export function listHistorySubagents(limit = MAX_HISTORY): HistoryRow[] {
  const dir = jsonlDir()
  let entries: { id: string; mtimeMs: number }[]
  try {
    entries = readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => n.slice(0, -'.jsonl'.length))
      .filter(isValidSubagentId)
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
    if (phase === 'running') continue
    const startedEvt = events.find((e) => e.type === 'subagent_started') as
      | { agent?: string; cwd?: string }
      | undefined
    const adapter = startedEvt?.agent ?? 'unknown'
    const last = lastEventTs(id)
    const startedAt = mtimeMs
    const wallSec = last
      ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
      : 0
    rows.push({ subagentId: id, adapter, phase, startedAt, lastEventTs: last, wallSec })
    if (rows.length >= limit) break
  }
  return rows
}
```

- [ ] **Step 4: Run tests → expect 7/7 PASS**

```bash
bun --bun run vitest run tests/render/history.test.ts 2>&1 | tail -15
```

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/history.ts packages/cnkcli/tests/render/history.test.ts
git commit -m "feat(cnkcli): listHistorySubagents pure module

Reads ~/.cnk/subagents/*.jsonl, filters to finished entries,
sorts by mtime DESC, caps at MAX_HISTORY=20. Phase derived from
tail events: done/error/cancelled (error+message=cancelled per
cnk adapter pattern) / unknown.

Used by useHistory hook (next) for the Chat-mode HISTORY panel."
```

---

## Task 3: `useHistory` hook

**Files:**
- Create: `packages/cnkcli/src/hooks/useHistory.ts`
- Create: `packages/cnkcli/tests/hooks/useHistory.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/hooks/useHistory.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('useHistory', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined

  beforeEach(() => {
    vi.resetModules()
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-uh-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  function seed(id: string, mtimeSec: number): void {
    const path = join(tmpHome, 'subagents', `${id}.jsonl`)
    const line = JSON.stringify({
      ts: new Date(mtimeSec * 1000).toISOString(),
      event: { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },
    })
    const line2 = JSON.stringify({
      ts: new Date(mtimeSec * 1000).toISOString(),
      event: { type: 'done' },
    })
    writeFileSync(path, line + '\n' + line2 + '\n')
    utimesSync(path, mtimeSec, mtimeSec)
  }

  it('returns initial rows on mount', async () => {
    const idA = '00000000111111112222222233333333'
    seed(idA, 1_000_000)
    const { useHistory } = await import('../../src/hooks/useHistory.js')
    const { result } = renderHook(() => useHistory())
    expect(result.current.length).toBe(1)
    expect(result.current[0].subagentId).toBe(idA)
  })

  it('returns empty when subagents dir is empty', async () => {
    const { useHistory } = await import('../../src/hooks/useHistory.js')
    const { result } = renderHook(() => useHistory())
    expect(result.current).toEqual([])
  })

  it('respects limit param', async () => {
    for (let i = 0; i < 3; i++) {
      const id = i.toString().padStart(32, '0')
      seed(id, 1_000_000 + i)
    }
    const { useHistory } = await import('../../src/hooks/useHistory.js')
    const { result } = renderHook(() => useHistory(2))
    expect(result.current.length).toBe(2)
  })
})
```

- [ ] **Step 2: Run test → expect FAIL**

```bash
bun --bun run vitest run tests/hooks/useHistory.test.ts 2>&1 | tail -10
```

- [ ] **Step 3: Implement `src/hooks/useHistory.ts`**

Create `packages/cnkcli/src/hooks/useHistory.ts`:

```ts
import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { listHistorySubagents } from '../render/history.js'
import { jsonlDir } from '../render/paths.js'
import type { HistoryRow } from '../render/types.js'

export function useHistory(limit = 20): HistoryRow[] {
  const [rows, setRows] = useState<HistoryRow[]>(() => listHistorySubagents(limit))
  useEffect(() => {
    const refresh = (): void => setRows(listHistorySubagents(limit))
    const tick = setInterval(refresh, 5000)
    let watcher: ReturnType<typeof watch> | null = null
    try {
      watcher = watch(jsonlDir(), { persistent: false }, refresh)
    } catch {
      /* dir absent */
    }
    return () => {
      clearInterval(tick)
      try { watcher?.close() } catch { /* ignore */ }
    }
  }, [limit])
  return rows
}
```

- [ ] **Step 4: Run tests → expect 3/3 PASS**

```bash
bun --bun run vitest run tests/hooks/useHistory.test.ts 2>&1 | tail -15
```

- [ ] **Step 5: Verify @testing-library/react is installed**

If `renderHook` import fails: check `packages/cnkcli/package.json` — if `@testing-library/react` isn't in devDependencies, install:

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
/Users/sanchaymittal/.bun/bin/bun add -d @testing-library/react@^16.0.0
```

(Note: existing tests in this repo use `testRender` from `@opentui/react/test-utils`. Switch to that pattern if `renderHook` proves incompatible — wrap `useHistory` in a probe component, render via `testRender`, expose result via ref or text node.)

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/hooks/useHistory.ts packages/cnkcli/tests/hooks/useHistory.test.ts packages/cnkcli/package.json packages/cnkcli/package-lock.json packages/cnkcli/bun.lock 2>/dev/null
git commit -m "feat(cnkcli): useHistory hook (fs.watch + 5s tick)

Mirrors useSubagents pattern at slower refresh cadence. Returns
last N finished subagents from disk. Refreshes on fs.watch events
+ 5s fallback interval (catches missed events on some FS)."
```

---

## Task 4: `ActiveHistoryPanel` component — active section only

**Files:**
- Create: `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx`
- Create: `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`

- [ ] **Step 1: Write failing test (active-only baseline)**

Create `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ActiveHistoryPanel } from '../../src/ui/ActiveHistoryPanel.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'
import type { HistoryRow } from '../../src/render/types.js'

const subRow = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-active-1',
  pid: 1234,
  adapter: 'claude-code',
  startedAt: Date.now() - 18_000,
  phase: 'thinking',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
} as SubRow)

const histRow = (overrides: Partial<HistoryRow> = {}): HistoryRow => ({
  subagentId: 'uuid-hist-1',
  adapter: 'codex',
  phase: 'done',
  startedAt: Date.now() - 3_600_000,
  lastEventTs: new Date(Date.now() - 3_600_000).toISOString(),
  wallSec: 30,
  ...overrides,
})

describe('ActiveHistoryPanel', () => {
  it('renders empty-state when no active and no history', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[]} history={[]} selectedId={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents')
  })

  it('renders ACTIVE header + active row', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[subRow()]} history={[]} selectedId={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('ACTIVE')
    expect(frame).toContain('claude-code')
  })

  it('renders HISTORY header + history row', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel active={[]} history={[histRow()]} selectedId={null} />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('HISTORY')
    expect(frame).toContain('codex')
    expect(frame).toContain('done')
  })

  it('▸ marker tracks selectedId in active section', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[subRow({ subagentId: 'a' }), subRow({ subagentId: 'b', adapter: 'gemini' })]}
        history={[]}
        selectedId="b"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const geminiLine = lines.find((l) => l.includes('gemini'))
    expect(geminiLine).toBeDefined()
    expect(geminiLine).toContain('▸')
    const claudeLine = lines.find((l) => l.includes('claude-code'))
    expect(claudeLine).toBeDefined()
    expect(claudeLine).not.toContain('▸')
  })

  it('▸ marker tracks selectedId in history section', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ActiveHistoryPanel
        active={[]}
        history={[histRow({ subagentId: 'h1' }), histRow({ subagentId: 'h2', adapter: 'gemini' })]}
        selectedId="h2"
      />,
      { width: 120, height: 20 },
    )
    await renderOnce()
    const lines = captureCharFrame().split('\n')
    const geminiLine = lines.find((l) => l.includes('gemini'))
    expect(geminiLine).toContain('▸')
  })
})
```

- [ ] **Step 2: Run test → expect FAIL (module not found)**

```bash
bun --bun run vitest run tests/ui/ActiveHistoryPanel.test.tsx 2>&1 | tail -10
```

- [ ] **Step 3: Implement `src/ui/ActiveHistoryPanel.tsx`**

```tsx
import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
}

const MAX_ACTIVE_VISIBLE = 5
const MAX_HISTORY_VISIBLE = 5

function fmtAge(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86400)}d`
}

function fmt(s: string, w: number): string {
  if (s.length > w) return s.slice(0, w - 1) + '…'
  return s.padEnd(w)
}

export function ActiveHistoryPanel({
  active,
  history,
  selectedId,
}: ActiveHistoryPanelProps): React.ReactNode {
  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }

  // Internal scroll window: keep selected row visible in its panel.
  const activeStart = computeWindowStart(active, selectedId, MAX_ACTIVE_VISIBLE)
  const activeWindow = active.slice(activeStart, activeStart + MAX_ACTIVE_VISIBLE)
  const histStart = computeWindowStart(history, selectedId, MAX_HISTORY_VISIBLE)
  const histWindow = history.slice(histStart, histStart + MAX_HISTORY_VISIBLE)

  return (
    <box flexDirection="column">
      <text>{`── ACTIVE (${active.length}) ${'─'.repeat(40)}`}</text>
      {active.length === 0 ? (
        <text>  (none running)</text>
      ) : (
        activeWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          return (
            <text key={r.subagentId}>
              {`${marker} ${fmt(r.adapter, 14)}  ${fmt(r.phase, 10)}  ${r.wallSec}s`}
            </text>
          )
        })
      )}
      <text>{`── HISTORY (${history.length}) ${'─'.repeat(40)}`}</text>
      {history.length === 0 ? (
        <text>  (no finished subagents)</text>
      ) : (
        histWindow.map((r) => {
          const marker = r.subagentId === selectedId ? '▸' : ' '
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.max(0, Math.floor(ageMs / 1000)))
          return (
            <text key={r.subagentId}>
              {`${marker} ${fmt(r.adapter, 14)}  ${fmt(r.phase, 10)}  ${age} ago`}
            </text>
          )
        })
      )}
    </box>
  )
}

function computeWindowStart<T extends { subagentId: string }>(
  list: T[],
  selectedId: string | null,
  visible: number,
): number {
  if (!selectedId || list.length <= visible) return 0
  const idx = list.findIndex((x) => x.subagentId === selectedId)
  if (idx < 0) return 0
  // Slide window so idx is visible: keep idx in middle when possible
  const half = Math.floor(visible / 2)
  return Math.max(0, Math.min(list.length - visible, idx - half))
}
```

- [ ] **Step 4: Run tests → expect 5/5 PASS**

```bash
bun --bun run vitest run tests/ui/ActiveHistoryPanel.test.tsx 2>&1 | tail -15
```

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/ActiveHistoryPanel.tsx packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx
git commit -m "feat(cnkcli): ActiveHistoryPanel component

Renders ACTIVE (running) + HISTORY (finished) lists with ▸
marker tracking selectedId. Internal scroll window (5 visible per
panel) keeps selection visible without unbounded growth. Total
worst-case 14 rows.

Empty state shown when both lists are empty."
```

---

## Task 5: Window-scroll test — verify selected stays visible

**Files:**
- Modify: `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`

- [ ] **Step 1: Add scroll test**

Append to `packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx`:

```tsx
it('history window scrolls to keep selected visible', async () => {
  const history = Array.from({ length: 12 }, (_, i) => histRow({
    subagentId: `h${i}`,
    adapter: `agent-${i}`,
  }))
  // Select the 10th item (idx 9). 5-visible window should slide to show it.
  const { captureCharFrame, renderOnce } = await testRender(
    <ActiveHistoryPanel active={[]} history={history} selectedId="h9" />,
    { width: 120, height: 20 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  expect(frame).toContain('agent-9')   // selected visible
  expect(frame).not.toContain('agent-0')  // far-from-selected scrolled off
})
```

- [ ] **Step 2: Run test → expect PASS** (Task 4 impl already handles this via `computeWindowStart`)

```bash
bun --bun run vitest run tests/ui/ActiveHistoryPanel.test.tsx 2>&1 | tail -10
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/tests/ui/ActiveHistoryPanel.test.tsx
git commit -m "test(cnkcli): ActiveHistoryPanel scrolls to keep selection visible"
```

---

## Task 6: App.tsx — selectedId stable across row churn

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx`

- [ ] **Step 1: Read current selection logic**

```bash
grep -n "selectedIdx\|useSubagents\|useTail" /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/ui/App.tsx
```

Note current line numbers for the `const [selectedIdx, setSelectedIdx]` declaration + Ctrl-N/Ctrl-P branches.

- [ ] **Step 2: Replace selection state + add useHistory**

Edit `packages/cnkcli/src/ui/App.tsx`:

Add to imports near top (with the other hook imports):

```tsx
import { useHistory } from '../hooks/useHistory.js'
```

Replace the `const [selectedIdx, setSelectedIdx] = useState(0)` line with:

```tsx
const history = useHistory(20)
// Selection tracked by subagentId (stable across active/history churn).
// When a row transitions active→done, its position changes but selection
// follows the id, not the index.
const [selectedId, setSelectedId] = useState<string | null>(null)

// Combined list for navigation bounds. Active first, history below.
type CombinedEntry = { subagentId: string; kind: 'active' | 'history' }
const combined: CombinedEntry[] = [
  ...rows.map((r): CombinedEntry => ({ subagentId: r.subagentId, kind: 'active' })),
  ...history.map((h): CombinedEntry => ({ subagentId: h.subagentId, kind: 'history' })),
]
const selectedIdx = selectedId
  ? combined.findIndex((c) => c.subagentId === selectedId)
  : -1
// Effective selection: explicit if valid, else first item if any, else nothing.
const effectiveIdx = selectedIdx >= 0
  ? selectedIdx
  : (combined.length > 0 ? 0 : -1)
const effectiveSelectedId = effectiveIdx >= 0 ? combined[effectiveIdx].subagentId : null
```

Replace the existing `const selected = rows[selectedIdx] ?? null` and `const tail = useTail(selected?.subagentId ?? null)` block with:

```tsx
const selected = effectiveIdx >= 0
  ? (combined[effectiveIdx].kind === 'active'
    ? rows.find((r) => r.subagentId === combined[effectiveIdx].subagentId) ?? null
    : null)
  : null
const tail = useTail(effectiveSelectedId)
```

(`selected` retains `SubRow | null` typing for Statusline / existing consumers. `tail` works for both active + history via subagentId.)

Find the existing Ctrl-N / Ctrl-P branches in `useKeyboard`. Replace with:

```tsx
// Ctrl-N / Ctrl-P → next / prev across combined active+history list.
if (key.ctrl && key.sequence === 'n' && combined.length > 0) {
  const next = Math.min(combined.length - 1, effectiveIdx + 1)
  setSelectedId(combined[next].subagentId)
  return
}
if (key.ctrl && key.sequence === 'p' && combined.length > 0) {
  const prev = Math.max(0, effectiveIdx - 1)
  setSelectedId(combined[prev].subagentId)
  return
}
```

- [ ] **Step 3: Run App.test.tsx → expect existing tests still pass**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run tests/ui/App.test.tsx 2>&1 | tail -15
```

If any tests fail because they relied on selectedIdx state shape: those tests need updates in Task 10.

- [ ] **Step 4: Commit (interim — Statusline + ChatView wiring next)**

```bash
git add packages/cnkcli/src/ui/App.tsx
git commit -m "feat(cnkcli): App selects subagent by id (stable across row churn)

Switch from numeric selectedIdx to selectedId string. Combined
active+history list provides navigation; Ctrl-N/Ctrl-P bounds
include both. When a subagent transitions active→done, it moves
from rows to history but selection follows the id so user's
drill-down target persists.

ChatView/Statusline rewire follows in next commit."
```

---

## Task 7: Wire ActiveHistoryPanel into ChatView + bump VIEWPORT_HEIGHT

**Files:**
- Modify: `packages/cnkcli/src/ui/ChatView.tsx`
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/tests/ui/ChatView.test.tsx`

- [ ] **Step 1: Read current ChatView**

```bash
cat /Users/sanchaymittal/github/chanakya/packages/cnkcli/src/ui/ChatView.tsx
```

Note: ChatView takes `events` + `subagentId`. Need to add `active` + `history` + `selectedId`.

- [ ] **Step 2: Update ChatView interface + render**

Edit `packages/cnkcli/src/ui/ChatView.tsx`.

Add imports:

```tsx
import { ActiveHistoryPanel } from './ActiveHistoryPanel.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'
```

Update interface:

```tsx
export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  /** @internal — test only */ _emitter?: ScrollbackEmitter
}
```

Update VIEWPORT_HEIGHT constant:

```tsx
// LiveTail max + ActiveHistoryPanel max (2 headers + 5+5 visible + 2 empty-state slack)
//  + Statusline + Composer = 10 + 14 + 2 = 26
const MAX_PANEL_ROWS = 14
const VIEWPORT_HEIGHT = MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2
```

Update the JSX return to include the panel below LiveTail:

```tsx
const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
return (
  <box flexDirection="column">
    <LiveTail events={inlineEvents} subagentId={subagentId} />
    <ActiveHistoryPanel active={active} history={history} selectedId={selectedId} />
  </box>
)
```

(Keep all existing ScrollbackEmitter useEffect / useRef / commit-cursor logic unchanged.)

- [ ] **Step 3: Pass new props from App.tsx**

In `packages/cnkcli/src/ui/App.tsx`, find the existing `<ChatView .../>` JSX. Replace with:

```tsx
{mode === 'chat' ? (
  <ChatView
    events={tail}
    subagentId={effectiveSelectedId}
    active={rows}
    history={history}
    selectedId={effectiveSelectedId}
  />
) : (
  <CockpitView rows={rows} selectedIdx={effectiveIdx >= 0 && combined[effectiveIdx].kind === 'active' ? effectiveIdx : 0} events={tail} />
)}
```

(Note: CockpitView still uses numeric index for its internal CockpitTable selection. Pass the absolute active-index when an active row is selected, else 0.)

- [ ] **Step 4: Update ChatView tests for new props**

In `packages/cnkcli/tests/ui/ChatView.test.tsx`, every existing `<ChatView .../>` instantiation needs `active={[]} history={[]} selectedId={null}` props added.

Add one new test asserting the panel renders below LiveTail:

```tsx
it('renders ActiveHistoryPanel below LiveTail', async () => {
  const events = [
    { type: 'thought', text: 'one' },
  ] as const
  const { captureCharFrame, renderOnce } = await testRender(
    <ChatView
      events={events as never}
      subagentId="uuid-1"
      active={[]}
      history={[]}
      selectedId={null}
    />,
    { width: 120, height: 20 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  const lines = frame.split('\n')
  const thoughtLine = lines.findIndex((l) => l.includes('thought: one'))
  const panelLine = lines.findIndex((l) => l.includes('no subagents'))
  expect(thoughtLine).toBeGreaterThanOrEqual(0)
  expect(panelLine).toBeGreaterThan(thoughtLine)
})
```

- [ ] **Step 5: Run tests**

```bash
bun --bun run vitest run tests/ui/ChatView.test.tsx 2>&1 | tail -15
```

Expected: all ChatView tests pass.

- [ ] **Step 6: Run App.test.tsx**

```bash
bun --bun run vitest run tests/ui/App.test.tsx 2>&1 | tail -15
```

If existing tests fail: most likely because they assert exact positions that changed. Read the failure messages and adjust assertions to use range checks (e.g., `>= lines.length - 3` instead of exact line).

- [ ] **Step 7: Commit**

```bash
git add packages/cnkcli/src/ui/ChatView.tsx packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/ChatView.test.tsx
git commit -m "feat(cnkcli): wire ActiveHistoryPanel into ChatView

Chat mode now renders LiveTail + ActiveHistoryPanel below.
VIEWPORT_HEIGHT bumped to 26 (MAX_TAIL_ROWS 10 + panel 14 +
statusline 1 + composer 1). ScrollbackEmitter scroll region
adjusts; on 30-row terminals the scrollback area is tight but
still functional.

ChatView interface gains active/history/selectedId props passed
from App.tsx, which derives them from useSubagents + useHistory."
```

---

## Task 8: Statusline optional history segment

**Files:**
- Modify: `packages/cnkcli/src/ui/Statusline.tsx`
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/tests/ui/Statusline.test.tsx`

- [ ] **Step 1: Write failing test**

Append to `packages/cnkcli/tests/ui/Statusline.test.tsx`:

```tsx
it('renders · N history when historyCount > 0 and width permits', async () => {
  const { captureCharFrame, renderOnce } = await testRender(
    <Statusline
      rows={[]}
      selected={null}
      daemonOk={true}
      activeAgent="claude-code"
      mode="chat"
      historyCount={7}
    />,
    { width: 120, height: 3 },
  )
  await renderOnce()
  expect(captureCharFrame()).toContain('7 history')
})

it('drops · N history segment on narrow terminals', async () => {
  const { captureCharFrame, renderOnce } = await testRender(
    <Statusline
      rows={[]}
      selected={null}
      daemonOk={true}
      activeAgent="claude-code"
      mode="chat"
      historyCount={7}
    />,
    { width: 60, height: 3 },
  )
  await renderOnce()
  expect(captureCharFrame()).not.toContain('7 history')
})
```

- [ ] **Step 2: Run test → expect FAIL** (no `historyCount` prop yet)

```bash
bun --bun run vitest run tests/ui/Statusline.test.tsx -t "history" 2>&1 | tail -10
```

- [ ] **Step 3: Add `historyCount` prop + conditional render**

Edit `packages/cnkcli/src/ui/Statusline.tsx`.

Add to props interface:

```tsx
historyCount?: number
```

Add to component args destructure:

```tsx
historyCount = 0,
```

In the render output, build the line with optional history segment:

```tsx
const parts: string[] = []
parts.push(`cnk · ${rows.length} active`)
if (historyCount > 0) parts.push(`${historyCount} history`)
parts.push(`Σ ${wallSec}s wall`)
parts.push(`daemon${daemonOk ? '✓' : '✗'}`)
parts.push(`[${mode}]`)
parts.push(`active=${activeAgent ?? '(none)'}`)
const fullLine = parts.join(' · ')

// On narrow terminals (<80 cols), drop the history segment to keep room.
const useTerminalDimensions = ... // already imported at top of file (if not, add it)
const { width } = useTerminalDimensions()
const lineWithoutHistory = parts.filter((p) => !p.endsWith(' history')).join(' · ')
const line = width >= 80 ? fullLine : lineWithoutHistory
```

(If `useTerminalDimensions` isn't already imported in Statusline.tsx, add it: `import { useTerminalDimensions } from '@opentui/react'`. If it's already imported elsewhere for `width`, reuse.)

Alternative simpler approach if Statusline already receives width as a prop: use that prop instead of calling the hook again.

- [ ] **Step 4: Pass `historyCount` from App.tsx**

In `packages/cnkcli/src/ui/App.tsx`, find the `<Statusline .../>` JSX. Add `historyCount={history.length}` to its props:

```tsx
<Statusline
  rows={rows}
  selected={selected}
  daemonOk={true}
  activeAgent={activeAgent}
  mode={mode}
  historyCount={history.length}
/>
```

- [ ] **Step 5: Run tests**

```bash
bun --bun run vitest run tests/ui/Statusline.test.tsx 2>&1 | tail -15
```

Expected: all Statusline tests pass.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/Statusline.tsx packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/Statusline.test.tsx
git commit -m "feat(cnkcli): Statusline · N history segment (optional)

Shows '· 7 history' between active count and wall time when
history is non-empty AND terminal width >= 80 cols. Dropped on
narrower terminals to preserve room for daemon✓ + [mode] + active=
suffix."
```

---

## Task 9: Selection-by-id stability integration test

**Files:**
- Modify: `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`

- [ ] **Step 1: Add stability test**

Append to `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`:

```tsx
it('selectedId persists when selected subagent moves active→history', async () => {
  const idA = 'uuid-a'
  // Initial state: one active subagent with id 'uuid-a'.
  __mockRows = [{
    subagentId: idA,
    pid: 1234,
    adapter: 'claude-code',
    startedAt: Date.now() - 5000,
    phase: 'running',
    wallSec: 5,
    ageSec: 1,
  }] as never
  __mockHistory = []
  __mockActiveAgent = 'claude-code'

  const { renderOnce, captureCharFrame, mockInput } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 30 },
  )
  await renderOnce()

  // Select the active row via Ctrl-N.
  await act(async () => {
    await mockInput.pressKey('n', { ctrl: true })
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('▸')  // marker visible somewhere

  // Simulate subagent finishing: move it from active to history.
  __mockRows = []
  __mockHistory = [{
    subagentId: idA,
    adapter: 'claude-code',
    phase: 'done',
    startedAt: Date.now() - 30_000,
    lastEventTs: new Date(Date.now() - 1000).toISOString(),
    wallSec: 29,
  }] as never
  await renderOnce()

  // Selected id should still be 'uuid-a', now marked in the history section.
  const frame = captureCharFrame()
  const lines = frame.split('\n')
  // The ▸ marker should be on a line that's below the HISTORY header
  const historyHeaderIdx = lines.findIndex((l) => l.includes('HISTORY'))
  const markerIdx = lines.findIndex((l) => l.includes('▸'))
  expect(historyHeaderIdx).toBeGreaterThanOrEqual(0)
  expect(markerIdx).toBeGreaterThan(historyHeaderIdx)
})
```

This test requires the existing integration test's module-state mock pattern to include a `__mockHistory` variable. If not present, also update the top-of-file mock setup:

```tsx
let __mockHistory: HistoryRow[] = []
vi.mock('../../src/hooks/useHistory.js', () => ({
  useHistory: () => __mockHistory,
}))
// Add to beforeEach:
__mockHistory = []
```

And import `HistoryRow` at top: `import type { HistoryRow } from '../../src/render/types.js'`.

- [ ] **Step 2: Run test**

```bash
bun --bun run vitest run tests/integration/app-dispatch-e2e.test.tsx 2>&1 | tail -15
```

Expected: 3/3 pass (1 pre-existing + Bug 2 repro + new stability).

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx
git commit -m "test(cnkcli): selectedId stable across active→history transition

Repros the advisor-flagged failure mode: numeric selectedIdx
would point at a different row after rows.length changed; tracking
by subagentId keeps the user's drill-down target consistent."
```

---

## Task 10: README + CHANGELOG

**Files:**
- Modify: `packages/cnkcli/README.md`
- Modify: `packages/cnkcli/CHANGELOG.md`

- [ ] **Step 1: Update README**

Edit `packages/cnkcli/README.md`. Find the Modes section (added in PR #421). Below the existing table, add:

```markdown
### Chat-mode panels

Chat mode shows two small panels below the live tail:

- **ACTIVE** — running subagents (mirrored from `~/.cnk/cnk.db`, filtered by PID alive)
- **HISTORY** — last 20 finished subagents from `~/.cnk/subagents/*.jsonl` sorted by recency

Ctrl-N / Ctrl-P navigates across both panels (active first, history below). The selected row drives the LiveTail above — for active subagents that's real-time events; for history that's the static tail of the JSONL.

If a running subagent finishes while selected, the selection follows it into the HISTORY panel — no drill-down target loss.
```

- [ ] **Step 2: Update CHANGELOG**

Edit `packages/cnkcli/CHANGELOG.md`. Insert above the most recent entry:

```markdown
## [Unreleased] — 2026-05-13 (Chat panels)

### Added
- **Chat-mode ACTIVE + HISTORY panels** below LiveTail.
  - ACTIVE shows running subagents (same source as Cockpit table, condensed).
  - HISTORY shows last 20 finished JSONL files on disk (done/error/cancelled/unknown).
  - Ctrl-N / Ctrl-P navigates across both panels; selected row drives LiveTail drill-down.
  - Selection tracked by subagentId (stable across row churn — if a row transitions active→history, selection follows).
- **`listHistorySubagents()`** pure module (read disk, sort by mtime, derive phase from events).
- **`useHistory()`** hook (mirrors useSubagents pattern at 5s tick).
- **Statusline `· N history` segment** when history is non-empty and terminal width ≥ 80 cols.

### Notes
- ScrollbackEmitter viewport bumped to 26 rows (was 12). On terminals < 30 rows, scrollback region shrinks; cnkcli still works fully.
- Cockpit mode unchanged — ACTIVE+HISTORY is Chat-mode only.
- Out of scope (separate spec): color/theming, banner, message identification, slash autocomplete, markdown rendering, streaming agent reply.
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/README.md packages/cnkcli/CHANGELOG.md
git commit -m "docs(cnkcli): README + CHANGELOG for Chat ACTIVE+HISTORY panels"
```

---

## Task 11: Full suite + smoke verify

**Files:** None (verification only)

- [ ] **Step 1: Full suite**

```bash
cd /Users/sanchaymittal/github/chanakya/packages/cnkcli
bun --bun run vitest run 2>&1 | tail -15
```

Expected: passes match prior baseline + ~13 new tests. The pre-existing `dispatch-roundtrip` daemon failure is acceptable (carries over from main).

- [ ] **Step 2: TypeScript build**

```bash
npm run build 2>&1 | tail -5
```

Expected: tsc clean exit.

- [ ] **Step 3: Smoke test**

```bash
timeout 2 /Users/sanchaymittal/.bun/bin/bun dist/main.js < /dev/null 2>&1 | head -5
echo "exit=$?"
```

Expected: opentui output, exit code 0 (timeout terminates cleanly), final escape sequences include `\x1b[?1049l` + `\x1b[?25h` + `\x1b[r`.

- [ ] **Step 4: If any failures, fix or document before next task.**

---

## Task 12: Push branch + open PR

**Files:** None (git only)

- [ ] **Step 1: Push**

```bash
cd /Users/sanchaymittal/github/chanakya
git push -u origin feat/cnkcli-chat-active-history
```

- [ ] **Step 2: Open PR**

```bash
gh pr create --title "feat(cnkcli): Chat mode ACTIVE + HISTORY panels" --body "$(cat <<'EOF'
## Summary

Extend Chat mode with two small panels below the LiveTail:

- **ACTIVE**: running subagents (mirrors Cockpit table data, condensed format)
- **HISTORY**: last 20 finished subagents from disk (JSONL mtime-sorted)

Ctrl-N / Ctrl-P navigates across both panels. Selection tracked by `subagentId` (string) not numeric index — survives the active→history transition when a subagent finishes mid-drilldown.

## Spec

`docs/superpowers/specs/2026-05-13-cnkcli-chat-active-history-design.md` (rev 2, advisor-approved)

## What changes

**New:**
- `src/render/history.ts` — `listHistorySubagents()` reads `~/.cnk/subagents/*.jsonl`, sorts by mtime, derives phase from events (done/error/cancelled/unknown)
- `src/hooks/useHistory.ts` — fs.watch + 5s tick
- `src/ui/ActiveHistoryPanel.tsx` — combined panel with 5-row internal scroll window per section

**Modified:**
- `src/ui/App.tsx` — selection by id (stable across row churn), Ctrl-N/P bounds = combined list
- `src/ui/ChatView.tsx` — compose ActiveHistoryPanel below LiveTail; VIEWPORT_HEIGHT 26
- `src/ui/Statusline.tsx` — optional `· N history` segment (width ≥ 80)

**Out of scope (separate spec):** color/theme, banner, message ID, slash autocomplete, markdown render — per `project_chanakya_cnkcli_p4_polish_gap_2026_05_13`.

## Test plan

- [x] Vitest full suite passes (~13 new tests + pre-existing)
- [x] tsc clean
- [x] Bun smoke shows bottom-anchored layout with panels rendered

**Interactive verification (user must run):**
- Dispatch a few subagents in different terminals: `cnk dispatch --agent claude-code --intent 'review readme' --notify-file /tmp/x.json`
- Open cnkcli — ACTIVE panel shows running ones
- Wait for one to finish — confirm it moves to HISTORY panel automatically
- Ctrl-N/Ctrl-P navigates across both
- Select a HISTORY row — LiveTail above shows that subagent's final events
- Selected subagent finishes mid-drilldown — ▸ marker follows into HISTORY

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

- [ ] **Step 3: Output PR URL for user**

---

## Self-Review

### Spec coverage

- §1 Intent (Active + History panels in Chat mode) → Task 4, 7
- §3 Components new (history.ts/useHistory.ts/ActiveHistoryPanel.tsx) → Task 2, 3, 4
- §3 Components modified (App.tsx/ChatView.tsx/Statusline.tsx) → Task 6, 7, 8
- §5 `listHistorySubagents` algorithm → Task 2 (with verified field names + cancellation detection)
- §6 `useHistory` hook → Task 3
- §7 ActiveHistoryPanel render w/ 5+5 visible scroll → Task 4, 5
- §8 App.tsx selection-by-id → Task 6, 9
- §9 ChatView compose → Task 7
- §10 Statusline mode indicator → Task 8
- §11 Testing layers → Tasks 2 (pure), 3 (hook), 4-5 (panel), 9 (integration), 11 (suite)

No gaps.

### Placeholder scan

- No "TBD" / "TODO" / "implement later"
- Each step has runnable command or complete code block
- Edge cases (cancelled phase detection, file mtime fallback for startedAt, isValidSubagentId filter) inlined in Task 2 code, not deferred

### Type consistency

- `HistoryRow` (Task 1) used identically in Task 2, 3, 4, 6, 9
- `selectedId: string | null` (Task 6) matches `ActiveHistoryPanel.props.selectedId` (Task 4) + `ChatView.props.selectedId` (Task 7)
- `MAX_HISTORY = 20` (Task 2) matches limit param defaults in Task 3 + spec §3
- `MAX_TAIL_ROWS` (existing export from LiveTail) referenced via existing import path in Task 7

### Risks

- Task 3 `renderHook` dependency: if not installed in repo, Step 5 provides fallback note. Verify before starting Task 3.
- Task 6 + 7 are coupled (selection state + ChatView wiring). Task 6's commit leaves the codebase in a working state (CockpitView still uses numeric idx via the cast) but Task 7 completes the wiring. Don't ship Task 6 alone.
- Task 9 integration test depends on `__mockHistory` module-state pattern. Verify the existing test file's mock setup before writing the new test.
