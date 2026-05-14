# cnkcli — Claude Code Visual Clone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Re-skin cnkcli OpenTUI chassis (PR #420-#427) so screenshots side-by-side w/ live cnkcli read as same UX family as Claude Code — banner, tool-call bullets w/ `●` + `└` indent, thinking ticker, task list, agent footer w/ tokens, restyled status line. NOT a chat-client clone — cnkcli has no main reasoning agent layer (architectural difference owned in spec §2).

**Architecture:** Chassis evolution, not rebuild. New components mount above + within existing `<App>`. Daemon contract untouched. CockpitView untouched. All existing tests preserved.

**Tech Stack:** TypeScript · React 19 · @opentui/react · Bun · Vitest

**Spec:** `docs/superpowers/specs/2026-05-14-cnkcli-claude-code-visual-clone-design.md` (advisor-reviewed twice, commits `44fa55d`+`e457d32` on `feat/cnkcli-claude-code-visual-clone`).

**LOC budget:** target 1500, ceiling 2500. Current spec estimate: ~455 LOC src + ~250 LOC tests.

---

## File Structure

### New files (cnkcli/src)
- `ui/BannerHeader.tsx` (~80 LOC) — top-of-app banner with mascot, name, version, model row, cwd
- `ui/ToolCallGroup.tsx` (~60 LOC) — collated `●` tool_call + `└` indented tool_result rendering, w/ Skill special-case
- `ui/ThinkingTicker.tsx` (~50 LOC) — per-subagent thinking indicator with verb rotation
- `ui/TaskList.tsx` (~40 LOC) — static 4-phase progress tracker (init/tool/message/done)
- `ui/AgentChip.tsx` (~20 LOC) — bordered `@agent-name` chip above Composer

### New helper
- `render/phase.ts` adds exported `readAllUsageEvents(subagentId)` — reads FULL JSONL (NOT 32KB tail window) to avoid undercount on long-running subagents

### Modified files
- `render/types.ts` — `usage` event union member gets `inputTokens?, outputTokens?, cachedTokens?` fields
- `render/markdown.ts` — `header` + `numbered` MdNode types
- `hooks/useSubagents.ts` — `tokensIn/Out/Cached` accumulator on SubRow
- `ui/Statusline.tsx` — rewrite 1-row → 2-row matching screenshot footer
- `ui/HintLine.tsx` — keymap extended w/ `x` + `ctrl+x ctrl+k`
- `ui/ActiveHistoryPanel.tsx` — tokens column, `●/○` markers, optional tree-glyph mode
- `ui/LiveTail.tsx` — wire ToolCallGroup + ThinkingTicker + TaskList; render markdown header/numbered nodes
- `ui/App.tsx` — mount BannerHeader, AgentChip; wire `x` + `ctrl+x ctrl+k`; help-modal keymap text

### New tests
- `__tests__/BannerHeader.test.tsx`
- `__tests__/ToolCallGroup.test.tsx`
- `__tests__/ThinkingTicker.test.tsx`
- `__tests__/TaskList.test.tsx`
- `__tests__/AgentChip.test.tsx`

### Extended tests
- `__tests__/Statusline.test.tsx`
- `__tests__/HintLine.test.tsx`
- `__tests__/ActiveHistoryPanel.test.tsx`
- `__tests__/LiveTail.test.tsx`
- `__tests__/App.test.tsx`
- `__tests__/markdown.test.ts` (location: `packages/cnkcli/src/render/__tests__/`)
- `__tests__/useSubagents.test.ts` (location: `packages/cnkcli/src/hooks/__tests__/`)
- `__tests__/phase.test.ts` (extends existing render/phase tests)

---

## Conventions

- All test commands run from repo root: `bun --bun run vitest run packages/cnkcli/src/<path>/__tests__/<name>.test.tsx`
- Per memory rule [[reference_opentui_react_test_utils_recipe_2026_05_12]]: use `testRender(<C />, {width, height})` from `@opentui/react/testing`; assertions on `captureCharFrame()` output; key escape sequences need `act` + `mockInput.pressKeys()` wrappers
- Per memory rule [[feedback_parallel_vitest_contention_macos_2026_05_14]]: do NOT run cnkcli + cnk vitest concurrently; run serially with `bun --bun run vitest run` per package
- Per memory rule on opentui: `<text>` uses `fg` prop (NOT `color`); border = `border={true} borderStyle="single"`; component return type = `React.ReactNode` (NOT `React.ReactElement`)
- After each task: `git add` only the touched files (NEVER `git add -A`), commit with conventional-commit message

---

## Task 1: Extend `usage` AgentEvent type with token fields

**Files:**
- Modify: `packages/cnkcli/src/render/types.ts:19`
- Test: (covered by Task 3 hook accumulator test — type-level change has no behavior to test on its own)

- [ ] **Step 1: Edit `render/types.ts:19`**

Replace line 19 — current:
```ts
  | { type: 'usage' }
```

With:
```ts
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; cachedTokens?: number }
```

- [ ] **Step 2: Verify tsc clean**

Run: `cd packages/cnkcli && bun --bun run tsc --noEmit 2>&1 | tail -20`
Expected: no new errors. Existing usage-event consumers all use object-destructuring; new optional fields don't break.

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/src/render/types.ts
git commit -m "feat(cnkcli): extend usage AgentEvent w/ token fields

inputTokens/outputTokens/cachedTokens (optional) match what cnk
daemon already writes to JSONL across all 6 adapters
(claude/codex/opencode/gemini/antigravity/mock). Type-level
change; consumers added in subsequent tasks.

Refs: spec §4.11, advisor #2 B3"
```

---

## Task 2: Add `readAllUsageEvents` helper in `render/phase.ts`

**Files:**
- Modify: `packages/cnkcli/src/render/phase.ts`
- Test: `packages/cnkcli/src/render/__tests__/phase.test.ts`

**Why a separate file-read fn:** Per memory rule [[project_chanakya_cnkcli_chat_active_history_2026_05_13]], `tailEvents()` uses a 32KB tail window which silently misses early events on long-running JSONLs. Token accumulator MUST see all `usage` events to avoid undercount. Usage events are small (<1KB each) so full-file read is cheap.

- [ ] **Step 1: Write the failing test**

Append to `packages/cnkcli/src/render/__tests__/phase.test.ts` (file already exists from prior PRs):

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAllUsageEvents } from '../phase.js'

describe('readAllUsageEvents', () => {
  let tmp: string
  let origHome: string | undefined

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cnkcli-phase-test-'))
    origHome = process.env.HOME
    process.env.HOME = tmp
    mkdirSync(join(tmp, '.cnk', 'events'), { recursive: true })
  })

  afterEach(() => {
    process.env.HOME = origHome
    rmSync(tmp, { recursive: true, force: true })
  })

  it('returns empty array when JSONL absent', () => {
    expect(readAllUsageEvents('00000000-0000-4000-8000-000000000001')).toEqual([])
  })

  it('returns only usage events from the JSONL', () => {
    const id = '00000000-0000-4000-8000-000000000002'
    const path = join(tmp, '.cnk', 'events', `${id}.jsonl`)
    const lines = [
      JSON.stringify({ type: 'agent_init_ok' }),
      JSON.stringify({ type: 'usage', inputTokens: 100, outputTokens: 50 }),
      JSON.stringify({ type: 'tool_call', name: 'Read', callId: 'a' }),
      JSON.stringify({ type: 'usage', inputTokens: 200, outputTokens: 75, cachedTokens: 10 }),
      JSON.stringify({ type: 'done', summary: 'ok' }),
    ].join('\n') + '\n'
    writeFileSync(path, lines)
    const usage = readAllUsageEvents(id)
    expect(usage).toEqual([
      { type: 'usage', inputTokens: 100, outputTokens: 50 },
      { type: 'usage', inputTokens: 200, outputTokens: 75, cachedTokens: 10 },
    ])
  })

  it('survives malformed JSONL lines (graceful skip)', () => {
    const id = '00000000-0000-4000-8000-000000000003'
    const path = join(tmp, '.cnk', 'events', `${id}.jsonl`)
    writeFileSync(path, [
      JSON.stringify({ type: 'usage', inputTokens: 10, outputTokens: 5 }),
      'this is not json',
      '',
      JSON.stringify({ type: 'usage', inputTokens: 20, outputTokens: 8 }),
    ].join('\n') + '\n')
    const usage = readAllUsageEvents(id)
    expect(usage).toHaveLength(2)
    expect(usage[0].inputTokens).toBe(10)
    expect(usage[1].inputTokens).toBe(20)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/render/__tests__/phase.test.ts -t readAllUsageEvents`
Expected: FAIL with "readAllUsageEvents is not a function" or similar import error.

- [ ] **Step 3: Implement `readAllUsageEvents` in `render/phase.ts`**

Add at end of `packages/cnkcli/src/render/phase.ts`:

