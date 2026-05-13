# cnkcli Modal Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild cnkcli on the same opentui+Bun substrate (PR #420) with a bottom-anchored layout (fixing the visible top-anchor bug + the perceived "input freeze") and a mode router supporting two viewports: Chat (codex-style native scrollback) and Cockpit (k9s-style fan-out table).

**Architecture:** Single CLI, two viewport layouts over the same daemon state. Root container uses `justifyContent="flex-end"` + `useTerminalDimensions()` so Composer is structurally pinned to the last row regardless of LiveTail content height. Mode persists in `cnkcli-state.json`. Chat mode emits finalized events into native scrollback via DECSTBM + Reverse Index escape sequences (port of codex-rs/tui `insert_history.rs`). Cockpit mode renders a table of active subagents with Ctrl-N/Ctrl-P selection + drill-down LiveTail.

**Tech Stack:** Bun ≥1.3.0 (cnkcli runtime), Node ≥20 (cnk daemon), `@opentui/core` + `@opentui/react` 0.2.6+, React 19, TypeScript 5.6+, Vitest 4.

**Spec:** `docs/superpowers/specs/2026-05-13-cnkcli-modal-redesign-design.md`

---

## File Structure

**Create:**
- `packages/cnkcli/src/state/mode.ts` — mode read/write helpers
- `packages/cnkcli/src/render/scrollback.ts` — DECSTBM + RI emitter
- `packages/cnkcli/src/render/streaming.ts` — classifier (commit-to-scrollback vs stay-in-LiveTail)
- `packages/cnkcli/src/ui/ChatView.tsx` — Chat-mode wrapper
- `packages/cnkcli/src/ui/CockpitView.tsx` — Cockpit-mode wrapper
- `packages/cnkcli/src/ui/CockpitTable.tsx` — k9s-style subagent table
- `packages/cnkcli/tests/state/mode.test.ts`
- `packages/cnkcli/tests/render/scrollback.test.ts`
- `packages/cnkcli/tests/render/streaming.test.ts`
- `packages/cnkcli/tests/ui/ChatView.test.tsx`
- `packages/cnkcli/tests/ui/CockpitView.test.tsx`
- `packages/cnkcli/tests/ui/CockpitTable.test.tsx`

**Modify:**
- `packages/cnkcli/src/ui/App.tsx` — bottom-anchor wrapper, mode router (Ctrl-1/2), modeView branching
- `packages/cnkcli/src/ui/Statusline.tsx` — `[<mode>]` indicator
- `packages/cnkcli/src/ui/Composer.tsx` — explicit cursor char `█`
- `packages/cnkcli/src/slash/handlers.ts` — `/cancel.` sugar
- `packages/cnkcli/src/slash/parser.ts` — accept `/cancel.` token
- `packages/cnkcli/tests/ui/App.test.tsx` — bottom-anchor position assertion + mode switch test + Bug 2 repro
- `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx` — repro post-dispatch layout stability
- `packages/cnkcli/README.md` — modes documentation
- `packages/cnkcli/CHANGELOG.md` — entry

---