```ts
import { readFileSync } from 'node:fs'
import { jsonlPath } from './paths.js'

/**
 * Read ALL events from a subagent's JSONL and return only `usage`-type events.
 *
 * Unlike `tailEvents()` (32KB tail window), this reads the full file. Used by
 * the token accumulator so totals are correct on long-running subagents whose
 * early usage events fall outside the 32KB tail window.
 *
 * Cost: O(file size). Acceptable because (a) usage events are small (<1KB),
 * (b) JSONL rarely exceeds a few MB, (c) accumulator runs at most every 1s tick.
 * Gracefully skips malformed JSON lines.
 */
export function readAllUsageEvents(
  subagentId: string,
): Array<{ type: 'usage'; inputTokens?: number; outputTokens?: number; cachedTokens?: number }> {
  let raw: string
  try {
    raw = readFileSync(jsonlPath(subagentId), 'utf8')
  } catch {
    return []
  }
  const out: Array<{ type: 'usage'; inputTokens?: number; outputTokens?: number; cachedTokens?: number }> = []
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue
    try {
      const parsed = JSON.parse(line) as { type?: string; inputTokens?: number; outputTokens?: number; cachedTokens?: number }
      if (parsed.type === 'usage') {
        out.push({
          type: 'usage',
          inputTokens: parsed.inputTokens,
          outputTokens: parsed.outputTokens,
          cachedTokens: parsed.cachedTokens,
        })
      }
    } catch {
      // Malformed JSONL line — skip silently. Same policy as tailEvents.
    }
  }
  return out
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/render/__tests__/phase.test.ts`
Expected: all readAllUsageEvents tests PASS, all existing phase tests still PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/phase.ts packages/cnkcli/src/render/__tests__/phase.test.ts
git commit -m "feat(cnkcli): readAllUsageEvents — full-JSONL usage reader

Token accumulator must NOT use tailEvents() 32KB window
(undercount on long JSONLs per memory rule). Full-file read
is cheap since usage events are tiny. Malformed lines
gracefully skipped.

Refs: spec §4.12, advisor #2 B3"
```

---

## Task 3: Accumulate tokens in `useSubagents` hook

**Files:**
- Modify: `packages/cnkcli/src/hooks/useSubagents.ts`
- Test: `packages/cnkcli/src/hooks/__tests__/useSubagents.test.ts` (create if absent)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/hooks/__tests__/useSubagents.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSubagents } from '../useSubagents.js'

describe('loadSubagents — token accumulator', () => {
  let tmp: string
  let origHome: string | undefined

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cnkcli-hook-test-'))
    origHome = process.env.HOME
    process.env.HOME = tmp
    mkdirSync(join(tmp, '.cnk', 'events'), { recursive: true })
    mkdirSync(join(tmp, '.cnk', 'live'), { recursive: true })
  })

  afterEach(() => {
    process.env.HOME = origHome
    rmSync(tmp, { recursive: true, force: true })
  })

  it('accumulates tokens across usage events', () => {
    const id = '00000000-0000-4000-8000-000000000099'
    const pid = 99999
    writeFileSync(join(tmp, '.cnk', 'live', `${id}.json`), JSON.stringify({
      subagentId: id, pid, adapter: 'claude', startedAt: Date.now(),
    }))
    const jsonl = [
      JSON.stringify({ type: 'subagent_started', agent: 'claude', cwd: '/x' }),
      JSON.stringify({ type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 5 }),
      JSON.stringify({ type: 'usage', inputTokens: 200, outputTokens: 75 }),
    ].join('\n') + '\n'
    writeFileSync(join(tmp, '.cnk', 'events', `${id}.jsonl`), jsonl)

    const rows = loadSubagents(() => true, () => Date.now())
    expect(rows).toHaveLength(1)
    expect(rows[0].tokensIn).toBe(300)
    expect(rows[0].tokensOut).toBe(125)
    expect(rows[0].tokensCached).toBe(5)
  })

  it('defaults all token counts to 0 when no usage events', () => {
    const id = '00000000-0000-4000-8000-000000000098'
    const pid = 88888
    writeFileSync(join(tmp, '.cnk', 'live', `${id}.json`), JSON.stringify({
      subagentId: id, pid, adapter: 'claude', startedAt: Date.now(),
    }))
    writeFileSync(join(tmp, '.cnk', 'events', `${id}.jsonl`),
      JSON.stringify({ type: 'subagent_started', agent: 'claude', cwd: '/x' }) + '\n')
    const rows = loadSubagents(() => true, () => Date.now())
    expect(rows).toHaveLength(1)
    expect(rows[0].tokensIn).toBe(0)
    expect(rows[0].tokensOut).toBe(0)
    expect(rows[0].tokensCached).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/hooks/__tests__/useSubagents.test.ts`
Expected: FAIL — `rows[0].tokensIn` is undefined.

- [ ] **Step 3: Modify `hooks/useSubagents.ts`**

Edit the `SubRow` interface (line 9) and `loadSubagents` body (line 16-40):

```ts
import { useEffect, useState } from 'react'
import { watch, statSync } from 'node:fs'
import { listLiveSubagents, defaultIsAlive } from '../render/pids.js'
import { tailEvents, classifyPhase, lastEventTs, readAllUsageEvents } from '../render/phase.js'
import { jsonlDir, jsonlPath } from '../render/paths.js'
import { getIntent } from '../render/intent.js'
import type { Phase, SubagentPid } from '../render/types.js'

export interface SubRow extends SubagentPid {
  phase: Phase
  wallSec: number
  ageSec: number
  intent?: string
  tokensIn: number
  tokensOut: number
  tokensCached: number
}

export function loadSubagents(
  isAlive: (pid: number) => boolean,
  now: () => number,
): SubRow[] {
  const live = listLiveSubagents(isAlive)
  return live.map((r) => {
    const events = tailEvents(r.subagentId)
    const ts = lastEventTs(r.subagentId)
    const ageMs = ts !== null ? now() - Date.parse(ts) : 0
    let intent: string | undefined
    try {
      const mtimeMs = statSync(jsonlPath(r.subagentId)).mtimeMs
      intent = getIntent(r.subagentId, mtimeMs) ?? undefined
    } catch {
      intent = undefined
    }
    let tokensIn = 0, tokensOut = 0, tokensCached = 0
    for (const u of readAllUsageEvents(r.subagentId)) {
      tokensIn += u.inputTokens ?? 0
      tokensOut += u.outputTokens ?? 0
      tokensCached += u.cachedTokens ?? 0
    }
    return {
      ...r,
      phase: classifyPhase(events),
      wallSec: Math.max(0, Math.floor((now() - r.startedAt) / 1000)),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
      intent,
      tokensIn,
      tokensOut,
      tokensCached,
    }
  })
}

export function useSubagents(): SubRow[] {
  const [rows, setRows] = useState<SubRow[]>(() => loadSubagents(defaultIsAlive, Date.now))
  useEffect(() => {
    const refresh = (): void => setRows(loadSubagents(defaultIsAlive, Date.now))
    const tick = setInterval(refresh, 1000)
    let watcher: ReturnType<typeof watch> | null = null
    try {
      watcher = watch(jsonlDir(), { persistent: false }, refresh)
    } catch {
      /* dir absent */
    }
    return () => {
      clearInterval(tick)
      try {
        watcher?.close()
      } catch {
        /* ignore */
      }
    }
  }, [])
  return rows
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/hooks/__tests__/useSubagents.test.ts`
Expected: both new tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/hooks/useSubagents.ts packages/cnkcli/src/hooks/__tests__/useSubagents.test.ts
git commit -m "feat(cnkcli): accumulate per-subagent token counts on SubRow

Adds tokensIn/Out/Cached fields driven by readAllUsageEvents.
Consumed by ThinkingTicker + ActiveHistoryPanel in subsequent
tasks.

Refs: spec §4.12"
```

---

## Task 4: Extend markdown parser with `header` + `numbered` nodes

**Files:**
- Modify: `packages/cnkcli/src/render/markdown.ts`
- Test: extend `packages/cnkcli/src/render/__tests__/markdown.test.ts` (created in PR #426)

- [ ] **Step 1: Write the failing tests**

Append to `packages/cnkcli/src/render/__tests__/markdown.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { parseMarkdown } from '../markdown.js'