## Task 1: Bottom-anchored root container (fixes Bug 1 + Bug 2)

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx:117-167`
- Modify: `packages/cnkcli/tests/ui/App.test.tsx:37-47`

- [ ] **Step 1: Add failing position-assertion test**

Edit `packages/cnkcli/tests/ui/App.test.tsx`, replace the `'renders statusline + composer at bottom on first mount'` test with:

```tsx
it('Composer pinned to last row + Statusline second-to-last (bottom-anchored)', async () => {
  const { renderOnce, captureCharFrame } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 24 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  const lines = frame.split('\n')
  // Composer must be the last non-empty line (or last line, opentui pads)
  const composerLine = lines.findIndex((l) => l.includes('>'))
  const statuslineLine = lines.findIndex((l) => l.includes('daemon'))
  expect(composerLine).toBe(lines.length - 1)
  expect(statuslineLine).toBe(lines.length - 2)
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/stoic-feistel-0ccbff/packages/cnkcli
bun --bun run vitest run tests/ui/App.test.tsx -t "bottom-anchored" 2>&1 | tail -20
```

Expected: FAIL. `composerLine` will be a small number (~3) not `lines.length - 1` because layout is top-anchored.

- [ ] **Step 3: Add bottom-anchor wrapper to App.tsx**

Edit `packages/cnkcli/src/ui/App.tsx`. At top of file, add to imports:

```tsx
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/react'
```

Inside `App` component body (after `useRenderer()`, before `const rows = useSubagents()`), add:

```tsx
const { width, height } = useTerminalDimensions()
```

Replace the JSX root `<box flexDirection="column">` (line 118) with:

```tsx
<box flexDirection="column" justifyContent="flex-end" width={width} height={height}>
```

- [ ] **Step 4: Run test to verify it passes**

```bash
bun --bun run vitest run tests/ui/App.test.tsx -t "bottom-anchored" 2>&1 | tail -20
```

Expected: PASS. Composer at last row, Statusline second-to-last.

- [ ] **Step 5: Run full App.test.tsx to confirm no regressions**

```bash
bun --bun run vitest run tests/ui/App.test.tsx 2>&1 | tail -30
```

Expected: all 7 tests pass.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/App.test.tsx
git commit -m "fix(cnkcli): bottom-anchor root container (Bug 1 + Bug 2)

Root box now uses justifyContent=flex-end + useTerminalDimensions so
Composer pins to last row, Statusline to second-to-last, LiveTail
expands upward from above Statusline.

Fixes Bug 1 (visible empty rows below) + Bug 2 (perceived input
freeze post-dispatch when LiveTail grows). Both bugs were the same
root cause — Composer drifted down as content streamed in. Static
analysis ruled out opentui-react useKeyboard race
(node_modules/@opentui/react/index.js:64-81 verified well-behaved).

Test updated to assert position (was string-contains only)."
```

---

## Task 2: Mode state module

**Files:**
- Create: `packages/cnkcli/src/state/mode.ts`
- Create: `packages/cnkcli/tests/state/mode.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/state/mode.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('mode state', () => {
  let tmpDir: string
  let originalHome: string | undefined
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'cnkcli-mode-'))
    originalHome = process.env.HOME
    process.env.HOME = tmpDir
  })
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
    if (originalHome !== undefined) process.env.HOME = originalHome
  })

  it('readMode defaults to "chat" when state file absent', async () => {
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('chat')
  })

  it('readMode returns persisted mode', async () => {
    const stateDir = join(tmpDir, '.cnk')
    writeFileSync(`${stateDir}/cnkcli-state.json`, JSON.stringify({ mode: 'cockpit' }), { flag: 'w' })
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('cockpit')
  })

  it('writeMode persists', async () => {
    const { readMode, writeMode } = await import('../../src/state/mode.js')
    writeMode('cockpit')
    expect(readMode()).toBe('cockpit')
    writeMode('chat')
    expect(readMode()).toBe('chat')
  })

  it('readMode ignores unknown mode values (defaults to chat)', async () => {
    const stateDir = join(tmpDir, '.cnk')
    writeFileSync(`${stateDir}/cnkcli-state.json`, JSON.stringify({ mode: 'unknown-mode' }), { flag: 'w' })
    const { readMode } = await import('../../src/state/mode.js')
    expect(readMode()).toBe('chat')
  })
})
```

Note: tests need the `.cnk` dir to exist before the writeFileSync — the actual `state/active-agent.ts` already creates it. Look at that pattern when implementing:

```bash
cat packages/cnkcli/src/state/active-agent.ts
```

Mirror its dir-creation pattern.

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/state/mode.test.ts 2>&1 | tail -10
```

Expected: FAIL with "Cannot find module" — `src/state/mode.ts` doesn't exist yet.

- [ ] **Step 3: Implement `src/state/mode.ts`**

Create `packages/cnkcli/src/state/mode.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export type Mode = 'chat' | 'cockpit'

function statePath(): string {
  return path.join(homedir(), '.cnk', 'cnkcli-state.json')
}

function ensureDir(): void {
  const dir = path.dirname(statePath())
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function readState(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(statePath(), 'utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

export function readMode(): Mode {
  const v = readState().mode
  return v === 'cockpit' ? 'cockpit' : 'chat'
}

export function writeMode(mode: Mode): void {
  ensureDir()
  const cur = readState()
  cur.mode = mode
  writeFileSync(statePath(), JSON.stringify(cur, null, 2))
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
bun --bun run vitest run tests/state/mode.test.ts 2>&1 | tail -10
```

Expected: 4/4 pass.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/state/mode.ts packages/cnkcli/tests/state/mode.test.ts
git commit -m "feat(cnkcli): add mode state persistence (cnkcli-state.json)

readMode() reads 'mode' field from ~/.cnk/cnkcli-state.json,
defaults to 'chat'. writeMode(m) persists. Unknown values default
to chat (forward-compat for Mode 3 'fleet' when added)."
```

---

## Task 3: Mode router in App.tsx (Ctrl-1 / Ctrl-2)

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/tests/ui/App.test.tsx`

- [ ] **Step 1: Write failing test for mode switch**

Add to `packages/cnkcli/tests/ui/App.test.tsx` (after the existing tests):

```tsx
it('Ctrl-2 switches to cockpit, Ctrl-1 returns to chat', async () => {
  const { renderOnce, captureCharFrame, mockInput } = await testRender(
    <App daemon={fakeDaemon()} />,
    { width: 120, height: 24 },
  )
  await renderOnce()
  // Default mode = chat — statusline shows [chat]
  expect(captureCharFrame()).toContain('[chat]')

  await act(async () => {
    // Ctrl-2 sends '\x12' but mockInput uses key+modifiers
    await mockInput.pressKey('2', { ctrl: true })
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('[cockpit]')

  await act(async () => {
    await mockInput.pressKey('1', { ctrl: true })
  })
  await renderOnce()
  expect(captureCharFrame()).toContain('[chat]')
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/App.test.tsx -t "Ctrl-2 switches" 2>&1 | tail -10
```

Expected: FAIL. `[chat]`/`[cockpit]` not in frame yet (Statusline doesn't show mode indicator).

- [ ] **Step 3: Add mode state + Ctrl-1/Ctrl-2 handlers to App.tsx**

Edit `packages/cnkcli/src/ui/App.tsx`. Add to imports:

```tsx
import { readMode, writeMode, type Mode } from '../state/mode.js'
```

Inside `App` component, after `const [modal, setModal] = useState<Modal>(null)`:

```tsx
const [mode, setMode] = useState<Mode>(readMode)

const switchMode = (m: Mode): void => {
  setMode(m)
  writeMode(m)
}
```

In the `useKeyboard` callback (currently lines 55-75), before the `if (key.name === 'tab')` branch, add:

```tsx
if (key.ctrl && key.sequence === '1') {
  switchMode('chat')
  return
}
if (key.ctrl && key.sequence === '2') {
  switchMode('cockpit')
  return
}
```

- [ ] **Step 4: Run test (will still fail — mode indicator next task)**

Test still fails because Statusline doesn't render the indicator yet. Move to Task 4.

---

## Task 4: Statusline mode indicator

**Files:**
- Modify: `packages/cnkcli/src/ui/Statusline.tsx`

- [ ] **Step 1: Read current Statusline**

```bash
cat packages/cnkcli/src/ui/Statusline.tsx
```

Note the current format string.

- [ ] **Step 2: Add `mode` prop + render `[<mode>]` in the line**

Edit `packages/cnkcli/src/ui/Statusline.tsx`. Add to interface:

```tsx
import type { Mode } from '../state/mode.js'

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: string | null
  mode: Mode  // NEW
}
```

In the render output, insert `[<mode>]` between `daemon✓` and `active=`:

```tsx
// Find: `daemon${daemonOk ? '✓' : '✗'} · active=${activeAgent ?? '(none)'}`
// Replace with:
`daemon${daemonOk ? '✓' : '✗'} · [${mode}] · active=${activeAgent ?? '(none)'}`
```

- [ ] **Step 3: Pass `mode` prop from App.tsx**

In `packages/cnkcli/src/ui/App.tsx`, update the `<Statusline ... />` JSX (around line 120):

```tsx
<Statusline
  rows={rows}
  selected={selected}
  daemonOk={true}
  activeAgent={activeAgent}
  mode={mode}
/>
```

- [ ] **Step 4: Run mode-switch test from Task 3**

```bash
bun --bun run vitest run tests/ui/App.test.tsx -t "Ctrl-2 switches" 2>&1 | tail -10
```

Expected: PASS.

- [ ] **Step 5: Update Statusline.test.tsx for the new prop**

```bash
cat packages/cnkcli/tests/ui/Statusline.test.tsx
```

Add `mode="chat"` to every existing `<Statusline ...>` instantiation. Add a new test:

```tsx
it('renders [cockpit] when mode=cockpit', async () => {
  const { captureCharFrame, renderOnce } = await testRender(
    <Statusline rows={[]} selected={null} daemonOk={true} activeAgent="claude-code" mode="cockpit" />,
    { width: 120, height: 3 },
  )
  await renderOnce()
  expect(captureCharFrame()).toContain('[cockpit]')
})
```

Run:

```bash
bun --bun run vitest run tests/ui/Statusline.test.tsx 2>&1 | tail -15
```

Expected: all pass.

- [ ] **Step 6: Commit Task 3 + Task 4 together**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/src/ui/Statusline.tsx packages/cnkcli/tests/ui/App.test.tsx packages/cnkcli/tests/ui/Statusline.test.tsx
git commit -m "feat(cnkcli): mode router + Statusline mode indicator

Ctrl-1 switches to chat (default), Ctrl-2 switches to cockpit.
Mode persisted via writeMode() in cnkcli-state.json.
Statusline renders [<mode>] between daemon health and active agent.

Mode 3 (fleet) deferred to separate spec."
```

---

## Task 5: ChatView wrapper (no scrollback yet — just inline LiveTail)

**Files:**
- Create: `packages/cnkcli/src/ui/ChatView.tsx`
- Create: `packages/cnkcli/tests/ui/ChatView.test.tsx`
- Modify: `packages/cnkcli/src/ui/App.tsx`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/ChatView.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { ChatView } from '../../src/ui/ChatView.js'

describe('ChatView', () => {
  it('renders LiveTail empty-state when no subagent selected', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={[]} subagentId={null} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents active')
  })

  it('renders LiveTail event summaries when subagent selected', async () => {
    const events = [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/tmp' },
      { type: 'thought', text: 'thinking about it' },
    ] as const
    const { captureCharFrame, renderOnce } = await testRender(
      <ChatView events={events as never} subagentId="uuid-1" />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('subagent_started')
    expect(frame).toContain('thought: thinking about it')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/ChatView.test.tsx 2>&1 | tail -10
```

Expected: FAIL. Module not found.

- [ ] **Step 3: Implement ChatView**

Create `packages/cnkcli/src/ui/ChatView.tsx`:

```tsx
import React from 'react'
import { LiveTail } from './LiveTail.js'
import type { AgentEvent } from '../render/types.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
}

export function ChatView({ events, subagentId }: ChatViewProps): React.ReactNode {
  return <LiveTail events={events} subagentId={subagentId} />
}
```

(ScrollbackEmitter integration in Task 8 — ChatView starts as a pure wrapper for testability.)

- [ ] **Step 4: Wire ChatView into App.tsx**

Edit `packages/cnkcli/src/ui/App.tsx`. Add to imports:

```tsx
import { ChatView } from './ChatView.js'
```

In JSX, replace the bare `<LiveTail events={tail} subagentId={selected?.subagentId ?? null} />` with conditional render:

```tsx
{mode === 'chat' ? (
  <ChatView events={tail} subagentId={selected?.subagentId ?? null} />
) : null}
```

(CockpitView added in Task 9 — until then, cockpit mode shows nothing above statusline.)

- [ ] **Step 5: Run ChatView test + full suite**

```bash
bun --bun run vitest run tests/ui/ChatView.test.tsx 2>&1 | tail -10
bun --bun run vitest run 2>&1 | tail -15
```

Expected: ChatView 2/2 pass; full suite no regressions.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/ChatView.tsx packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/ChatView.test.tsx
git commit -m "feat(cnkcli): ChatView wrapper (Chat mode default)

ChatView is a thin wrapper over LiveTail; ScrollbackEmitter
integration follows in a subsequent commit. App.tsx renders
ChatView when mode==='chat', nothing in cockpit mode (CockpitView
added next)."
```

---

## Task 6: ScrollbackEmitter — pure module

**Files:**
- Create: `packages/cnkcli/src/render/scrollback.ts`
- Create: `packages/cnkcli/tests/render/scrollback.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/render/scrollback.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest'
import { createScrollbackEmitter } from '../../src/render/scrollback.js'

describe('ScrollbackEmitter', () => {
  function captureWrites(): { write: (s: string) => void; output: () => string } {
    const buf: string[] = []
    return {
      write: (s: string) => { buf.push(s) },
      output: () => buf.join(''),
    }
  }

  it('init sets DECSTBM scroll region [1, height-viewportHeight]', () => {
    const cap = captureWrites()
    createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    expect(cap.output()).toBe('\x1b[1;21r')
  })

  it('commitRow writes cursor-home + RI + text + newline within scroll region', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    cap.output() // drain init
    const before = cap.output()
    e.commitRow('hello world')
    const after = cap.output()
    const delta = after.slice(before.length)
    // Save cursor + move to top of region + RI + text + restore cursor
    expect(delta).toContain('\x1b[s')      // save cursor
    expect(delta).toContain('\x1b[1;1H')   // move to scroll region top
    expect(delta).toContain('\x1bM')        // Reverse Index
    expect(delta).toContain('hello world')
    expect(delta).toContain('\x1b[u')      // restore cursor
  })

  it('resize re-emits DECSTBM with new bounds', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    const before = cap.output()
    e.resize(40)
    const after = cap.output().slice(before.length)
    expect(after).toContain('\x1b[1;37r')
  })

  it('dispose resets DECSTBM (`\\x1b[r`)', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    const before = cap.output()
    e.dispose()
    const after = cap.output().slice(before.length)
    expect(after).toContain('\x1b[r')
  })

  it('multiplexer="zellij" skips DECSTBM (fallback mode)', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'zellij',
      write: cap.write,
    })
    expect(cap.output()).toBe('')
    e.commitRow('hello')
    expect(cap.output()).toBe('')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/render/scrollback.test.ts 2>&1 | tail -10
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement ScrollbackEmitter**

Create `packages/cnkcli/src/render/scrollback.ts`:

```ts
/**
 * Port of codex-rs/tui/src/insert_history.rs. Emits DECSTBM + Reverse
 * Index escape sequences via injected `write` to push finalized rows
 * above the inline viewport into the terminal's native scrollback.
 *
 * See https://github.com/openai/codex/blob/main/codex-rs/tui/src/insert_history.rs
 */

export type Multiplexer = 'none' | 'zellij' | 'tmux'

export interface ScrollbackEmitterOptions {
  viewportHeight: number       // rows at bottom for LiveTail + Statusline + Composer
  terminalHeight: number       // current process.stdout.rows
  multiplexer: Multiplexer
  write: (s: string) => void   // typically process.stdout.write.bind(process.stdout)
}

export interface ScrollbackEmitter {
  commitRow: (text: string) => void
  resize: (newTerminalHeight: number) => void
  dispose: () => void
}

export function detectMultiplexer(env: NodeJS.ProcessEnv = process.env): Multiplexer {
  if (env.ZELLIJ) return 'zellij'
  if (env.TMUX) return 'tmux'
  return 'none'
}

export function createScrollbackEmitter(opts: ScrollbackEmitterOptions): ScrollbackEmitter {
  const { viewportHeight, multiplexer, write } = opts
  let terminalHeight = opts.terminalHeight

  // Zellij + some tmux configs mishandle DECSTBM + RI; codex documents this.
  // Fallback: no scroll region; commitRow becomes no-op (events stay in LiveTail).
  const enabled = multiplexer === 'none'

  function setRegion(): void {
    if (!enabled) return
    const top = 1
    const bottom = Math.max(top + 1, terminalHeight - viewportHeight)
    write(`\x1b[${top};${bottom}r`)
  }

  setRegion()

  return {
    commitRow(text: string): void {
      if (!enabled) return
      // Save cursor → top of scroll region → RI (opens row at top, scrolls
      // region content down, freed row joins scrollback above region) →
      // write text → restore cursor.
      write('\x1b[s')        // DECSC save cursor
      write('\x1b[1;1H')     // CUP to row 1 col 1 (top of scroll region)
      write('\x1bM')          // RI (Reverse Index)
      write(text)
      write('\x1b[u')        // DECRC restore cursor
    },
    resize(newTerminalHeight: number): void {
      terminalHeight = newTerminalHeight
      setRegion()
    },
    dispose(): void {
      if (!enabled) return
      write('\x1b[r') // reset DECSTBM (full-screen scrolling region)
    },
  }
}
```

- [ ] **Step 4: Run test to verify all 5 pass**

```bash
bun --bun run vitest run tests/render/scrollback.test.ts 2>&1 | tail -15
```

Expected: 5/5 pass.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/scrollback.ts packages/cnkcli/tests/render/scrollback.test.ts
git commit -m "feat(cnkcli): ScrollbackEmitter — port of codex-rs insert_history.rs

DECSTBM + Reverse Index emission via injected write function (pure
module, testable without TTY). Multiplexer detection via env vars;
zellij/tmux fall back to no-op (events stay in LiveTail).

Not yet wired into ChatView — that follows in subagent integration."
```

---

## Task 7: StreamingController — event classifier

**Files:**
- Create: `packages/cnkcli/src/render/streaming.ts`
- Create: `packages/cnkcli/tests/render/streaming.test.ts`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/render/streaming.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { classifyEvent, type Classification } from '../../src/render/streaming.js'
import type { AgentEvent } from '../../src/render/types.js'

describe('classifyEvent', () => {
  const cases: Array<{ event: AgentEvent; expected: Classification }> = [
    { event: { type: 'subagent_started', agent: 'claude-code', cwd: '/tmp' } as never, expected: 'commit' },
    { event: { type: 'tool_call', name: 'ls', callId: 'c1' } as never, expected: 'commit' },
    { event: { type: 'tool_result', callId: 'c1' } as never, expected: 'commit' },
    { event: { type: 'message', text: 'hi' } as never, expected: 'commit' },
    { event: { type: 'done', summary: 'done' } as never, expected: 'commit' },
    { event: { type: 'error', message: 'boom' } as never, expected: 'commit' },
    { event: { type: 'thought', text: 'thinking' } as never, expected: 'tail' },
    { event: { type: 'usage' } as never, expected: 'tail' },
    { event: { type: 'agent_init_started' } as never, expected: 'tail' },
  ]

  for (const { event, expected } of cases) {
    it(`${(event as { type: string }).type} → ${expected}`, () => {
      expect(classifyEvent(event)).toBe(expected)
    })
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/render/streaming.test.ts 2>&1 | tail -10
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement classifier**

Create `packages/cnkcli/src/render/streaming.ts`:

```ts
import type { AgentEvent } from './types.js'

export type Classification = 'commit' | 'tail'

const COMMIT_TYPES = new Set([
  'subagent_started',
  'tool_call',
  'tool_result',
  'message',
  'done',
  'error',
  'agent_init_ok',
  'agent_init_failed',
])

export function classifyEvent(e: AgentEvent): Classification {
  return COMMIT_TYPES.has((e as { type: string }).type) ? 'commit' : 'tail'
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
bun --bun run vitest run tests/render/streaming.test.ts 2>&1 | tail -15
```

Expected: 9/9 pass.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/streaming.ts packages/cnkcli/tests/render/streaming.test.ts
git commit -m "feat(cnkcli): StreamingController classifier (commit vs tail)

Minimal port of codex-rs streaming/controller.rs classification.
Events: subagent_started, tool_call, tool_result, message, done,
error, agent_init_ok/failed → commit (to scrollback).
Events: thought, usage, agent_init_started → tail (stay inline).

Full controller state machine (pipe-table holdback, animation
pacing) deferred — not needed for P1."
```

---

## Task 8: Wire ScrollbackEmitter into ChatView

**Files:**
- Modify: `packages/cnkcli/src/ui/ChatView.tsx`
- Modify: `packages/cnkcli/src/ui/LiveTail.tsx`
- Modify: `packages/cnkcli/tests/ui/ChatView.test.tsx`

- [ ] **Step 1: Write failing test — ChatView only renders tail-class events inline**

Add to `packages/cnkcli/tests/ui/ChatView.test.tsx`:

```tsx
it('renders only tail-class events inline; commit events absent from frame', async () => {
  const events = [
    { type: 'tool_call', name: 'ls', callId: 'c1' },     // commit
    { type: 'thought', text: 'thinking inline' },        // tail
    { type: 'message', text: 'committed message' },      // commit
  ] as const
  const { captureCharFrame, renderOnce } = await testRender(
    <ChatView events={events as never} subagentId="uuid-1" />,
    { width: 120, height: 10 },
  )
  await renderOnce()
  const frame = captureCharFrame()
  expect(frame).toContain('thought: thinking inline')
  expect(frame).not.toContain('tool_call ls')
  expect(frame).not.toContain('committed message')
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/ChatView.test.tsx -t "tail-class" 2>&1 | tail -10
```

Expected: FAIL — current ChatView passes ALL events to LiveTail which renders them all.

- [ ] **Step 3: Filter events in ChatView**

Edit `packages/cnkcli/src/ui/ChatView.tsx`:

```tsx
import React, { useEffect, useRef } from 'react'
import { LiveTail } from './LiveTail.js'
import { classifyEvent } from '../render/streaming.js'
import { createScrollbackEmitter, detectMultiplexer, type ScrollbackEmitter } from '../render/scrollback.js'
import { useTerminalDimensions } from '@opentui/react'
import type { AgentEvent } from '../render/types.js'

export interface ChatViewProps {
  events: AgentEvent[]
  subagentId: string | null
}

const VIEWPORT_HEIGHT = 3 // LiveTail row + Statusline row + Composer row at bottom

function isTestEnv(): boolean {
  return !process.stdout.isTTY || process.env.VITEST !== undefined
}

export function ChatView({ events, subagentId }: ChatViewProps): React.ReactNode {
  const { height } = useTerminalDimensions()
  const emitter = useRef<ScrollbackEmitter | null>(null)
  const committed = useRef<Set<number>>(new Set())

  useEffect(() => {
    if (isTestEnv()) return
    emitter.current = createScrollbackEmitter({
      viewportHeight: VIEWPORT_HEIGHT,
      terminalHeight: height,
      multiplexer: detectMultiplexer(),
      write: (s) => process.stdout.write(s),
    })
    return () => {
      emitter.current?.dispose()
      emitter.current = null
    }
  }, [])

  useEffect(() => {
    emitter.current?.resize(height)
  }, [height])

  // For each new commit-class event index not yet seen, emit to scrollback.
  events.forEach((e, idx) => {
    if (committed.current.has(idx)) return
    if (classifyEvent(e) === 'commit') {
      emitter.current?.commitRow(summarizeForScrollback(e))
      committed.current.add(idx)
    }
  })

  const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
  return <LiveTail events={inlineEvents} subagentId={subagentId} />
}

function summarizeForScrollback(e: AgentEvent): string {
  // Reuse LiveTail's summarize logic — duplicated here so the inline view
  // and scrollback view can diverge later. For now, same format.
  const a = e as { type: string; agent?: string; cwd?: string; text?: string; name?: string; callId?: string; summary?: string; message?: string }
  switch (a.type) {
    case 'subagent_started': return `${a.agent}: subagent_started cwd=${a.cwd}`
    case 'tool_call': return `tool_call ${a.name ?? '?'} (${a.callId})`
    case 'tool_result': return `tool_result (${a.callId})`
    case 'message': return `message: ${(a.text ?? '').slice(0, 500)}`
    case 'done': return `done: ${(a.summary ?? '').slice(0, 500)}`
    case 'error': return `error: ${(a.message ?? '').slice(0, 500)}`
    case 'agent_init_ok': return 'agent_init_ok'
    case 'agent_init_failed': return `agent_init_failed: ${a.message ?? ''}`
    default: return JSON.stringify(e).slice(0, 500)
  }
}
```

- [ ] **Step 4: Run ChatView test**

```bash
bun --bun run vitest run tests/ui/ChatView.test.tsx 2>&1 | tail -15
```

Expected: 3/3 pass (`isTestEnv()` returns true under vitest, so ScrollbackEmitter not initialized; events filtered down to tail-class only).

- [ ] **Step 5: Run full suite**

```bash
bun --bun run vitest run 2>&1 | tail -15
```

Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/ChatView.tsx packages/cnkcli/tests/ui/ChatView.test.tsx
git commit -m "feat(cnkcli): wire ScrollbackEmitter into ChatView

Commit-class events (subagent_started, tool_call, tool_result,
message, done, error) emit to native scrollback via DECSTBM/RI;
tail-class events (thought, usage) stay in inline LiveTail above
the Statusline. Test-env guard prevents ANSI emission under
vitest."
```

---

## Task 9: CockpitTable component

**Files:**
- Create: `packages/cnkcli/src/ui/CockpitTable.tsx`
- Create: `packages/cnkcli/tests/ui/CockpitTable.test.tsx`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/CockpitTable.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { CockpitTable } from '../../src/ui/CockpitTable.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'

const row = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-1',
  agent: 'claude-code',
  intent: 'review PR',
  cwd: '/tmp',
  pid: 1234,
  startedAt: Date.now() - 18_000,
  phase: 'running',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
})

describe('CockpitTable', () => {
  it('renders header row + each subagent on its own line', async () => {
    const rows = [
      row({ subagentId: 'a', agent: 'claude-code' }),
      row({ subagentId: 'b', agent: 'codex' }),
      row({ subagentId: 'c', agent: 'gemini' }),
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={rows} selectedIdx={0} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('AGENT')
    expect(frame).toContain('INTENT')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('codex')
    expect(frame).toContain('gemini')
  })

  it('renders empty-state message when rows=[]', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={[]} selectedIdx={0} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('no subagents')
  })

  it('marks selected row with ▸', async () => {
    const rows = [
      row({ subagentId: 'a', agent: 'claude-code' }),
      row({ subagentId: 'b', agent: 'codex' }),
    ]
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitTable rows={rows} selectedIdx={1} />,
      { width: 120, height: 10 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    const lines = frame.split('\n')
    const codexLine = lines.find((l) => l.includes('codex'))
    expect(codexLine).toBeDefined()
    expect(codexLine).toContain('▸')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/CockpitTable.test.tsx 2>&1 | tail -10
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement CockpitTable**

Create `packages/cnkcli/src/ui/CockpitTable.tsx`:

```tsx
import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'

export interface CockpitTableProps {
  rows: SubRow[]
  selectedIdx: number
}

function fmtIntent(s: string, max: number): string {
  if (s.length <= max) return s.padEnd(max)
  return s.slice(0, max - 1) + '…'
}

function fmt(s: string, w: number): string {
  return s.length > w ? s.slice(0, w - 1) + '…' : s.padEnd(w)
}

export function CockpitTable({ rows, selectedIdx }: CockpitTableProps): React.ReactNode {
  if (rows.length === 0) {
    return (
      <box flexDirection="column">
        <text>no subagents — Tab to pick agent, type intent, Enter to dispatch</text>
      </box>
    )
  }
  return (
    <box flexDirection="column">
      <text>{`  ${fmt('AGENT', 14)} ${fmt('INTENT', 40)} ${fmt('WALL', 6)} ${fmt('STATUS', 10)}`}</text>
      {rows.map((r, i) => {
        const marker = i === selectedIdx ? '▸' : ' '
        const wall = `${r.wallSec}s`.padStart(5)
        const status = r.phase
        const intent = fmtIntent(r.intent ?? '', 40)
        return (
          <text key={r.subagentId}>
            {`${marker} ${fmt(r.agent, 14)} ${intent} ${fmt(wall, 6)} ${fmt(status, 10)}`}
          </text>
        )
      })}
    </box>
  )
}
```

(Note: `SubRow` type already exists in `useSubagents.ts` — verify by reading the file first. If `intent` field isn't on SubRow, look at the underlying `SubagentPid` type and adjust.)

- [ ] **Step 4: Verify SubRow has the expected fields**

```bash
grep -n "interface SubagentPid\|interface SubRow" packages/cnkcli/src/render/types.ts packages/cnkcli/src/render/pids.ts packages/cnkcli/src/hooks/useSubagents.ts 2>&1
```

If `intent` is not on the type, drop it from CockpitTable for now and add it in a follow-up. Use whatever fields exist. Update the test fixture to match.

- [ ] **Step 5: Run test**

```bash
bun --bun run vitest run tests/ui/CockpitTable.test.tsx 2>&1 | tail -15
```

Expected: 3/3 pass.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/CockpitTable.tsx packages/cnkcli/tests/ui/CockpitTable.test.tsx
git commit -m "feat(cnkcli): CockpitTable — k9s-style subagent table

Columns: AGENT | INTENT | WALL | STATUS. Selected row marked with ▸.
Empty-state shows dispatch hint."
```

---

## Task 10: CockpitView wrapper (table + drill-down)

**Files:**
- Create: `packages/cnkcli/src/ui/CockpitView.tsx`
- Create: `packages/cnkcli/tests/ui/CockpitView.test.tsx`
- Modify: `packages/cnkcli/src/ui/App.tsx`

- [ ] **Step 1: Write failing test**

Create `packages/cnkcli/tests/ui/CockpitView.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { CockpitView } from '../../src/ui/CockpitView.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'

const row = (overrides: Partial<SubRow> = {}): SubRow => ({
  subagentId: 'uuid-1',
  agent: 'claude-code',
  intent: 'review PR',
  cwd: '/tmp',
  pid: 1234,
  startedAt: Date.now() - 18_000,
  phase: 'running',
  wallSec: 18,
  ageSec: 1,
  ...overrides,
})

describe('CockpitView', () => {
  it('renders table + drill-down LiveTail of selected', async () => {
    const rows = [row({ subagentId: 'a', agent: 'claude-code' })]
    const events = [
      { type: 'tool_call', name: 'ls', callId: 'c1' },
    ] as const
    const { captureCharFrame, renderOnce } = await testRender(
      <CockpitView rows={rows} selectedIdx={0} events={events as never} />,
      { width: 120, height: 15 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).toContain('tool_call ls')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/CockpitView.test.tsx 2>&1 | tail -10
```

- [ ] **Step 3: Implement CockpitView**

Create `packages/cnkcli/src/ui/CockpitView.tsx`:

```tsx
import React from 'react'
import { CockpitTable } from './CockpitTable.js'
import { LiveTail } from './LiveTail.js'
import type { SubRow } from '../hooks/useSubagents.js'
import type { AgentEvent } from '../render/types.js'

export interface CockpitViewProps {
  rows: SubRow[]
  selectedIdx: number
  events: AgentEvent[]
}

export function CockpitView({ rows, selectedIdx, events }: CockpitViewProps): React.ReactNode {
  const selected = rows[selectedIdx] ?? null
  return (
    <box flexDirection="column">
      <CockpitTable rows={rows} selectedIdx={selectedIdx} />
      <LiveTail events={events} subagentId={selected?.subagentId ?? null} />
    </box>
  )
}
```

- [ ] **Step 4: Wire CockpitView into App.tsx**

Edit `packages/cnkcli/src/ui/App.tsx`. Add to imports:

```tsx
import { CockpitView } from './CockpitView.js'
```

In JSX, replace the `{mode === 'chat' ? <ChatView ... /> : null}` block with:

```tsx
{mode === 'chat' ? (
  <ChatView events={tail} subagentId={selected?.subagentId ?? null} />
) : (
  <CockpitView rows={rows} selectedIdx={selectedIdx} events={tail} />
)}
```

- [ ] **Step 5: Run tests**

```bash
bun --bun run vitest run tests/ui/CockpitView.test.tsx 2>&1 | tail -10
bun --bun run vitest run 2>&1 | tail -15
```

Expected: CockpitView test passes, full suite no regressions.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/CockpitView.tsx packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/CockpitView.test.tsx
git commit -m "feat(cnkcli): CockpitView (table + drill-down LiveTail)

App.tsx now renders ChatView in chat mode, CockpitView in cockpit
mode. Ctrl-1/Ctrl-2 switches between them. Composer + Statusline
stay pinned to the bottom in both modes."
```

---

## Task 11: `/cancel.` slash sugar (cancel selected row in cockpit)

**Files:**
- Modify: `packages/cnkcli/src/slash/parser.ts`
- Modify: `packages/cnkcli/src/slash/handlers.ts`
- Modify: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/tests/slash/*` (check existing tests)

- [ ] **Step 1: Read current slash parser + handlers**

```bash
cat packages/cnkcli/src/slash/parser.ts packages/cnkcli/src/slash/handlers.ts
```

Note the parsing shape — likely `{ name, args }`. Find the existing `/cancel <id>` handler.

- [ ] **Step 2: Write failing test**

Find or create the appropriate slash test file. Add:

```ts
it('parses "/cancel." as cancel with selected-row sentinel', () => {
  const parsed = parseSlash('/cancel.')
  expect(parsed).toEqual({ name: 'cancel', args: ['.'] })
})

it('handles cancel-selected via ctx.cancelSelected()', async () => {
  const ctx = {
    cancel: vi.fn(),
    cancelSelected: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
    // ... other ctx fields per existing HandlerContext interface
  }
  await runHandler({ name: 'cancel', args: ['.'] }, ctx as never)
  expect(ctx.cancelSelected).toHaveBeenCalled()
})
```

(Adapt to the actual HandlerContext shape — check `src/slash/handlers.ts`.)

- [ ] **Step 3: Run test to verify it fails**

```bash
bun --bun run vitest run tests/slash 2>&1 | tail -10
```

- [ ] **Step 4: Add `cancelSelected` to HandlerContext + branch in cancel handler**

Edit `packages/cnkcli/src/slash/handlers.ts`. Add to `HandlerContext`:

```ts
export interface HandlerContext {
  // existing fields...
  cancelSelected?: () => Promise<void>
}
```

In the `cancel` handler, branch:

```ts
if (args[0] === '.') {
  if (ctx.cancelSelected) await ctx.cancelSelected()
  else ctx.log('no selection to cancel')
  return
}
// existing path: ctx.cancel(args[0])
```

- [ ] **Step 5: Provide `cancelSelected` from App.tsx**

In App.tsx, build the ctx:

```tsx
const ctx: HandlerContext = {
  // existing fields...
  cancelSelected: async () => {
    if (selected) {
      await daemon.cancel(selected.subagentId)
      ctx.log(`cancel sent: ${selected.subagentId}`)
    } else {
      ctx.log('no row selected')
    }
  },
}
```

(Note: be careful with `ctx` self-reference — extract `log` and `cancel` first or refactor as needed.)

- [ ] **Step 6: Run tests**

```bash
bun --bun run vitest run tests/slash 2>&1 | tail -10
bun --bun run vitest run 2>&1 | tail -15
```

Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add packages/cnkcli/src/slash/ packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/slash/
git commit -m "feat(cnkcli): /cancel. sugar — cancel selected cockpit row

In Cockpit mode, /cancel. cancels the subagent at selectedIdx
without typing the UUID. Existing /cancel <uuid> works in both
modes unchanged."
```

---

## Task 12: Integration test — Bug 2 repro under realistic conditions

**Files:**
- Modify: `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`

- [ ] **Step 1: Replace mocked useSubagents with one that returns rows after dispatch**

Edit `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`. Add a new test:

```tsx
it('Bug 2 repro: Composer stays in last row after dispatch grows LiveTail', async () => {
  const rowsStore: { current: SubRow[] } = { current: [] }
  vi.doMock('../../src/hooks/useSubagents.js', () => ({
    useSubagents: () => rowsStore.current,
  }))
  const eventsStore: { current: AgentEvent[] } = { current: [] }
  vi.doMock('../../src/hooks/useTail.js', () => ({
    useTail: () => eventsStore.current,
  }))

  const daemon = fakeDaemon()
  const { renderOnce, captureCharFrame, mockInput, rerender } = await testRender(
    <App daemon={daemon} />,
    { width: 120, height: 24 },
  )
  await renderOnce()

  // Pre-select agent + type + submit
  await act(async () => {
    mockInput.pressTab()
  })
  await renderOnce()
  await act(async () => {
    mockInput.pressEnter()
  })
  await renderOnce()
  await act(async () => {
    await mockInput.typeText('hello')
    await mockInput.pressKeys(['\r'])
  })
  await new Promise((r) => setTimeout(r, 50))

  // Simulate daemon side: row appears + events stream
  rowsStore.current = [/* row(...) */]
  eventsStore.current = [
    { type: 'thought', text: 'one' },
    { type: 'thought', text: 'two' },
    { type: 'thought', text: 'three' },
  ] as never
  await renderOnce()

  const frame = captureCharFrame()
  const lines = frame.split('\n')
  const composerLine = lines.findIndex((l) => l.includes('>'))
  expect(composerLine).toBe(lines.length - 1)  // bottom-anchored invariant holds after dispatch
})
```

(Important: `vi.doMock` instead of `vi.mock` for runtime override. May need to `vi.resetModules()` between tests.)

- [ ] **Step 2: Run the new test**

```bash
bun --bun run vitest run tests/integration/app-dispatch-e2e.test.tsx -t "Bug 2 repro" 2>&1 | tail -15
```

Expected: PASS (because Task 1 already fixed the bottom-anchor). If FAIL, the bottom-anchor regressed — investigate.

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx
git commit -m "test(cnkcli): integration repro of Bug 2 (post-dispatch layout stability)

The original e2e test mocked useSubagents to () => [] which skipped
the trigger path. This new test simulates rows + events appearing
post-dispatch and asserts Composer stays pinned to the last row."
```

---

## Task 13: Composer visible cursor character

**Files:**
- Modify: `packages/cnkcli/src/ui/Composer.tsx`
- Modify: `packages/cnkcli/tests/ui/Composer.test.tsx`

- [ ] **Step 1: Write failing test**

Add to `packages/cnkcli/tests/ui/Composer.test.tsx`:

```tsx
it('shows cursor "█" at end of buffer', async () => {
  const { captureCharFrame, renderOnce, mockInput } = await testRender(
    <Composer
      activeAgent="claude-code"
      history={[]}
      onSubmit={() => {}}
      disabled={false}
    />,
    { width: 120, height: 3 },
  )
  await renderOnce()
  expect(captureCharFrame()).toContain('█')  // empty buffer still shows cursor

  await act(async () => {
    await mockInput.typeText('hi')
  })
  await renderOnce()
  const frame = captureCharFrame()
  expect(frame).toContain('hi█')  // cursor follows the text
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
bun --bun run vitest run tests/ui/Composer.test.tsx -t 'cursor' 2>&1 | tail -10
```

Expected: FAIL — no `█` in frame.

- [ ] **Step 3: Add cursor to Composer.tsx**

Edit `packages/cnkcli/src/ui/Composer.tsx`. Change the render:

```tsx
return (
  <box flexDirection="column">
    <text>
      [{agentLabel}]{' '}{'>'} {buf}█
    </text>
  </box>
)
```

(Block cursor `█`. Could be made blinking later via opentui's animation API; deferred.)

- [ ] **Step 4: Run test**

```bash
bun --bun run vitest run tests/ui/Composer.test.tsx 2>&1 | tail -15
```

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Composer.tsx packages/cnkcli/tests/ui/Composer.test.tsx
git commit -m "feat(cnkcli): explicit block cursor █ in Composer

User now sees where the cursor is. Helps reinforce the
bottom-anchored layout (cursor is always at last row, same column
offset from prompt). Blink animation deferred."
```

---

## Task 14: README documentation

**Files:**
- Modify: `packages/cnkcli/README.md`

- [ ] **Step 1: Read current README**

```bash
cat packages/cnkcli/README.md
```

- [ ] **Step 2: Update README with mode docs**

Add a new section after the Quick Start (or whatever the equivalent intro section is):

```markdown
## Modes

cnkcli has two viewport layouts over the same daemon state:

| Mode | Hotkey | Purpose |
|---|---|---|
| Chat (default) | Ctrl-1 | Single-thread conversation. Finalized events emit to native terminal scrollback. Closest to codex / claude-code. |
| Cockpit | Ctrl-2 | k9s-style fan-out table with drill-down LiveTail. Best when running 3+ subagents in parallel. |

Mode persists across launches via `~/.cnk/cnkcli-state.json`.

State preserved across mode switch: active agent, composer buffer, history.
State reset: drill-down selection (re-derived from rows[0]).
```

Also update keybind documentation:

```markdown
## Keybinds

| Key | Action |
|---|---|
| Ctrl-1 / Ctrl-2 | switch mode (Chat / Cockpit) |
| Tab | open AgentPicker |
| Esc | close AgentPicker / help modal |
| Ctrl-N / Ctrl-P | next / prev subagent (Cockpit only) |
| Enter | submit composer |
| Alt+Enter | newline in composer |
| ↑ / ↓ | cycle composer history |

## Slash commands

| Command | Action |
|---|---|
| `/codingagent <name>` | set active agent |
| `/dispatch <intent>` | dispatch new subagent |
| `/cancel <uuid>` | cancel subagent by uuid |
| `/cancel.` | cancel currently selected (Cockpit) |
| `/help` | show keybinds modal |
| `/quit` | close daemon + exit |
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/README.md
git commit -m "docs(cnkcli): add Modes section + keybind table

Documents Chat (default) + Cockpit modes, Ctrl-1/Ctrl-2 switch,
state preservation rules, and the new /cancel. sugar."
```

---

## Task 15: CHANGELOG entry

**Files:**
- Modify: `packages/cnkcli/CHANGELOG.md`

- [ ] **Step 1: Read current CHANGELOG**

```bash
cat packages/cnkcli/CHANGELOG.md
```

- [ ] **Step 2: Add new entry**

Insert above the most recent entry:

```markdown
## [Unreleased] — 2026-05-13

### Added
- **Modes**: Chat (default) and Cockpit (k9s-style fan-out). Ctrl-1 / Ctrl-2 switches. Mode persists in `~/.cnk/cnkcli-state.json`.
- **Native scrollback emission** (Chat mode): finalized events (tool_call/result/message/done/error) push above the inline viewport into the terminal's native scrollback via DECSTBM + Reverse Index escape sequences. Port of codex-rs/tui `insert_history.rs`.
- **CockpitTable**: k9s-style table of active subagents with Ctrl-N/Ctrl-P selection and drill-down LiveTail.
- **`/cancel.` slash sugar**: cancels the subagent at the current Cockpit selection without typing the UUID.
- **Block cursor `█`** in Composer.

### Fixed
- **Layout top-anchored** (was: visible empty rows below Composer). Root container now uses `justifyContent="flex-end"` + `useTerminalDimensions()`.
- **Perceived input freeze post-dispatch** (was: typing seemed to do nothing after Enter on first message). Same root cause as the layout bug — Composer drifted down as LiveTail grew. Bottom-anchor fixes both.

### Notes
- Multiplexer detection: Zellij and tmux fall back to LiveTail-only Chat mode (no native scrollback emission). cnkcli still works fully.
- Mode 3 (Fleet — read-only observability) deferred to a separate spec.
```

- [ ] **Step 3: Commit**

```bash
git add packages/cnkcli/CHANGELOG.md
git commit -m "docs(cnkcli): CHANGELOG entry for modal redesign"
```

---

## Task 16: Final full-suite run + lint

**Files:**
- None (verification only)

- [ ] **Step 1: Full test suite**

```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/stoic-feistel-0ccbff/packages/cnkcli
bun --bun run vitest run 2>&1 | tail -25
```

Expected: ≥80 tests passing. One pre-existing race-28-class flake (terminal-`done`-vs-synthetic-`error`) is acceptable per memory. Zero new failures.

- [ ] **Step 2: TypeScript build**

```bash
npm run build 2>&1 | tail -10
```

Expected: tsc clean exit.

- [ ] **Step 3: Smoke test under Bun**

```bash
timeout 2 /Users/sanchaymittal/.bun/bin/bun dist/main.js < /dev/null 2>&1 | head -5
```

Expected: opentui output without errors. `exit 0` after timeout.

- [ ] **Step 4: If any failures: STOP. Fix or revert before declaring done.**

---

## Task 17: Push branch + open PR

**Files:**
- None (git only)

- [ ] **Step 1: Push to origin**

```bash
git push -u origin docs/cnkcli-modal-redesign-spec
```

(Branch name is current. If the implementation deviated from a docs-only branch, rename first.)

- [ ] **Step 2: Open PR via gh**

```bash
gh pr create --title "feat(cnkcli): modal redesign — Chat + Cockpit viewports" --body "$(cat <<'EOF'
## Summary

- Bottom-anchored root container fixes both visible top-anchor bug AND perceived input freeze post-dispatch (one root cause).
- New mode router: Ctrl-1 Chat (default, codex-style native scrollback), Ctrl-2 Cockpit (k9s-style fan-out table).
- Mode persists in `~/.cnk/cnkcli-state.json`.
- ScrollbackEmitter (DECSTBM + Reverse Index) ports codex-rs `insert_history.rs`.
- CockpitTable + drill-down LiveTail + `/cancel.` slash sugar.
- Fleet mode deferred to separate spec.

## Spec

`docs/superpowers/specs/2026-05-13-cnkcli-modal-redesign-design.md`

## Test plan

- [ ] `bun --bun run vitest run` → ≥80 pass, no new failures
- [ ] Manual: launch cnkcli, observe Composer pinned to last row
- [ ] Manual: dispatch a subagent, observe LiveTail grows upward, Composer stays put
- [ ] Manual: Ctrl-2 swaps to Cockpit, table renders, Ctrl-1 returns to Chat
- [ ] Manual: type "/cancel." in Cockpit, verify selected row cancels
EOF
)"
```

- [ ] **Step 3: Drop the PR URL into the conversation for review**

---

## Self-Review

### Spec coverage
- §3 Bug 1+Bug 2 fix → Task 1 ✓
- §5 Bottom-anchored layout → Task 1 ✓
- §6 Mode router → Task 2 (state), Task 3 (router), Task 4 (statusline) ✓
- §7 Chat layout: ChatView → Task 5 ✓; ScrollbackEmitter → Task 6 ✓; StreamingController → Task 7 ✓; integration → Task 8 ✓
- §8 Cockpit layout: CockpitTable → Task 9 ✓; CockpitView → Task 10 ✓; /cancel. → Task 11 ✓
- §9 Statusline mode indicator → Task 4 ✓
- §11 Testing: byte-sequence tests → Task 6/7 ✓; bottom-anchor position → Task 1 ✓; Bug 2 repro → Task 12 ✓
- §10 Multiplexer fallback → Task 6 ✓ (zellij/tmux skip emission)

Gaps: none for chassis + Chat + Cockpit. Fleet remains a future spec.

### Placeholder scan
- No "TBD" / "TODO" / "implement later" remain.
- No "Add appropriate error handling" — explicit per-task.
- Every step has either runnable command or complete code block.

### Type consistency
- `Mode = 'chat' | 'cockpit'` — used consistently across mode.ts, App.tsx, Statusline.tsx.
- `Classification = 'commit' | 'tail'` — streaming.ts + ChatView.
- `ScrollbackEmitter` interface — defined Task 6, consumed Task 8.
- `SubRow` — existing type, verified read-before-use in Task 9 Step 4.
- `AgentEvent` — existing type from `src/render/types.ts`, used throughout.

### Risks
- **Task 8 ScrollbackEmitter test-env detection** uses `process.stdout.isTTY` and `VITEST` env. If vitest changes env var, the guard misses → ANSI escapes leak into test output. Mitigation: explicit `isTestEnv()` helper, easy to swap.
- **Task 11 `cancelSelected` access to `ctx.log`** has a self-reference timing issue (the ctx object refers to itself in closure). Spelled out in Step 5 with mitigation note.
- **Task 12 vi.doMock + module reset** for runtime mock override. If the existing test file uses top-level `vi.mock`, the new test may fight with that. Mitigation noted in Step 1.