describe('parseMarkdown — header + numbered extensions', () => {
  it('parses # header into header node', () => {
    const nodes = parseMarkdown('# Hello')
    expect(nodes).toContainEqual({ type: 'header', content: 'Hello', level: 1 })
  })

  it('parses ## h2 into header node level 2', () => {
    const nodes = parseMarkdown('## Section')
    expect(nodes).toContainEqual({ type: 'header', content: 'Section', level: 2 })
  })

  it('parses 5. Disk Usage as numbered node', () => {
    const nodes = parseMarkdown('5. Disk Usage & Scaling')
    expect(nodes).toContainEqual({ type: 'numbered', content: 'Disk Usage & Scaling', number: '5' })
  })

  it('parses indented numbered list', () => {
    const nodes = parseMarkdown('  3. nested')
    expect(nodes).toContainEqual({ type: 'numbered', content: 'nested', number: '3' })
  })

  it('does NOT match 5.5 inches as numbered', () => {
    const nodes = parseMarkdown('5.5 inches')
    // Regex requires "\d+\. " (digit, dot, space). "5.5" has "5." then "5" not space.
    expect(nodes.find((n) => n.type === 'numbered')).toBeUndefined()
  })

  it('does NOT match plain text starting with # as header without space', () => {
    const nodes = parseMarkdown('#hashtag')
    expect(nodes.find((n) => n.type === 'header')).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun --bun run vitest run packages/cnkcli/src/render/__tests__/markdown.test.ts -t "header + numbered"`
Expected: FAIL — new node types don't exist.

- [ ] **Step 3: Modify `render/markdown.ts`**

Update MdNode type and `parseLines` function:

```ts
/**
 * Lightweight markdown parser for cnkcli assistant message rendering.
 * No external dependencies. Handles bold, italic, inline code, fenced
 * code blocks, bullet lists, numbered lists, and headers.
 */

export interface MdNode {
  type: 'text' | 'bold' | 'italic' | 'code' | 'codeblock' | 'bullet' | 'header' | 'numbered'
  content: string
  level?: number    // for header: 1=h1, 2=h2, ...
  number?: string   // for numbered: the literal digit prefix
}

function parseInline(line: string): MdNode[] {
  const nodes: MdNode[] = []
  const pattern = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(line)) !== null) {
    const [full, , boldContent, italicContent, codeContent] = match
    const start = match.index
    if (start > lastIndex) {
      nodes.push({ type: 'text', content: line.slice(lastIndex, start) })
    }
    if (boldContent !== undefined) {
      nodes.push({ type: 'bold', content: boldContent })
    } else if (italicContent !== undefined) {
      nodes.push({ type: 'italic', content: italicContent })
    } else if (codeContent !== undefined) {
      nodes.push({ type: 'code', content: codeContent })
    } else {
      nodes.push({ type: 'text', content: full })
    }
    lastIndex = start + full.length
  }
  if (lastIndex < line.length) {
    nodes.push({ type: 'text', content: line.slice(lastIndex) })
  }
  return nodes.length > 0 ? nodes : [{ type: 'text', content: line }]
}

export function parseMarkdown(input: string): MdNode[] {
  if (!input || input.trim().length === 0) {
    return [{ type: 'text', content: input }]
  }
  const nodes: MdNode[] = []
  const fencePattern = /```[^\n]*\n([\s\S]*?)```/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = fencePattern.exec(input)) !== null) {
    const [full, codeContent] = match
    const start = match.index
    if (start > lastIndex) {
      nodes.push(...parseLines(input.slice(lastIndex, start)))
    }
    nodes.push({ type: 'codeblock', content: codeContent.replace(/\n$/, '') })
    lastIndex = start + full.length
  }
  if (lastIndex < input.length) {
    nodes.push(...parseLines(input.slice(lastIndex)))
  }
  return nodes.length > 0 ? nodes : [{ type: 'text', content: input }]
}

function parseLines(text: string): MdNode[] {
  const nodes: MdNode[] = []
  const lines = text.split('\n')
  for (const line of lines) {
    if (line.trim().length === 0) {
      if (line.length > 0) {
        nodes.push({ type: 'text', content: line })
      }
      continue
    }
    // Header: ^#+ <space> rest
    const headerMatch = /^(#+)\s+(.+)$/.exec(line)
    if (headerMatch) {
      nodes.push({ type: 'header', content: headerMatch[2], level: headerMatch[1].length })
      continue
    }
    // Numbered list: ^<indent>?<digits>. <space> rest
    const numberedMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(line)
    if (numberedMatch) {
      nodes.push({ type: 'numbered', content: numberedMatch[3], number: numberedMatch[2] })
      continue
    }
    // Bullet: ^<indent>?[-*] <space> rest
    const bulletMatch = /^(\s*[-*])\s+(.+)$/.exec(line)
    if (bulletMatch) {
      nodes.push({ type: 'bullet', content: bulletMatch[2] })
      continue
    }
    const inlineNodes = parseInline(line)
    nodes.push(...inlineNodes)
  }
  return nodes
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/render/__tests__/markdown.test.ts`
Expected: all new + existing markdown tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/markdown.ts packages/cnkcli/src/render/__tests__/markdown.test.ts
git commit -m "feat(cnkcli): markdown header + numbered MdNode types

Detects # H1 / ## H2 / etc. headers and 'N. text' numbered
lists (with indent tolerance). Negative cases verified:
'5.5 inches' is NOT a numbered list; '#hashtag' is NOT a
header.

Refs: spec §4.10, advisor #2 N2"
```

---

## Task 5: New `BannerHeader.tsx`

**Files:**
- Create: `packages/cnkcli/src/ui/BannerHeader.tsx`
- Create test: `packages/cnkcli/src/ui/__tests__/BannerHeader.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/ui/__tests__/BannerHeader.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { BannerHeader } from '../BannerHeader.js'

describe('BannerHeader', () => {
  it('renders cnkcli name + version + cwd at 120 cols', async () => {
    const { captureCharFrame } = await testRender(
      <BannerHeader version="1.2.3" bunVersion="1.3.0" adapters={['claude','codex']} cwd="/Users/me/proj" />,
      { width: 120, height: 24 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli')
    expect(frame).toContain('v1.2.3')
    expect(frame).toContain('bun 1.3.0')
    expect(frame).toContain('claude')
    expect(frame).toContain('/Users/me/proj')
  })

  it('collapses to 1 row at narrow width <80', async () => {
    const { captureCharFrame } = await testRender(
      <BannerHeader version="1.2.3" bunVersion="1.3.0" adapters={['claude']} cwd="/x" />,
      { width: 60, height: 10 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli v1.2.3')
    // Mascot omitted in narrow mode
    const lines = frame.split('\n').filter((l) => l.trim().length > 0)
    expect(lines.length).toBeLessThanOrEqual(3)  // single banner row + maybe spacing
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/BannerHeader.test.tsx`
Expected: FAIL — cannot import BannerHeader.

- [ ] **Step 3: Create `ui/BannerHeader.tsx`**

```tsx
import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme } from './theme.js'

const MASCOT = [
  '   .--.   ',
  '  /    \\  ',
  ' | C N K |',
  '  \\____/  ',
]

export interface BannerHeaderProps {
  version: string
  bunVersion: string
  adapters: string[]
  cwd: string
}

function collapseHome(p: string): string {
  const home = process.env.HOME
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function BannerHeader({ version, bunVersion, adapters, cwd }: BannerHeaderProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  if (width < 80) {
    return (
      <box flexDirection="row">
        <text fg={theme.fg}>{`cnkcli v${version}`}</text>
      </box>
    )
  }
  return (
    <box flexDirection="row">
      <box flexDirection="column">
        {MASCOT.map((row, i) => (
          <text key={i} fg={theme.accent}>{row}</text>
        ))}
      </box>
      <box flexDirection="column" paddingLeft={2}>
        <text fg={theme.fg}>{`cnkcli`}<span fg={theme.dim}>{`  v${version}`}</span></text>
        <text fg={theme.dim}>{`bun ${bunVersion}`}<span fg={theme.info}>{`  · adapters: ${adapters.join(' ')}`}</span></text>
        <text fg={theme.accent}>{collapseHome(cwd)}</text>
      </box>
    </box>
  )
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/BannerHeader.test.tsx`
Expected: both tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/BannerHeader.tsx packages/cnkcli/src/ui/__tests__/BannerHeader.test.tsx
git commit -m "feat(cnkcli): BannerHeader — top-of-app brand row

Mascot + name + version + bun + adapters + cwd. Narrow-mode
collapse to 1 row at <80 cols. Theme-aware (NO_COLOR safe).

Refs: spec §4.1"
```

---

## Task 6: New `ToolCallGroup.tsx`

**Files:**
- Create: `packages/cnkcli/src/ui/ToolCallGroup.tsx`
- Create test: `packages/cnkcli/src/ui/__tests__/ToolCallGroup.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/ui/__tests__/ToolCallGroup.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { ToolCallGroup } from '../ToolCallGroup.js'
import type { AgentEvent } from '../../render/types.js'

describe('ToolCallGroup', () => {
  it('renders tool_call w/o result as ● name with no └ line', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'a1' },
    ]
    const { captureCharFrame } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('Read')
    expect(frame).not.toContain('└')
  })

  it('pairs tool_call + tool_result by callId as ● name + └ result', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'a1' },
      { type: 'tool_result', callId: 'a1' },
    ]
    const { captureCharFrame } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('Read')
    expect(frame).toContain('└')
  })

  it('renders Skill special-case in distinct style', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Skill', callId: 's1' },
      { type: 'tool_result', callId: 's1' },
    ]
    const { captureCharFrame } = await testRender(
      <ToolCallGroup events={events} />,
      { width: 80, height: 10 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('Skill')
    expect(frame).toContain('●')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ToolCallGroup.test.tsx`
Expected: FAIL — cannot import ToolCallGroup.

- [ ] **Step 3: Create `ui/ToolCallGroup.tsx`**

```tsx
import React from 'react'
import { theme } from './theme.js'
import type { AgentEvent } from '../render/types.js'

export interface ToolCallGroupProps {
  events: AgentEvent[]
}

interface Group {
  callId: string
  name: string
  isSkill: boolean
  hasResult: boolean
}

function buildGroups(events: AgentEvent[]): Group[] {
  const byId = new Map<string, Group>()
  const order: string[] = []
  for (const e of events) {
    if (e.type === 'tool_call') {
      const name = e.name ?? '?'
      if (!byId.has(e.callId)) {
        byId.set(e.callId, { callId: e.callId, name, isSkill: name === 'Skill', hasResult: false })
        order.push(e.callId)
      }
    } else if (e.type === 'tool_result') {
      const g = byId.get(e.callId)
      if (g) g.hasResult = true
    }
  }
  return order.map((id) => byId.get(id)!).filter((g) => g !== undefined)
}

export function ToolCallGroup({ events }: ToolCallGroupProps): React.ReactNode {
  const groups = buildGroups(events)
  if (groups.length === 0) return null
  return (
    <box flexDirection="column">
      {groups.map((g) => (
        <box key={g.callId} flexDirection="column">
          <text fg={g.isSkill ? theme.ok : theme.info}>{`● ${g.name}${g.isSkill ? '' : `(${g.callId.slice(0, 6)})`}`}</text>
          {g.hasResult ? (
            <text fg={theme.dim}>{`  └ ${g.isSkill ? 'Successfully loaded skill' : 'result'}`}</text>
          ) : null}
        </box>
      ))}
    </box>
  )
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ToolCallGroup.test.tsx`
Expected: all 3 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/ToolCallGroup.tsx packages/cnkcli/src/ui/__tests__/ToolCallGroup.test.tsx
git commit -m "feat(cnkcli): ToolCallGroup — claude-code-style ● tool + └ result

Collates tool_call + tool_result by callId. Skill special-cased
w/ theme.ok accent + 'Successfully loaded skill' result line.

Refs: spec §4.2"
```

---

## Task 7: New `ThinkingTicker.tsx`

**Files:**
- Create: `packages/cnkcli/src/ui/ThinkingTicker.tsx`
- Create test: `packages/cnkcli/src/ui/__tests__/ThinkingTicker.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/ui/__tests__/ThinkingTicker.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { ThinkingTicker } from '../ThinkingTicker.js'

describe('ThinkingTicker', () => {
  it('renders verb + wallSec + tokens for thinking phase', async () => {
    const { captureCharFrame } = await testRender(
      <ThinkingTicker subagentId="abc" phase="thinking" wallSec={9} tokensIn={300} tokensOut={61} />,
      { width: 80, height: 4 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('9s')
    expect(frame).toContain('0.4k')   // 300+61 = 361 → 0.4k
    expect(frame).toContain('thinking')
    // Verb is one of the cnkcli-original list
    expect(/Chanakyaing|Computing|Pondering|Reasoning|Cogitating/.test(frame)).toBe(true)
  })

  it('returns null when phase=done', async () => {
    const { captureCharFrame } = await testRender(
      // @ts-expect-error — testing fallback; phase='done' is not a Phase value
      <ThinkingTicker subagentId="abc" phase="done" wallSec={5} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    expect(captureCharFrame().trim()).toBe('')
  })

  it('verb stable across re-renders for same subagentId', async () => {
    const a = await testRender(
      <ThinkingTicker subagentId="stable-id" phase="tool" wallSec={1} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    const b = await testRender(
      <ThinkingTicker subagentId="stable-id" phase="tool" wallSec={2} tokensIn={0} tokensOut={0} />,
      { width: 80, height: 4 },
    )
    const verbA = /(Chanakyaing|Computing|Pondering|Reasoning|Cogitating)/.exec(a.captureCharFrame())?.[1]
    const verbB = /(Chanakyaing|Computing|Pondering|Reasoning|Cogitating)/.exec(b.captureCharFrame())?.[1]
    expect(verbA).toBeDefined()
    expect(verbA).toBe(verbB)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ThinkingTicker.test.tsx`
Expected: FAIL — cannot import ThinkingTicker.

- [ ] **Step 3: Create `ui/ThinkingTicker.tsx`**

```tsx
import React from 'react'
import { theme } from './theme.js'
import type { Phase } from '../render/types.js'

const VERBS = ['Chanakyaing', 'Computing', 'Pondering', 'Reasoning', 'Cogitating'] as const

export interface ThinkingTickerProps {
  subagentId: string
  phase: Phase | 'done' | 'error'
  wallSec: number
  tokensIn: number
  tokensOut: number
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0
  }
  return Math.abs(h)
}

export function ThinkingTicker({
  subagentId, phase, wallSec, tokensIn, tokensOut,
}: ThinkingTickerProps): React.ReactNode {
  if (phase !== 'init' && phase !== 'tool' && phase !== 'thinking') return null
  const verb = VERBS[hash(subagentId) % VERBS.length]
  const totalK = ((tokensIn + tokensOut) / 1000).toFixed(1)
  return (
    <text fg={theme.accent}>
      {`${verb}… `}<span fg={theme.dim}>{`(${wallSec}s · ↓${totalK}k tokens · ${phase})`}</span>
    </text>
  )
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ThinkingTicker.test.tsx`
Expected: all 3 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/ThinkingTicker.tsx packages/cnkcli/src/ui/__tests__/ThinkingTicker.test.tsx
git commit -m "feat(cnkcli): ThinkingTicker — per-subagent thinking indicator

cnkcli-original verb list (NOT Anthropic-brand 'Tomfoolering').
Verb stable per subagentId via hash. Hides on terminal phase.

Refs: spec §4.3, advisor #2 B2"
```

---

## Task 8: New `TaskList.tsx`

**Files:**
- Create: `packages/cnkcli/src/ui/TaskList.tsx`
- Create test: `packages/cnkcli/src/ui/__tests__/TaskList.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/ui/__tests__/TaskList.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { TaskList } from '../TaskList.js'

describe('TaskList', () => {
  it('init phase marks ■ init, □ for tool/message/done', async () => {
    const { captureCharFrame } = await testRender(
      <TaskList phase="init" />,
      { width: 60, height: 6 },
    )
    const frame = captureCharFrame()
    expect(frame).toMatch(/■\s+init/)
    expect(frame).toMatch(/□\s+tool/)
    expect(frame).toMatch(/□\s+message/)
    expect(frame).toMatch(/□\s+done/)
  })

  it('thinking phase shows init as ✓ and tool as ■', async () => {
    const { captureCharFrame } = await testRender(
      <TaskList phase="thinking" />,
      { width: 60, height: 6 },
    )
    const frame = captureCharFrame()
    expect(frame).toMatch(/✓\s+init/)
    expect(frame).toMatch(/■\s+tool/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/TaskList.test.tsx`
Expected: FAIL — cannot import TaskList.

- [ ] **Step 3: Create `ui/TaskList.tsx`**

```tsx
import React from 'react'
import { theme } from './theme.js'
import type { Phase } from '../render/types.js'

const PHASES = ['init', 'tool', 'message', 'done'] as const
type PhaseName = typeof PHASES[number]

export interface TaskListProps {
  phase: Phase | 'done' | 'error'
}

function phaseToIdx(p: TaskListProps['phase']): number {
  // Phase from render/types.ts = 'init' | 'tool' | 'thinking'
  // Map 'thinking' to 'tool' index (both mean working). 'done' → idx 3. 'error' → -1 (no current).
  if (p === 'init') return 0
  if (p === 'tool' || p === 'thinking') return 1
  if (p === 'done') return 3
  return -1
}

export function TaskList({ phase }: TaskListProps): React.ReactNode {
  const idx = phaseToIdx(phase)
  return (
    <box flexDirection="column">
      {PHASES.map((p, i) => {
        let marker: string
        let fg: string | undefined
        if (i < idx) { marker = '✓'; fg = theme.ok }
        else if (i === idx) { marker = '■'; fg = theme.accent }
        else { marker = '□'; fg = theme.dim }
        return <text key={p as PhaseName} fg={fg}>{`${marker} ${p}`}</text>
      })}
    </box>
  )
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/TaskList.test.tsx`
Expected: both tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/TaskList.tsx packages/cnkcli/src/ui/__tests__/TaskList.test.tsx
git commit -m "feat(cnkcli): TaskList — static 4-phase progress tracker

Maps subagent phase → ✓/■/□ for init/tool/message/done. cnk
daemon does not emit task-create events; this is a substitution
(spec §1 row 11 ⊜).

Refs: spec §4.4"
```

---

## Task 9: New `AgentChip.tsx`

**Files:**
- Create: `packages/cnkcli/src/ui/AgentChip.tsx`
- Create test: `packages/cnkcli/src/ui/__tests__/AgentChip.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/src/ui/__tests__/AgentChip.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { AgentChip } from '../AgentChip.js'

describe('AgentChip', () => {
  it('renders @name when activeAgent set', async () => {
    const { captureCharFrame } = await testRender(
      <AgentChip activeAgent="claude-code" />,
      { width: 40, height: 4 },
    )
    expect(captureCharFrame()).toContain('@claude-code')
  })

  it('renders nothing when activeAgent is null', async () => {
    const { captureCharFrame } = await testRender(
      <AgentChip activeAgent={null} />,
      { width: 40, height: 4 },
    )
    expect(captureCharFrame().trim()).toBe('')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/AgentChip.test.tsx`
Expected: FAIL — cannot import AgentChip.

- [ ] **Step 3: Create `ui/AgentChip.tsx`**

```tsx
import React from 'react'
import { theme } from './theme.js'

export interface AgentChipProps {
  activeAgent: string | null
}

export function AgentChip({ activeAgent }: AgentChipProps): React.ReactNode {
  if (activeAgent === null) return null
  return (
    <box flexDirection="row">
      <text fg={theme.accent}>{`@${activeAgent}`}</text>
    </box>
  )
}
```

- [ ] **Step 4: Run test, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/AgentChip.test.tsx`
Expected: both tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/AgentChip.tsx packages/cnkcli/src/ui/__tests__/AgentChip.test.tsx
git commit -m "feat(cnkcli): AgentChip — bordered @name above Composer

Replaces in-line [agent] prefix in Composer. Hidden when no
active agent.

Refs: spec §4.5"
```

---

## Task 10: Rewrite `Statusline.tsx` to 2-row claude-code-style footer

**Files:**
- Modify: `packages/cnkcli/src/ui/Statusline.tsx`
- Modify test: `packages/cnkcli/src/ui/__tests__/Statusline.test.tsx`

- [ ] **Step 1: Read existing Statusline test**

Run: `cat packages/cnkcli/src/ui/__tests__/Statusline.test.tsx | head -50` to refresh on existing assertions; existing tests must keep passing structurally (allow text changes).

- [ ] **Step 2: Add new test for 2-row format**

Append to `packages/cnkcli/src/ui/__tests__/Statusline.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { Statusline } from '../Statusline.js'

describe('Statusline — 2-row claude-code-style', () => {
  it('renders cwd, branch, daemon, uptime in row 1; active count in row 2', async () => {
    const { captureCharFrame } = await testRender(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
        mode="chat"
        historyCount={3}
        bunVersion="1.3.0"
        branch="main"
        uptimeSec={42}
      />,
      { width: 120, height: 6 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('git:(main)')
    expect(frame).toContain('bun 1.3.0')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('daemon')
    expect(frame).toContain('uptime')
    expect(frame).toContain('42s')
    expect(frame).toContain('3 history')
    expect(frame).toContain('[chat]')
  })

  it('shows branch ? when branch prop is null', async () => {
    const { captureCharFrame } = await testRender(
      <Statusline
        rows={[]} selected={null} daemonOk={true} activeAgent={null} mode="chat"
        historyCount={0} bunVersion="1.3.0" branch={null} uptimeSec={0}
      />,
      { width: 120, height: 6 },
    )
    expect(captureCharFrame()).toContain('git:(?)')
  })
})
```

- [ ] **Step 3: Run test, expect fail**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/Statusline.test.tsx -t "2-row"`
Expected: FAIL — props don't exist on Statusline.

- [ ] **Step 4: Rewrite `ui/Statusline.tsx`**

```tsx
import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { Mode } from '../state/mode.js'
import { humanizeSeconds } from '../render/time.js'
import { theme } from './theme.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: string | null
  mode: Mode
  historyCount?: number
  bunVersion?: string
  branch?: string | null
  uptimeSec?: number
}

function collapseHome(p: string): string {
  const home = process.env.HOME
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function Statusline({
  rows, selected, daemonOk, activeAgent, mode,
  historyCount = 0, bunVersion = 'unknown', branch = null, uptimeSec = 0,
}: StatuslineProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const totalWall = rows.reduce((sum, r) => sum + r.wallSec, 0)
  const daemonGlyph = daemonOk ? '✓' : '✗'
  const activeLabel = activeAgent ?? '∅'
  const intent = selected?.intent ?? '∅'
  const adapter = selected?.adapter ?? '∅'
  const cwd = collapseHome(process.cwd())
  const branchLabel = branch ?? '?'

  return (
    <box flexDirection="column">
      <box flexDirection="row" width={width}>
        <text fg={theme.accent}>{`→ ${cwd}`}</text>
        <text fg={theme.dim}>{` git:(${branchLabel})`}</text>
        <text fg={theme.dim}>{` | bun ${bunVersion} · `}</text>
        <text fg={theme.fg}>{activeLabel}</text>
        <text fg={theme.dim}>{` | ${intent} | ${adapter} | daemon`}</text>
        <text fg={daemonOk ? theme.ok : theme.err}>{daemonGlyph}</text>
        <text fg={theme.dim}>{` · uptime ${uptimeSec}s`}</text>
      </box>
      <box flexDirection="row" width={width}>
        <text fg={daemonOk ? theme.ok : theme.err}>{`daemon ${daemonGlyph}`}</text>
        <text fg={theme.fg}>{` · ${rows.length} active`}</text>
        {historyCount > 0 ? <text fg={theme.dim}>{` · ${historyCount} history`}</text> : null}
        <text fg={theme.dim}>{` · Σ ${humanizeSeconds(totalWall)}`}</text>
        <text fg={theme.accent}>{` · [${mode}]`}</text>
      </box>
      {selected ? (
        <text>
          {selected.subagentId.slice(0, 4)} · {selected.adapter} ·{' '}
          {PHASE_GLYPH[selected.phase]} · {humanizeSeconds(selected.wallSec)}
        </text>
      ) : null}
    </box>
  )
}
```

- [ ] **Step 5: Run all Statusline tests**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/Statusline.test.tsx`
Expected: all PASS (new + existing).

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/Statusline.tsx packages/cnkcli/src/ui/__tests__/Statusline.test.tsx
git commit -m "feat(cnkcli): Statusline — rewrite to 2-row claude-code-style

Row 1: → cwd git:(branch) | bun X.Y · agent | intent | adapter
       | daemon ✓ · uptime Ts
Row 2: daemon ✓ · N active · M history · Σ wall · [mode]

bunVersion + branch + uptimeSec wired from App.tsx in T13.

Refs: spec §4.6, advisor #2 N5"
```

---

## Task 11: Extend `HintLine.tsx` w/ `x` + `ctrl+x ctrl+k` keymap

**Files:**
- Modify: `packages/cnkcli/src/ui/HintLine.tsx`
- Modify test: `packages/cnkcli/src/ui/__tests__/HintLine.test.tsx`

- [ ] **Step 1: Add test**

Append to `packages/cnkcli/src/ui/__tests__/HintLine.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { HintLine } from '../HintLine.js'

describe('HintLine — extended keymap', () => {
  it('panel focus shows x cancel + ctrl+x ctrl+k cancel-all', async () => {
    const { captureCharFrame } = await testRender(
      <HintLine focus="panel" panelFocus="active" />,
      { width: 120, height: 4 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('x')
    expect(frame).toContain('ctrl+x ctrl+k')
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/HintLine.test.tsx -t "extended"`
Expected: FAIL — keymap text doesn't include `ctrl+x ctrl+k`.

- [ ] **Step 3: Modify `ui/HintLine.tsx`**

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
    : '↑↓ nav · ←→ panel · Enter detail · x cancel · ctrl+x ctrl+k cancel-all · Esc back'
  return (
    <box flexDirection="column">
      <text fg={theme.dim}>{text}</text>
    </box>
  )
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/HintLine.test.tsx`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/HintLine.tsx packages/cnkcli/src/ui/__tests__/HintLine.test.tsx
git commit -m "feat(cnkcli): HintLine — x cancel + ctrl+x ctrl+k cancel-all

Hint text only. Key wiring lands in T13 via App.tsx.

Refs: spec §4.7"
```

---

## Task 12: Extend `ActiveHistoryPanel.tsx` — tokens column + `●/○` markers + tree-glyph

**Files:**
- Modify: `packages/cnkcli/src/ui/ActiveHistoryPanel.tsx`
- Modify test: `packages/cnkcli/src/ui/__tests__/ActiveHistoryPanel.test.tsx`

- [ ] **Step 1: Add test**

Append to `packages/cnkcli/src/ui/__tests__/ActiveHistoryPanel.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { ActiveHistoryPanel } from '../ActiveHistoryPanel.js'

describe('ActiveHistoryPanel — extensions', () => {
  it('selected row shows ● bullet, unselected ○', async () => {
    const { captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'a-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 500, tokensOut: 200, tokensCached: 0 },
          { subagentId: 'a-2', adapter: 'codex',  phase: 'tool', intent: 'bar', wallSec: 5, ageSec: 0, pid: 2, startedAt: 0, tokensIn: 1000, tokensOut: 300, tokensCached: 0 },
        ]}
        history={[]}
        selectedId="a-1"
      />,
      { width: 120, height: 16 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('○')
  })

  it('renders tokens column for active row', async () => {
    const { captureCharFrame } = await testRender(
      <ActiveHistoryPanel
        active={[
          { subagentId: 'x-1', adapter: 'claude', phase: 'tool', intent: 'foo', wallSec: 3, ageSec: 0, pid: 1, startedAt: 0, tokensIn: 1500, tokensOut: 800, tokensCached: 0 },
        ]}
        history={[]}
        selectedId="x-1"
      />,
      { width: 120, height: 16 },
    )
    const frame = captureCharFrame()
    expect(frame).toMatch(/↓\s?2\.3k/)  // 1500+800 = 2300 → 2.3k
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ActiveHistoryPanel.test.tsx -t "extensions"`
Expected: FAIL — markers + tokens absent.

- [ ] **Step 3: Modify `ui/ActiveHistoryPanel.tsx`**

Replace the render-row body (existing line 73-86) to use `●/○` + add tokens column. Diff illustrated by full rewrite of the file:

```tsx
import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme, phaseColor } from './theme.js'
import type { PanelFocus } from './HintLine.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/types.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedId: string | null
  panelFocus?: PanelFocus | null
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

function fmtTokens(n: number): string {
  return `↓${(n / 1000).toFixed(1)}k`
}

function computeWindowStart<T extends { subagentId: string }>(
  list: T[], selectedId: string | null, visible: number,
): number {
  if (!selectedId || list.length <= visible) return 0
  const idx = list.findIndex((x) => x.subagentId === selectedId)
  if (idx < 0) return 0
  const half = Math.floor(visible / 2)
  return Math.max(0, Math.min(list.length - visible, idx - half))
}

export function ActiveHistoryPanel({
  active, history, selectedId, panelFocus = null,
}: ActiveHistoryPanelProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const showIntent = width >= 100

  if (active.length === 0 && history.length === 0) {
    return (
      <box flexDirection="column">
        <text fg={theme.dim}>── no subagents — dispatch one to begin ──</text>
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
      <text fg={activeHeaderColor}>{`── ACTIVE (${active.length}) ${'─'.repeat(40)}`}</text>
      {active.length === 0 ? (
        <text fg={theme.dim}>  (none running)</text>
      ) : (
        activeWindow.map((r) => {
          const isSel = r.subagentId === selectedId
          const marker = isSel ? '●' : '○'
          const tokens = r.tokensIn + r.tokensOut
          return (
            <box key={r.subagentId} flexDirection="row">
              <text fg={isSel ? theme.accent : theme.dim}>{`${marker} `}</text>
              <text fg={theme.fg}>{`${fmt(r.adapter, 14)}  `}</text>
              <text fg={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>
              {showIntent ? <text fg={theme.fg}>{`  ${fmt(r.intent ?? '?', 30)}`}</text> : null}
              <text fg={theme.dim}>{`  ${r.wallSec}s`}</text>
              <text fg={theme.dim}>{`  ${fmtTokens(tokens)}`}</text>
            </box>
          )
        })
      )}
      <text fg={histHeaderColor}>{`── HISTORY (${history.length}) ${'─'.repeat(40)}`}</text>
      {history.length === 0 ? (
        <text fg={theme.dim}>  (no finished subagents)</text>
      ) : (
        histWindow.map((r) => {
          const isSel = r.subagentId === selectedId
          const marker = isSel ? '●' : '○'
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.max(0, Math.floor(ageMs / 1000)))
          return (
            <box key={r.subagentId} flexDirection="row">
              <text fg={isSel ? theme.accent : theme.dim}>{`${marker} `}</text>
              <text fg={theme.fg}>{`${fmt(r.adapter, 14)}  `}</text>
              <text fg={phaseColor(r.phase)}>{fmt(r.phase, 10)}</text>
              {showIntent ? <text fg={theme.fg}>{`  ${fmt(r.intent ?? '?', 30)}`}</text> : null}
              <text fg={theme.dim}>{`  ${age} ago`}</text>
            </box>
          )
        })
      )}
    </box>
  )
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/ActiveHistoryPanel.test.tsx`
Expected: all PASS (new + existing).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/ActiveHistoryPanel.tsx packages/cnkcli/src/ui/__tests__/ActiveHistoryPanel.test.tsx
git commit -m "feat(cnkcli): ActiveHistoryPanel — ●/○ markers + tokens column

Selected row = ● in theme.accent; unselected = ○ in theme.dim.
New ↓N.Nk tokens column right of wallSec.

Refs: spec §4.8"
```

---

## Task 13: Wire ToolCallGroup + ThinkingTicker + TaskList + header/numbered markdown into `LiveTail.tsx`

**Files:**
- Modify: `packages/cnkcli/src/ui/LiveTail.tsx`
- Modify test: `packages/cnkcli/src/ui/__tests__/LiveTail.test.tsx`

- [ ] **Step 1: Add test for new behavior**

Append to `packages/cnkcli/src/ui/__tests__/LiveTail.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { LiveTail } from '../LiveTail.js'
import type { AgentEvent } from '../../render/types.js'

describe('LiveTail — claude-code-style rendering', () => {
  it('renders tool_call + tool_result as ● + └ via ToolCallGroup', async () => {
    const events: AgentEvent[] = [
      { type: 'tool_call', name: 'Read', callId: 'r-1' },
      { type: 'tool_result', callId: 'r-1' },
    ]
    const { captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('●')
    expect(frame).toContain('└')
    expect(frame).toContain('Read')
  })

  it('renders markdown header in message', async () => {
    const events: AgentEvent[] = [
      { type: 'message', text: '# Section Title' },
    ]
    const { captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    expect(captureCharFrame()).toContain('Section Title')
  })

  it('renders numbered list item in message', async () => {
    const events: AgentEvent[] = [
      { type: 'message', text: '1. First\n2. Second' },
    ]
    const { captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="abc" />,
      { width: 80, height: 14 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('First')
    expect(frame).toContain('Second')
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/LiveTail.test.tsx -t "claude-code-style"`
Expected: FAIL — ToolCallGroup not yet wired; markdown header/numbered not yet rendered.

- [ ] **Step 3: Modify `ui/LiveTail.tsx`**

```tsx
import React from 'react'
import type { AgentEvent } from '../render/types.js'
import { parseMarkdown, type MdNode } from '../render/markdown.js'
import { theme } from './theme.js'
import { ToolCallGroup } from './ToolCallGroup.js'

export const MAX_TAIL_ROWS = 10

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

function renderMdNode(node: MdNode, key: number): React.ReactNode {
  switch (node.type) {
    case 'text':
      return <span key={key} fg={theme.fg}>{node.content}</span>
    case 'bold':
      return <b key={key} fg={theme.fg}>{node.content}</b>
    case 'italic':
      return <i key={key} fg={theme.dim}>{node.content}</i>
    case 'code':
      return <span key={key} fg={theme.info} bg={theme.muted}>{node.content}</span>
    case 'codeblock':
      return (
        <box key={key} border={true} borderStyle="single" backgroundColor={theme.muted} padding={1}>
          <text fg={theme.info}>{node.content}</text>
        </box>
      )
    case 'bullet':
      return <text key={key} fg={theme.fg}>{`  • ${node.content}`}</text>
    case 'header':
      return <text key={key} fg={theme.accent}><b>{node.content}</b></text>
    case 'numbered':
      return <text key={key} fg={theme.fg}>{`  ${node.number}. ${node.content}`}</text>
    default:
      return null
  }
}

function renderMessage(text: string, key: number): React.ReactNode {
  const nodes = parseMarkdown(text ?? '')
  const rows: React.ReactNode[] = []
  let inlineRun: React.ReactNode[] = []
  let inlineKey = 0
  function flushInline(): void {
    if (inlineRun.length > 0) {
      rows.push(<text key={`inline-${inlineKey++}`}>{inlineRun}</text>)
      inlineRun = []
    }
  }
  for (let j = 0; j < nodes.length; j++) {
    const node = nodes[j]
    if (node.type === 'codeblock' || node.type === 'bullet' || node.type === 'header' || node.type === 'numbered') {
      flushInline()
      rows.push(renderMdNode(node, j))
    } else {
      inlineRun.push(renderMdNode(node, j))
    }
  }
  flushInline()
  return (
    <box key={key} flexDirection="column">
      {rows}
    </box>
  )
}

function renderEvent(e: AgentEvent, i: number): React.ReactNode {
  switch (e.type) {
    case 'user_prompt':
      return (
        <box key={i} backgroundColor={theme.muted} padding={1}>
          <text fg={theme.fg}>{`> ${e.text}`}</text>
        </box>
      )
    case 'message':
      return renderMessage(e.text ?? '', i)
    case 'thought':
      return <text key={i} fg={theme.dim}>{`thought: ${(e.text ?? '').slice(0, 200)}`}</text>
    case 'subagent_started':
      return <text key={i} fg={theme.accent}>{`subagent_started agent=${e.agent} cwd=${e.cwd}`}</text>
    case 'agent_init_started':
      return <text key={i} fg={theme.dim}>agent_init_started</text>
    case 'agent_init_ok':
      return <text key={i} fg={theme.dim}>agent_init_ok</text>
    case 'agent_init_failed':
      return <text key={i} fg={theme.err}>{`agent_init_failed: ${e.reason ?? ''}`}</text>
    case 'usage':
      return <text key={i} fg={theme.dim}>usage</text>
    case 'done':
      return <text key={i} fg={theme.ok}>{`done: ${e.summary ?? ''}`.slice(0, 200)}</text>
    case 'error':
      return <text key={i} fg={theme.err}>{`error: ${e.message ?? ''}`.slice(0, 200)}</text>
    case 'tool_call':
    case 'tool_result':
      // Handled by ToolCallGroup block below — return null here
      return null
    default:
      return <text key={i}>{JSON.stringify(e).slice(0, 200)}</text>
  }
}

export function LiveTail({ events, subagentId }: LiveTailProps): React.ReactNode {
  if (subagentId === null) {
    return (
      <box flexDirection="column">
        <text>no subagents active — dispatch one to view its tail</text>
      </box>
    )
  }
  const tail = events.slice(-MAX_TAIL_ROWS)
  return (
    <box flexDirection="column">
      <ToolCallGroup events={tail} />
      {tail.map((e, i) => renderEvent(e, i))}
    </box>
  )
}
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/LiveTail.test.tsx`
Expected: all PASS (new + existing).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/LiveTail.tsx packages/cnkcli/src/ui/__tests__/LiveTail.test.tsx
git commit -m "feat(cnkcli): LiveTail wires ToolCallGroup + markdown header/numbered

tool_call + tool_result events handled exclusively by
ToolCallGroup (collated ● + └). renderEvent returns null for
those types. New header (accent + bold) + numbered (indented
with literal '\\d+. text') md node renderers.

Refs: spec §4.9, §4.10"
```

---

## Task 14: Wire BannerHeader + AgentChip + ThinkingTicker + TaskList in `App.tsx` + extend key handlers

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify test: `packages/cnkcli/src/ui/__tests__/App.test.tsx`

- [ ] **Step 1: Add integration test**

Append to `packages/cnkcli/src/ui/__tests__/App.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { testRender } from '@opentui/react/testing'
import { App } from '../App.js'
import type { DaemonClient } from '../../daemon/client.js'

vi.mock('../../hooks/useSubagents.js', () => ({
  useSubagents: () => [],
  loadSubagents: () => [],
}))
vi.mock('../../hooks/useTail.js', () => ({
  useTail: () => [],
}))
vi.mock('../../hooks/useHistory.js', () => ({
  useHistory: () => [],
}))

function fakeDaemon(): DaemonClient {
  return {
    dispatch: vi.fn(),
    cancel: vi.fn(),
    list: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaemonClient
}

describe('App — claude-code visual clone integration', () => {
  it('renders BannerHeader at top', async () => {
    const { captureCharFrame } = await testRender(
      <App daemon={fakeDaemon()} />,
      { width: 120, height: 40 },
    )
    const frame = captureCharFrame()
    expect(frame).toContain('cnkcli')
  })
})
```

- [ ] **Step 2: Run test, expect fail**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/App.test.tsx -t "claude-code visual clone"`
Expected: FAIL — BannerHeader not yet mounted.

- [ ] **Step 3: Modify `ui/App.tsx`**

Apply 5 changes at locations indicated below. Reference current App.tsx:1-323.

(a) Add imports at top (after existing imports, ~line 22):
```ts
import pkg from '../../package.json' with { type: 'json' }
import { BannerHeader } from './BannerHeader.js'
import { AgentChip } from './AgentChip.js'
import { ThinkingTicker } from './ThinkingTicker.js'
import { TaskList } from './TaskList.js'
import { execSync } from 'node:child_process'
```

(b) Adapter list constant (after imports, ~line 30):
```ts
const ADAPTERS = ['claude','codex','opencode','gemini','antigravity','mock']
```

(c) Inside `App` body (after existing useState calls ~line 91), add:
```ts
const [branch] = useState<string | null>(() => {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', { cwd: process.cwd() }).toString().trim()
  } catch {
    return null
  }
})
const [uptimeSec, setUptimeSec] = useState(0)
useEffect(() => {
  const t = setInterval(() => setUptimeSec(Math.floor(process.uptime())), 1000)
  return () => clearInterval(t)
}, [])
const [chordPending, setChordPending] = useState(false)
const chordTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
```

(d) Inside the keyboard handler `useKeyboard((key) => { ... })` — extend panel-focus branch (existing ~line 151-172) with `x` cancel + chord. Insert AFTER existing `if (key.name === 'return')` block (~line 171):

```ts
      // x → cancel selected
      if (key.sequence === 'x' && !key.ctrl) {
        void ctx.cancelSelected()
        return
      }
      // ctrl-x ctrl-k chord → cancel all live subagents
      if (key.ctrl && key.sequence === 'x') {
        setChordPending(true)
        if (chordTimerRef.current) clearTimeout(chordTimerRef.current)
        chordTimerRef.current = setTimeout(() => { setChordPending(false); chordTimerRef.current = null }, 1000)
        return
      }
      if (chordPending && key.ctrl && key.sequence === 'k') {
        if (chordTimerRef.current) { clearTimeout(chordTimerRef.current); chordTimerRef.current = null }
        setChordPending(false)
        void Promise.all(rows.map((r) => daemon.cancel(r.subagentId)))
          .then(() => ctx.log(`cancel-all dispatched (${rows.length})`))
          .catch(() => ctx.log('cancel-all error'))
        return
      }
```

(e) Modify return JSX (existing ~line 256-322) — wrap with BannerHeader at top, AgentChip above Composer, ThinkingTicker + TaskList inside ChatView area. Replace return body:

```tsx
  return (
    <box flexDirection="column" justifyContent="flex-end" width={width} height={height}>
      <BannerHeader
        version={pkg.version as string}
        bunVersion={process.versions.bun ?? 'node'}
        adapters={ADAPTERS}
        cwd={process.cwd()}
      />
      {selected && (selected.phase === 'init' || selected.phase === 'tool' || selected.phase === 'thinking') ? (
        <box flexDirection="column">
          <ThinkingTicker
            subagentId={selected.subagentId}
            phase={selected.phase}
            wallSec={selected.wallSec}
            tokensIn={selected.tokensIn}
            tokensOut={selected.tokensOut}
          />
          <TaskList phase={selected.phase} />
        </box>
      ) : null}
      {mode === 'chat' ? (
        <ChatView
          events={[...userPrompts, ...tail]}
          subagentId={effectiveSelectedId}
          active={rows}
          history={history}
          selectedId={effectiveSelectedId}
          focus={focus}
          panelFocus={panelFocus}
          modalSubagentId={modalSubagentId}
          modalScroll={modalScroll}
        />
      ) : (
        <CockpitView rows={rows} selectedIdx={effectiveIdx >= 0 && combined[effectiveIdx].kind === 'active' ? effectiveIdx : 0} events={[...userPrompts, ...tail]} />
      )}
      {log.length > 0 ? (
        <box flexDirection="column">
          {log.slice(-3).map((l, i) => (
            <text key={i}>{l}</text>
          ))}
        </box>
      ) : null}
      <Statusline
        rows={rows}
        selected={selected}
        daemonOk={true}
        activeAgent={activeAgent}
        mode={mode}
        historyCount={history.length}
        bunVersion={process.versions.bun ?? 'node'}
        branch={branch}
        uptimeSec={uptimeSec}
      />
      <AgentChip activeAgent={activeAgent} />
      <Composer
        activeAgent={activeAgent}
        onSubmit={onSubmit}
        history={promptHistory}
        disabled={modal !== null || focus !== 'composer'}
      />
      {modal === 'agent-picker' ? (
        <AgentPicker
          selected={activeAgent}
          onSelect={(name) => {
            ctx.setActiveAgent(name)
            setModal(null)
          }}
          onCancel={() => setModal(null)}
        />
      ) : null}
      {modal === 'help' ? (
        <box flexDirection="column" padding={1}>
          <text>cnkcli — keybinds</text>
          <text>  Tab               open AgentPicker</text>
          <text>  Esc               close AgentPicker (or this modal) / step focus back</text>
          <text>  Alt-1 / Alt-2     switch mode (chat / cockpit)</text>
          <text>  Ctrl-N / Ctrl-P   next / prev active subagent</text>
          <text>  x                 cancel selected (panel focus)</text>
          <text>  ctrl+x ctrl+k     cancel all live subagents (panel focus)</text>
          <text>  Enter             submit composer / open detail (panel focus)</text>
          <text>  Alt+Enter         newline in composer</text>
          <text>  ↑/↓ in prompt     cycle history</text>
          <text>  j/k               navigate in AgentPicker</text>
          <text> </text>
          <text>slash commands: /codingagent  /dispatch  /cancel  /help  /quit</text>
          <text> </text>
          <text>press q or Esc to close</text>
        </box>
      ) : null}
    </box>
  )
```

- [ ] **Step 4: Run tests, expect pass**

Run: `bun --bun run vitest run packages/cnkcli/src/ui/__tests__/App.test.tsx`
Expected: all PASS (new + existing).

- [ ] **Step 5: Run full cnkcli suite**

Run: `bun --bun run vitest run packages/cnkcli`
Expected: ALL PASS, count ≥ 206 (current main baseline). NO test deletions.

- [ ] **Step 6: tsc clean**

Run: `cd packages/cnkcli && bun --bun run tsc --noEmit 2>&1 | tail -20`
Expected: no new errors.

- [ ] **Step 7: Commit**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/src/ui/__tests__/App.test.tsx
git commit -m "feat(cnkcli): App mounts BannerHeader + AgentChip + ticker + tasklist

Top-of-app banner. AgentChip above Composer. ThinkingTicker +
TaskList shown when selected subagent in init/tool/thinking
phase. x key cancels selected; ctrl+x ctrl+k chord cancels all.
Help modal text updated.

Refs: spec §4 (all components wired)"
```

---

## Task 15: Build verification + PTY visual smoke + README/CHANGELOG

**Files:**
- Modify: `packages/cnkcli/README.md`
- Modify: `packages/cnkcli/CHANGELOG.md` (if present) or root `CHANGELOG.md`

- [ ] **Step 1: Build cnkcli**

Run: `cd packages/cnkcli && bun --bun run build 2>&1 | tail -20`
Expected: build succeeds, `dist/main.js` updated.

- [ ] **Step 2: Run full cnkcli test suite**

Run: `bun --bun run vitest run packages/cnkcli`
Expected: ALL PASS, count ≥ 206.

- [ ] **Step 3: Run full cnk test suite (sanity — cnk source untouched)**

Run: `bun --bun run vitest run packages/cnk`
Expected: PASSES same as main baseline (current main: 620 pass per memory).

- [ ] **Step 4: PTY smoke render at 120x40**

Run:
```bash
script -q /tmp/cnkcli-render.txt /bin/sh -c 'stty rows 40 cols 120; bun packages/cnkcli/dist/main.js </dev/null' || true
sleep 2
pkill -f "bun packages/cnkcli/dist/main.js" 2>/dev/null
cat /tmp/cnkcli-render.txt | head -40
```
Expected: `cnkcli` + version visible in top rows; statusline shows `→ <cwd> git:(branch) | bun ...` near bottom.

- [ ] **Step 5: Update README**

In `packages/cnkcli/README.md`, add or update UX section:

```markdown
## UX (Claude Code-style visual)

The TUI renders banner, agent chip, thinking ticker, and tool-call
bullets matching the Claude Code aesthetic while keeping cnkcli's
own multi-agent dispatch model.

- Banner: name + version + bun + adapters + cwd
- Subagent panel: `● selected / ○ others` with token counts
- Tool calls: `● tool_name` + `└ result`
- Thinking: `Pondering… (5s · ↓2.1k tokens · thinking)` per subagent
- Task list: 4-phase tracker (init / tool / message / done)
- Status line: cwd, git branch, bun version, active agent, daemon health, uptime
- Theme: Tokyo Night (NO_COLOR-aware)

Keybinds (in panel focus): ↑↓ nav · ←→ panel · Enter detail · x cancel · ctrl+x ctrl+k cancel-all · Esc back to composer.
```

- [ ] **Step 6: Update CHANGELOG**

Add entry to root `CHANGELOG.md`:

```markdown
## [Unreleased] — 2026-05-14

### Added (cnkcli)
- BannerHeader: claude-code-style top banner with mascot + name + version + bun + adapters + cwd
- ToolCallGroup: `●` tool_call + indented `└` tool_result rendering, with Skill special-case
- ThinkingTicker: per-subagent thinking indicator with verb rotation
- TaskList: static 4-phase progress tracker
- AgentChip: bordered `@agent-name` chip above composer
- Statusline 2-row format: `→ path git:(branch) | bun X.Y · agent | …` + activity row
- HintLine extended: `x` cancel + `ctrl+x ctrl+k` cancel-all
- ActiveHistoryPanel: `●/○` markers + tokens column
- Markdown: `# header` + `N. numbered` MdNode types

### Changed
- LiveTail: tool_call + tool_result now collated via ToolCallGroup (no longer flat text per event)
- Token accumulator: full-JSONL read via new `readAllUsageEvents` (avoids 32KB tail-window undercount)
```

- [ ] **Step 7: Commit docs**

```bash
git add packages/cnkcli/README.md CHANGELOG.md
git commit -m "docs(cnkcli): README + CHANGELOG for claude-code visual clone"
```

---

## Self-Review

After all 15 tasks complete, run this checklist against the spec §1 element-checklist:

| Spec row | Plan task | Status |
|---|---|---|
| 1 mascot | Task 5 (BannerHeader) | ✓ |
| 2 cnkcli name | Task 5 | ✓ |
| 3 version | Task 5 | ✓ |
| 4 model/bun/adapters | Task 5 + Task 10 (Statusline) | ✓ |
| 5 path | Task 5 + Task 10 | ✓ |
| 6 promo | dropped (§1 row 6) | ✗ ok |
| 7 user-msg block | shipped (PR #426) | ✓ |
| 8 tool-call bullet | Task 6 + Task 13 | ✓ |
| 9 Skill render | Task 6 special-case | ✓ |
| 10 thinking ticker | Task 7 + Task 14 | ✓ |
| 11 task list | Task 8 + Task 14 | ✓ |
| 12 agent tree | shipped (PR #422) + Task 12 (tokens, markers) | ✓ |
| 13 markdown numbered | Task 4 + Task 13 | ✓ |
| 14 per-event color | shipped (PR #426) | ✓ |
| 15 codeblock | shipped (PR #426) | ✓ |
| 16 statusline | Task 10 + Task 14 (branch+uptime wiring) | ✓ |
| 17 permissions line | Task 10 row 2 | ✓ |
| 18 tokens column | Task 12 | ✓ |
| 19 ●/○ markers | Task 12 | ✓ |
| 20 hint x + ctrl-x ctrl-k | Task 11 + Task 14 (key wiring) | ✓ |
| 21 agent chip | Task 9 + Task 14 | ✓ |
| 22 composer | shipped (PR #420) | ✓ |
| 23 session warning | dropped (§1 row 23) | ✗ ok |
| 24 verb rotation | Task 7 | ✓ |
| 25 numbered markdown | Task 4 + Task 13 | ✓ |

All 25 rows covered. Implementation order is dependency-safe: types → helpers → leaf components → composite components → integration.

LOC estimate: Task 1 (5) + Task 2 (50) + Task 3 (40) + Task 4 (80) + Task 5 (80) + Task 6 (60) + Task 7 (50) + Task 8 (40) + Task 9 (20) + Task 10 (90) + Task 11 (15) + Task 12 (60) + Task 13 (120) + Task 14 (80) + Task 15 (40) ≈ 830 LOC src + tests. Under 1500 target.

---

## Execution

**Plan complete and saved to `docs/superpowers/plans/2026-05-14-cnkcli-claude-code-visual-clone.md`.**

Under autonomous-run authorization (user verbatim: "use the advisor and get the spec and review it again. i want this to be completed automomous until we receive the expected result and clone of above screenshots i have shared all the skills and tools are at your disposal"), proceeding with:

**Execution mode:** Subagent-Driven (REQUIRED SUB-SKILL: superpowers:subagent-driven-development) — fresh subagent per task or batched dispatch where independent. Memory rule [[project_chanakya_cnkcli_focus_detail_modal_pr423_2026_05_13]] confirms batched-dispatch pattern for 2-3 independent file creations is preferred for speed.

Batching plan:
- **Batch A** (independent — no shared file edits): Task 1 (types.ts) → Task 2 (phase.ts) sequentially, then Task 3 (useSubagents.ts) waits on Task 2.
- **Batch B** (independent component creations, can parallelize): Task 4 (markdown.ts), Task 5 (BannerHeader), Task 6 (ToolCallGroup), Task 7 (ThinkingTicker), Task 8 (TaskList), Task 9 (AgentChip).
- **Batch C** (modify existing components, can parallelize since different files): Task 10 (Statusline), Task 11 (HintLine), Task 12 (ActiveHistoryPanel).
- **Batch D** (integration, serial — both touch shared files): Task 13 (LiveTail), then Task 14 (App.tsx).
- **Batch E** (docs + verification): Task 15.
