# cnkcli OpenTUI P1 Renderer Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `packages/cnkcli`'s Ink/React rendering layer with `@opentui/core` + `@opentui/react`, achieving feature parity with the shipped TUI while structurally eliminating the sparse-bordered-Box ghost-render bug class observed in user screenshot 2026-05-12.

**Architecture:** Bottom-anchored composer + statusline + bounded inline live-tail. Persistent sidebar removed (incompatible with codex-style bottom-anchored model and source of current layout bug); agent selection moves to a modal `AgentPicker` overlay invoked by `/codingagent` or Tab. No scrollback emission in P1 — alt-screen + inline viewport only. P2 (DECSTBM/RI scrollback insertion) and P3 (two-region streaming controller) are separate plans.

**Tech Stack:** `@opentui/core` ^0.2.6, `@opentui/react` ^0.2.6, React 19 (opentui peer dep), TypeScript 5.6, Vitest 4 invoked via `bun --bun run vitest`, better-sqlite3 11. **Runtime: Bun ≥1.3.0 for cnkcli only** (other workspace packages stay on Node ≥20). Bun pivot decided at Task 2 implementer time when `@opentui/core` failed under Node with `bun-ffi-structs requires Bun or Node.js with node:ffi enabled`; advisor recommended Bun over Path B Rust fallback. User confirmed.

**Spec:** `docs/superpowers/specs/2026-05-12-cnkcli-opentui-rewrite-design.md`

---

## File Map

**Created:**
- `packages/cnkcli/src/ui/Composer.tsx` — bottom-anchored prompt input (replaces `Prompt.tsx`)
- `packages/cnkcli/src/ui/LiveTail.tsx` — bounded inline event tail (replaces `TailPane.tsx`)
- `packages/cnkcli/src/ui/AgentPicker.tsx` — modal overlay for adapter selection (new)
- `packages/cnkcli/tests/ui/Composer.test.tsx`
- `packages/cnkcli/tests/ui/LiveTail.test.tsx`
- `packages/cnkcli/tests/ui/AgentPicker.test.tsx`
- `packages/cnkcli/tests/ui/Statusline.test.tsx` (rewritten under opentui test-utils)
- `packages/cnkcli/tests/ui/App.test.tsx` (rewritten under opentui test-utils)

**Modified:**
- `packages/cnkcli/package.json` — swap `ink` + `ink-testing-library` for `@opentui/core` + `@opentui/react`
- `packages/cnkcli/tsconfig.json` — set `jsxImportSource: "@opentui/react"`
- `packages/cnkcli/src/cli.ts` — replace `render()` import with `createCliRenderer` + `createRoot`
- `packages/cnkcli/src/ui/App.tsx` — full rewrite using opentui components; remove Sidebar wiring; add AgentPicker modal state
- `packages/cnkcli/src/ui/Statusline.tsx` — adapt to opentui `<box>` + `<text>`
- `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx` — rewrite using `@opentui/react/test-utils`
- `packages/cnkcli/README.md` — update component diagram + install commands

**Removed:**
- `packages/cnkcli/src/ui/Sidebar.tsx`
- `packages/cnkcli/src/ui/TailPane.tsx`
- `packages/cnkcli/src/ui/Prompt.tsx`
- `packages/cnkcli/tests/ui/Sidebar.test.tsx` (if exists)
- `packages/cnkcli/tests/ui/TailPane.test.tsx` (if exists)
- `packages/cnkcli/tests/ui/Prompt.test.tsx` (if exists)

**Untouched** (carry over unchanged):
- `packages/cnkcli/src/main.ts`
- `packages/cnkcli/src/daemon/` (client, adapters, types)
- `packages/cnkcli/src/hooks/useSubagents.ts`
- `packages/cnkcli/src/hooks/useTail.ts`
- `packages/cnkcli/src/slash/` (parser, handlers)
- `packages/cnkcli/src/state/active-agent.ts`
- `packages/cnkcli/src/state/history.ts`
- `packages/cnkcli/src/render/time.ts`
- `packages/cnkcli/src/render/types.ts`
- All non-ui tests in `packages/cnkcli/tests/`

---

### Task 1: Swap dependencies + tsconfig

**Files:**
- Modify: `packages/cnkcli/package.json`
- Modify: `packages/cnkcli/tsconfig.json`

- [ ] **Step 1: Update `packages/cnkcli/package.json` dependency block**

Replace the existing `dependencies` and `devDependencies` sections so the file contains exactly:

```json
{
  "name": "@sanchaymittal/cnkcli",
  "version": "0.0.0",
  "private": true,
  "description": "cnk interactive TUI — k9s-for-cnk persistent shell",
  "type": "module",
  "main": "./dist/cli.js",
  "bin": { "cnkcli": "./dist/main.js" },
  "scripts": {
    "build": "tsc",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@opentui/core": "^0.2.6",
    "@opentui/react": "^0.2.6",
    "@sanchaymittal/cnk": "*",
    "better-sqlite3": "^11.0.0",
    "react": "^18.3.1"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.11",
    "@types/node": "^22.0.0",
    "@types/react": "^18.3.0",
    "typescript": "^5.6.0",
    "vitest": "^4.1.0"
  }
}
```

Note: `ink` and `ink-testing-library` are removed. `@opentui/react` provides its own test utilities via `@opentui/react/test-utils` so no separate test lib is needed.

- [ ] **Step 2: Update `packages/cnkcli/tsconfig.json` JSX settings**

Open the file and set `compilerOptions.jsx` to `"react-jsx"` and add `compilerOptions.jsxImportSource` to `"@opentui/react"`. The rest of the file must remain unchanged. Example final value:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "jsx": "react-jsx",
    "jsxImportSource": "@opentui/react"
  },
  "include": ["src/**/*"]
}
```

If the existing file does not have `extends` of `tsconfig.base.json`, preserve its existing structure and only change the `jsx` and `jsxImportSource` fields.

- [ ] **Step 3: Install dependencies + verify build**

Run from repo root:

```bash
npm install
npm run -ws build 2>&1 | tail -20
```

Expected: workspace install succeeds; cnkcli build will FAIL because source still uses `ink`. That is the intended state — subsequent tasks replace the Ink usage. The error must mention `Cannot find module 'ink'` or similar; if it does not, debug before proceeding.

- [ ] **Step 4: Commit**

```bash
git add packages/cnkcli/package.json packages/cnkcli/tsconfig.json package-lock.json
git commit -m "build(cnkcli): swap ink for @opentui/core + @opentui/react"
```

---

### Task 2: Hello-world boot in cli.ts

**Files:**
- Modify: `packages/cnkcli/src/cli.ts`
- Test: `packages/cnkcli/tests/cli-boot.test.ts` (create)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/cli-boot.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'
import React from 'react'

describe('cnkcli boot — opentui smoke', () => {
  it('createCliRenderer + createRoot mount a trivial <text> root without throwing', async () => {
    const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: false })
    expect(renderer).toBeDefined()
    const root = createRoot(renderer)
    expect(typeof root.render).toBe('function')
    root.render(React.createElement('text', null, 'hello'))
    // Tear down so the test process can exit cleanly.
    renderer.destroy?.()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
cd packages/cnkcli && npx vitest run tests/cli-boot.test.ts
```

Expected: FAIL — `Cannot find module '@opentui/core'` or similar import error if `npm install` did not pull the package into `node_modules`. Run `npm install` from the repo root and retry. Test must pass before continuing — this confirms opentui is installed and its API surface matches the spec.

- [ ] **Step 3: Rewrite `packages/cnkcli/src/cli.ts`**

Replace the entire file contents with:

```ts
import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import React from 'react'
import { App } from './ui/App.js'
import { DaemonClient } from './daemon/client.js'

const _require = createRequire(import.meta.url)
const cnkPkg = _require('@sanchaymittal/cnk/package.json') as { version: string }

async function defaultSpawn(): Promise<void> {
  spawn(
    process.execPath,
    [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
    { detached: true, stdio: 'ignore' },
  ).unref()
  await new Promise((r) => setTimeout(r, 250))
}

export async function main(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: cnkPkg.version })
  const uds = new UdsClient(sockPath())
  const daemon = new DaemonClient(uds)

  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    useMouse: false,
  })

  // opentui owns terminal setup/teardown — alt-screen, raw mode, restore on exit.
  // The Ink-era alt-screen-buffer manual escape writes (PR #416) are now redundant.
  createRoot(renderer).render(React.createElement(App, { daemon }))

  // Wait for explicit user-driven quit. opentui exposes the renderer's lifecycle
  // promise; the App's quit handler calls renderer.destroy() which resolves it.
  await new Promise<void>((resolve) => {
    renderer.on?.('destroyed', resolve)
  })

  await daemon.close()
}
```

Note: `renderer.on?.('destroyed', resolve)` uses optional chaining because the exact event name is verified at task time — if opentui's event emitter exposes a different name (`'exit'`, `'close'`), substitute it. The README example for `createCliRenderer` is canonical; cross-check before committing.

- [ ] **Step 4: Run cli-boot test to confirm it still passes**

```bash
cd packages/cnkcli && npx vitest run tests/cli-boot.test.ts
```

Expected: PASS. The test imports the same modules cli.ts now uses.

- [ ] **Step 5: Build the workspace**

```bash
cd ../.. && npm run -ws build 2>&1 | tail -10
```

Expected: cnkcli build will FAIL because `App.tsx` still imports from `ink`. Capture the error message — it should be `Cannot find module 'ink'` from `App.tsx`. The boot in `cli.ts` itself compiles.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/cli.ts packages/cnkcli/tests/cli-boot.test.ts
git commit -m "feat(cnkcli): boot via createCliRenderer + createRoot"
```

---

### Task 3: Port Statusline to opentui

**Files:**
- Modify: `packages/cnkcli/src/ui/Statusline.tsx`
- Test: `packages/cnkcli/tests/ui/Statusline.test.tsx` (create or rewrite)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/ui/Statusline.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { render } from '@opentui/react/test-utils'
import React from 'react'
import { Statusline } from '../../src/ui/Statusline.js'
import type { SubRow } from '../../src/hooks/useSubagents.js'

const row: SubRow = {
  subagentId: '1597e6d4-0718-4968-9f27-e19197bf9845',
  adapter: 'claude-code',
  phase: 'thinking',
  wallSec: 8,
  startedAtMs: Date.now() - 8000,
}

describe('Statusline (opentui)', () => {
  it('renders aggregate row: N active, Σ wall, daemon✓, active=<agent>', () => {
    const { lastFrame } = render(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" />,
    )
    const frame = lastFrame()
    expect(frame).toContain('1 active')
    expect(frame).toContain('8s')
    expect(frame).toContain('daemon✓')
    expect(frame).toContain('active=claude-code')
  })

  it('renders 0 active + daemon✗ when daemonOk=false', () => {
    const { lastFrame } = render(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} />,
    )
    const frame = lastFrame()
    expect(frame).toContain('0 active')
    expect(frame).toContain('daemon✗')
    expect(frame).toContain('active=(none)')
  })

  it('renders selected detail row: short-id, adapter, phase glyph, wall', () => {
    const { lastFrame } = render(
      <Statusline rows={[row]} selected={row} daemonOk={true} activeAgent="claude-code" />,
    )
    const frame = lastFrame()
    expect(frame).toContain('1597')
    expect(frame).toContain('claude-code')
    expect(frame).toContain('8s')
  })
})
```

The exact import path `@opentui/react/test-utils` is read from the `test-utils.ts` listed in the opentui-react package source tree. If the actual entry is `@opentui/react/testing` or similar, substitute. `lastFrame()` is the common-shape test util in TUI testing libs (ink-testing-library uses the same name).

- [ ] **Step 2: Run test to verify it fails**

```bash
cd packages/cnkcli && npx vitest run tests/ui/Statusline.test.tsx
```

Expected: FAIL — Statusline still imports from `ink`.

- [ ] **Step 3: Rewrite `packages/cnkcli/src/ui/Statusline.tsx`**

Replace the entire file with:

```tsx
import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: string | null
}

export function Statusline({
  rows,
  selected,
  daemonOk,
  activeAgent,
}: StatuslineProps): React.ReactElement {
  const totalWall = rows.reduce((sum, r) => sum + r.wallSec, 0)
  const daemonGlyph = daemonOk ? 'daemon✓' : 'daemon✗'
  const activeLabel = activeAgent ?? '(none)'

  const aggregate = `cnk · ${rows.length} active · Σ ${humanizeSeconds(totalWall)} wall · ${daemonGlyph} · active=${activeLabel}`

  return (
    <box flexDirection="column">
      <text>{aggregate}</text>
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

- [ ] **Step 4: Run test to verify pass**

```bash
cd packages/cnkcli && npx vitest run tests/ui/Statusline.test.tsx
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Statusline.tsx packages/cnkcli/tests/ui/Statusline.test.tsx
git commit -m "feat(cnkcli): port Statusline to opentui"
```

---

### Task 4: Composer component (replaces Prompt)

**Files:**
- Create: `packages/cnkcli/src/ui/Composer.tsx`
- Test: `packages/cnkcli/tests/ui/Composer.test.tsx` (create)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/ui/Composer.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest'
import { render, fireKey } from '@opentui/react/test-utils'
import React from 'react'
import { Composer } from '../../src/ui/Composer.js'

describe('Composer (opentui)', () => {
  it('renders the prompt indicator and active-agent label', () => {
    const { lastFrame } = render(
      <Composer activeAgent="claude-code" history={[]} onSubmit={vi.fn()} disabled={false} />,
    )
    const frame = lastFrame()
    expect(frame).toContain('claude-code')
    expect(frame).toContain('>')
  })

  it('appends keypresses to buffer + fires onSubmit on Enter with full buffer', async () => {
    const onSubmit = vi.fn()
    const { typeText, fireKey: pressKey } = render(
      <Composer activeAgent="claude-code" history={[]} onSubmit={onSubmit} disabled={false} />,
    )
    typeText('hello world')
    pressKey({ name: 'return' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith('hello world')
  })

  it('does NOT fire onSubmit when disabled', () => {
    const onSubmit = vi.fn()
    const { typeText, fireKey: pressKey } = render(
      <Composer activeAgent="claude-code" history={[]} onSubmit={onSubmit} disabled={true} />,
    )
    typeText('hi')
    pressKey({ name: 'return' })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('cycles history with ArrowUp / ArrowDown', () => {
    const onSubmit = vi.fn()
    const { lastFrame, fireKey: pressKey } = render(
      <Composer
        activeAgent="claude-code"
        history={['first', 'second', 'third']}
        onSubmit={onSubmit}
        disabled={false}
      />,
    )
    pressKey({ name: 'up' })
    expect(lastFrame()).toContain('third')
    pressKey({ name: 'up' })
    expect(lastFrame()).toContain('second')
    pressKey({ name: 'down' })
    expect(lastFrame()).toContain('third')
  })

  it('Alt+Enter inserts newline rather than submitting', () => {
    const onSubmit = vi.fn()
    const { typeText, fireKey: pressKey, lastFrame } = render(
      <Composer activeAgent="claude-code" history={[]} onSubmit={onSubmit} disabled={false} />,
    )
    typeText('line 1')
    pressKey({ name: 'return', meta: true })
    typeText('line 2')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(lastFrame()).toMatch(/line 1[\s\S]*line 2/)
  })
})
```

The `typeText` / `fireKey` helpers are common in TUI test libs; consult `@opentui/react/test-utils` exports at task time. If they're named differently (e.g. `press`, `input`), substitute throughout.

- [ ] **Step 2: Run test to verify failure**

```bash
cd packages/cnkcli && npx vitest run tests/ui/Composer.test.tsx
```

Expected: FAIL — module not found, Composer doesn't exist.

- [ ] **Step 3: Implement `packages/cnkcli/src/ui/Composer.tsx`**

```tsx
import React, { useRef, useState } from 'react'
import { useKeyboard } from '@opentui/react'

export interface ComposerProps {
  activeAgent: string | null
  history: string[]
  onSubmit: (text: string) => void | Promise<void>
  disabled: boolean
}

/**
 * Bottom-anchored input. Buffer mirrored to a useRef so paste-batch and
 * Enter handler read the up-to-date value without React reconciliation
 * race (pattern from PR #411 cnkcli Prompt.tsx).
 */
export function Composer({
  activeAgent,
  history,
  onSubmit,
  disabled,
}: ComposerProps): React.ReactElement {
  const [buf, setBuf] = useState('')
  const bufRef = useRef('')
  const [histIdx, setHistIdx] = useState<number | null>(null)

  const writeBuf = (next: string): void => {
    bufRef.current = next
    setBuf(next)
  }

  useKeyboard((key) => {
    if (disabled) return
    if (key.name === 'return' && !key.meta) {
      const text = bufRef.current.trim()
      if (text.length === 0) return
      writeBuf('')
      setHistIdx(null)
      void onSubmit(text)
      return
    }
    if (key.name === 'return' && key.meta) {
      // Alt+Enter — insert newline rather than submit.
      writeBuf(bufRef.current + '\n')
      return
    }
    if (key.name === 'up') {
      if (history.length === 0) return
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1)
      setHistIdx(next)
      writeBuf(history[next] ?? '')
      return
    }
    if (key.name === 'down') {
      if (histIdx === null) return
      const next = histIdx + 1
      if (next >= history.length) {
        setHistIdx(null)
        writeBuf('')
      } else {
        setHistIdx(next)
        writeBuf(history[next] ?? '')
      }
      return
    }
    if (key.name === 'backspace') {
      writeBuf(bufRef.current.slice(0, -1))
      return
    }
    if (key.sequence && key.sequence.length === 1 && !key.ctrl && !key.meta) {
      writeBuf(bufRef.current + key.sequence)
    }
  })

  const agentLabel = activeAgent ?? '(none)'
  return (
    <box flexDirection="column">
      <text>
        [{agentLabel}] {'>'} {buf}
        <span backgroundColor="white"> </span>
      </text>
    </box>
  )
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
cd packages/cnkcli && npx vitest run tests/ui/Composer.test.tsx
```

Expected: PASS, 5 tests. If `key.name`, `key.meta`, or `key.sequence` shapes differ from opentui's actual KeyEvent type, adjust the predicates — but the test contract (submit on Enter, no submit on disabled, history cycle, Alt+Enter newline) stays.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Composer.tsx packages/cnkcli/tests/ui/Composer.test.tsx
git commit -m "feat(cnkcli): Composer component (bottom-anchored, useRef buf, history)"
```

---

### Task 5: LiveTail component (replaces TailPane)

**Files:**
- Create: `packages/cnkcli/src/ui/LiveTail.tsx`
- Test: `packages/cnkcli/tests/ui/LiveTail.test.tsx` (create)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/ui/LiveTail.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest'
import { render } from '@opentui/react/test-utils'
import React from 'react'
import { LiveTail } from '../../src/ui/LiveTail.js'
import type { AgentEvent } from '../../src/render/types.js'

const evt = (overrides: Partial<AgentEvent>): AgentEvent =>
  ({ type: 'message', text: 'hi' }) as AgentEvent

describe('LiveTail (opentui)', () => {
  it('renders prompt to select a subagent when subagentId is null', () => {
    const { lastFrame } = render(<LiveTail events={[]} subagentId={null} />)
    expect(lastFrame()).toContain('select')
  })

  it('renders the last MAX_TAIL_ROWS events when a subagent is selected', () => {
    const events: AgentEvent[] = Array.from({ length: 20 }, (_, i) =>
      ({ type: 'message', text: `event ${i}` }) as AgentEvent,
    )
    const { lastFrame } = render(<LiveTail events={events} subagentId="abc" />)
    const frame = lastFrame()
    // Tail should bound at 10 rows — event 0 truncated, event 19 present.
    expect(frame).toContain('event 19')
    expect(frame).not.toContain('event 0')
  })

  it('summarizes each event type to a single readable line', () => {
    const events: AgentEvent[] = [
      { type: 'subagent_started', agent: 'claude-code', cwd: '/x' } as AgentEvent,
      { type: 'tool_call', name: 'Read', callId: 'c1' } as AgentEvent,
      { type: 'message', text: 'reply' } as AgentEvent,
      { type: 'done', summary: 'ok' } as AgentEvent,
    ]
    const { lastFrame } = render(<LiveTail events={events} subagentId="abc" />)
    const frame = lastFrame()
    expect(frame).toContain('subagent_started')
    expect(frame).toContain('tool_call Read')
    expect(frame).toContain('reply')
    expect(frame).toContain('done')
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
cd packages/cnkcli && npx vitest run tests/ui/LiveTail.test.tsx
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement `packages/cnkcli/src/ui/LiveTail.tsx`**

```tsx
import React from 'react'
import type { AgentEvent } from '../render/types.js'

const MAX_TAIL_ROWS = 10

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

function summarize(e: AgentEvent): string {
  switch (e.type) {
    case 'subagent_started':
      return `subagent_started agent=${e.agent} cwd=${e.cwd}`
    case 'thought':
      return `thought: ${(e.text ?? '').slice(0, 200)}`
    case 'message':
      return `message: ${(e.text ?? '').slice(0, 200)}`
    case 'tool_call':
      return `tool_call ${e.name ?? '?'} (${e.callId})`
    case 'tool_result':
      return `tool_result (${e.callId})`
    case 'agent_init_started':
      return 'agent_init_started'
    case 'agent_init_ok':
      return 'agent_init_ok'
    case 'agent_init_failed':
      return `agent_init_failed: ${e.reason ?? ''}`
    case 'usage':
      return 'usage'
    case 'done':
      return `done: ${e.summary ?? ''}`.slice(0, 200)
    case 'error':
      return `error: ${e.message ?? ''}`.slice(0, 200)
    default:
      return JSON.stringify(e).slice(0, 200)
  }
}

/**
 * Bounded inline live tail — last MAX_TAIL_ROWS events for the selected
 * subagent. No border, no flexGrow — fixed-row block above statusline.
 * Structurally cannot stretch into empty space (the bug class fixed).
 */
export function LiveTail({ events, subagentId }: LiveTailProps): React.ReactElement {
  if (subagentId === null) {
    return (
      <box flexDirection="column">
        <text>select a subagent (Tab → AgentPicker, or j/k in picker)</text>
      </box>
    )
  }
  const tail = events.slice(-MAX_TAIL_ROWS)
  return (
    <box flexDirection="column">
      {tail.map((e, i) => (
        <text key={i}>{summarize(e)}</text>
      ))}
    </box>
  )
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
cd packages/cnkcli && npx vitest run tests/ui/LiveTail.test.tsx
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/LiveTail.tsx packages/cnkcli/tests/ui/LiveTail.test.tsx
git commit -m "feat(cnkcli): LiveTail component (bounded, no border, replaces TailPane)"
```

---

### Task 6: AgentPicker modal

**Files:**
- Create: `packages/cnkcli/src/ui/AgentPicker.tsx`
- Test: `packages/cnkcli/tests/ui/AgentPicker.test.tsx` (create)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/ui/AgentPicker.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest'
import { render } from '@opentui/react/test-utils'
import React from 'react'
import { AgentPicker } from '../../src/ui/AgentPicker.js'
import { ADAPTER_NAMES } from '../../src/daemon/adapters.js'

describe('AgentPicker (opentui)', () => {
  it('renders one row per adapter', () => {
    const { lastFrame } = render(
      <AgentPicker selected={null} onSelect={vi.fn()} onCancel={vi.fn()} />,
    )
    const frame = lastFrame()
    for (const name of ADAPTER_NAMES) {
      expect(frame).toContain(name)
    }
  })

  it('marks the currently active adapter with a glyph', () => {
    const { lastFrame } = render(
      <AgentPicker selected="codex" onSelect={vi.fn()} onCancel={vi.fn()} />,
    )
    const frame = lastFrame()
    // The active marker (►) precedes the active name.
    expect(frame).toMatch(/►\s*codex/)
  })

  it('calls onSelect(name) when Enter pressed on highlighted row', () => {
    const onSelect = vi.fn()
    const { fireKey } = render(
      <AgentPicker selected={null} onSelect={onSelect} onCancel={vi.fn()} />,
    )
    fireKey({ name: 'down' })
    fireKey({ name: 'return' })
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith(ADAPTER_NAMES[1])
  })

  it('calls onCancel when Escape pressed', () => {
    const onCancel = vi.fn()
    const { fireKey } = render(
      <AgentPicker selected={null} onSelect={vi.fn()} onCancel={onCancel} />,
    )
    fireKey({ name: 'escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
cd packages/cnkcli && npx vitest run tests/ui/AgentPicker.test.tsx
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement `packages/cnkcli/src/ui/AgentPicker.tsx`**

```tsx
import React, { useState } from 'react'
import { useKeyboard } from '@opentui/react'
import { ADAPTER_NAMES, type AdapterName } from '../daemon/adapters.js'

export interface AgentPickerProps {
  selected: AdapterName | null
  onSelect: (name: AdapterName) => void
  onCancel: () => void
}

export function AgentPicker({ selected, onSelect, onCancel }: AgentPickerProps): React.ReactElement {
  const initialIdx = selected ? Math.max(0, ADAPTER_NAMES.indexOf(selected)) : 0
  const [idx, setIdx] = useState(initialIdx)

  useKeyboard((key) => {
    if (key.name === 'escape') {
      onCancel()
      return
    }
    if (key.name === 'return') {
      onSelect(ADAPTER_NAMES[idx])
      return
    }
    if (key.name === 'up' || key.sequence === 'k') {
      setIdx((i) => Math.max(0, i - 1))
      return
    }
    if (key.name === 'down' || key.sequence === 'j') {
      setIdx((i) => Math.min(ADAPTER_NAMES.length - 1, i + 1))
    }
  })

  return (
    <box flexDirection="column" padding={1}>
      <text>select adapter (j/k or ↑/↓, Enter to pick, Esc to cancel):</text>
      {ADAPTER_NAMES.map((name, i) => {
        const isHighlighted = i === idx
        const isActive = name === selected
        const cursor = isHighlighted ? '►' : ' '
        const activeMark = isActive ? '·' : ' '
        return (
          <text key={name}>
            {cursor} {activeMark} {name}
          </text>
        )
      })}
    </box>
  )
}
```

Verify the `ADAPTER_NAMES` export in `packages/cnkcli/src/daemon/adapters.ts` is an array (or array-like) of `AdapterName`. If it is currently exported only as a TypeScript union type, add a named `ADAPTER_NAMES` constant in that file as part of this task:

```ts
// packages/cnkcli/src/daemon/adapters.ts
export const ADAPTER_NAMES = [
  'claude-code',
  'codex',
  'gemini',
  'opencode',
  'antigravity',
] as const
export type AdapterName = (typeof ADAPTER_NAMES)[number]
```

- [ ] **Step 4: Run test to verify pass**

```bash
cd packages/cnkcli && npx vitest run tests/ui/AgentPicker.test.tsx
```

Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/AgentPicker.tsx packages/cnkcli/tests/ui/AgentPicker.test.tsx packages/cnkcli/src/daemon/adapters.ts
git commit -m "feat(cnkcli): AgentPicker modal component"
```

---

### Task 7: Rewrite App composition

**Files:**
- Modify: `packages/cnkcli/src/ui/App.tsx` (full rewrite)
- Test: `packages/cnkcli/tests/ui/App.test.tsx` (create or rewrite)

- [ ] **Step 1: Write the failing test**

Create `packages/cnkcli/tests/ui/App.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest'
import { render, fireKey } from '@opentui/react/test-utils'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'

function fakeDaemon(): DaemonClient {
  return {
    dispatch: vi.fn().mockResolvedValue('00000000-aaaa-bbbb-cccc-000000000000'),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaemonClient
}

describe('App composition (opentui)', () => {
  it('renders statusline + composer at bottom on first mount', () => {
    const { lastFrame } = render(<App daemon={fakeDaemon()} />)
    const frame = lastFrame()
    expect(frame).toContain('cnk')
    expect(frame).toContain('daemon')
    expect(frame).toContain('>')
  })

  it('opens AgentPicker on Tab', () => {
    const { lastFrame, fireKey: pressKey } = render(<App daemon={fakeDaemon()} />)
    pressKey({ name: 'tab' })
    expect(lastFrame()).toContain('select adapter')
  })

  it('closes AgentPicker on Esc', () => {
    const { lastFrame, fireKey: pressKey } = render(<App daemon={fakeDaemon()} />)
    pressKey({ name: 'tab' })
    pressKey({ name: 'escape' })
    expect(lastFrame()).not.toContain('select adapter')
  })

  it('does NOT render a persistent Sidebar (structural fix)', () => {
    const { lastFrame } = render(<App daemon={fakeDaemon()} />)
    const frame = lastFrame()
    expect(frame).not.toContain('active (')
  })

  it('quits via /quit slash command', () => {
    const daemon = fakeDaemon()
    const { typeText, fireKey: pressKey } = render(<App daemon={daemon} />)
    typeText('/quit')
    pressKey({ name: 'return' })
    expect(daemon.close).toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Run test to verify failure**

```bash
cd packages/cnkcli && npx vitest run tests/ui/App.test.tsx
```

Expected: FAIL — `App.tsx` still imports from `ink` so the import itself blows up.

- [ ] **Step 3: Rewrite `packages/cnkcli/src/ui/App.tsx`**

```tsx
import React, { useState } from 'react'
import { useKeyboard, useRenderer } from '@opentui/react'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Composer } from './Composer.js'
import { LiveTail } from './LiveTail.js'
import { Statusline } from './Statusline.js'
import { AgentPicker } from './AgentPicker.js'
import { useSubagents } from '../hooks/useSubagents.js'
import { useTail } from '../hooks/useTail.js'
import { readActiveAgent, writeActiveAgent } from '../state/active-agent.js'
import { readHistory, appendHistory } from '../state/history.js'
import { parseSlash } from '../slash/parser.js'
import { runHandler, type HandlerContext } from '../slash/handlers.js'
import type { AdapterName } from '../daemon/adapters.js'
import type { DaemonClient, NotifyTarget } from '../daemon/client.js'

/**
 * Daemon's trust boundary rejects dispatch w/o notify[] (zero-token-burn).
 * cnkcli watches JSONL directly via fs.watch so doesn't need the notify
 * file's contents — this default exists purely to satisfy the RPC
 * contract. Path is unique per dispatch (UUID) and lives in $TMPDIR; OS
 * cleans it up.
 */
function defaultNotify(): NotifyTarget[] {
  return [{ kind: 'file', path: path.join(tmpdir(), `cnkcli-notify-${randomUUID()}.json`) }]
}

export interface AppProps {
  daemon: DaemonClient
}

type Modal = null | 'agent-picker' | 'help'

export function App({ daemon }: AppProps): React.ReactElement {
  const renderer = useRenderer()
  const rows = useSubagents()
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [activeAgent, setActiveAgent] = useState<AdapterName | null>(readActiveAgent)
  const [history, setHistory] = useState<string[]>(readHistory)
  const [log, setLog] = useState<string[]>([])
  const [modal, setModal] = useState<Modal>(null)

  const selected = rows[selectedIdx] ?? null
  const tail = useTail(selected?.subagentId ?? null)

  useKeyboard((key) => {
    if (modal !== null) return // modals handle their own input
    if (key.name === 'tab') {
      setModal('agent-picker')
      return
    }
    if (key.name === 'down' && rows.length > 0) {
      setSelectedIdx((i) => Math.min(rows.length - 1, i + 1))
    }
    if (key.name === 'up' && rows.length > 0) {
      setSelectedIdx((i) => Math.max(0, i - 1))
    }
  })

  const ctx: HandlerContext = {
    setActiveAgent: (n) => {
      setActiveAgent(n)
      writeActiveAgent(n)
    },
    dispatch: async (agent, intent) =>
      daemon.dispatch({ agent, intent, cwd: process.cwd(), notify: defaultNotify() }),
    cancel: async (id) => daemon.cancel(id),
    quit: () => {
      void daemon.close().finally(() => renderer.destroy?.())
    },
    showHelp: () => setModal('help'),
    log: (msg) => setLog((prev) => [...prev.slice(-19), msg]),
  }

  const onSubmit = async (text: string): Promise<void> => {
    appendHistory(text)
    setHistory((h) => [...h, text])
    const slash = parseSlash(text)
    if (slash) {
      await runHandler(slash, ctx)
      return
    }
    if (!activeAgent) {
      ctx.log('no active agent. Tab to pick one.')
      return
    }
    try {
      const id = await daemon.dispatch({
        agent: activeAgent,
        intent: text,
        cwd: process.cwd(),
        notify: defaultNotify(),
      })
      ctx.log(`dispatched ${id}`)
    } catch (e) {
      ctx.log(`dispatch error: ${(e as Error).message}`)
    }
  }

  return (
    <box flexDirection="column">
      <LiveTail events={tail} subagentId={selected?.subagentId ?? null} />
      <Statusline
        rows={rows}
        selected={selected}
        daemonOk={true}
        activeAgent={activeAgent}
      />
      <Composer
        activeAgent={activeAgent}
        onSubmit={onSubmit}
        history={history}
        disabled={modal !== null}
      />
      {log.length > 0 ? (
        <box flexDirection="column">
          {log.slice(-3).map((l, i) => (
            <text key={i}>{l}</text>
          ))}
        </box>
      ) : null}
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
          <text>  Tab            open agent picker</text>
          <text>  ↑/↓            navigate active subagent list</text>
          <text>  Enter          submit prompt</text>
          <text>  Alt+Enter      newline in composer</text>
          <text>  ↑/↓ in prompt  cycle history</text>
          <text>  /quit          exit cnkcli</text>
          <text> </text>
          <text>press q or Esc to close</text>
        </box>
      ) : null}
    </box>
  )
}
```

- [ ] **Step 4: Run test to verify pass**

```bash
cd packages/cnkcli && npx vitest run tests/ui/App.test.tsx
```

Expected: PASS, 5 tests.

- [ ] **Step 5: Build the workspace cleanly**

```bash
cd ../.. && npm run -ws build 2>&1 | tail -10
```

Expected: SUCCESS. All packages build. If TypeScript complains about `useRenderer` or other opentui hook return types, narrow the type at the call site rather than `any`-casting.

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/tests/ui/App.test.tsx
git commit -m "feat(cnkcli): App composition on opentui (Sidebar removed, AgentPicker modal)"
```

---

### Task 8: Delete dead Ink files + adapt integration test

**Files:**
- Remove: `packages/cnkcli/src/ui/Sidebar.tsx`
- Remove: `packages/cnkcli/src/ui/TailPane.tsx`
- Remove: `packages/cnkcli/src/ui/Prompt.tsx`
- Remove: `packages/cnkcli/tests/ui/Sidebar.test.tsx` (if exists)
- Remove: `packages/cnkcli/tests/ui/TailPane.test.tsx` (if exists)
- Remove: `packages/cnkcli/tests/ui/Prompt.test.tsx` (if exists)
- Modify: `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx`

- [ ] **Step 1: Inventory the dead files**

```bash
cd packages/cnkcli && ls tests/ui/ src/ui/
```

Note which of `Sidebar.tsx`, `TailPane.tsx`, `Prompt.tsx` and their tests exist.

- [ ] **Step 2: Delete the dead source files**

```bash
git rm src/ui/Sidebar.tsx src/ui/TailPane.tsx src/ui/Prompt.tsx 2>/dev/null || true
git rm tests/ui/Sidebar.test.tsx tests/ui/TailPane.test.tsx tests/ui/Prompt.test.tsx 2>/dev/null || true
```

The `|| true` handles cases where one of the tests didn't exist in the first place. After running, `git status` should show the deletions staged.

- [ ] **Step 3: Rewrite the integration test**

Open `packages/cnkcli/tests/integration/app-dispatch-e2e.test.tsx` and replace its contents with:

```tsx
import { describe, it, expect, vi } from 'vitest'
import { render, fireKey, typeText } from '@opentui/react/test-utils'
import React from 'react'
import { App } from '../../src/ui/App.js'
import type { DaemonClient } from '../../src/daemon/client.js'

/**
 * End-to-end: drives App composition through opentui's test renderer
 * against a fake daemon. Asserts dispatch flows produce no rendering
 * warnings + that the `dispatched <uuid>` log line appears in the
 * frame. The "real daemon" version that ran in PR #411 is preserved
 * via the same APIs — swapping the fake for a real DaemonClient
 * still works because the test harness only sees public methods.
 */

function fakeDaemon(): DaemonClient {
  return {
    dispatch: vi.fn().mockResolvedValue('11111111-2222-3333-4444-555555555555'),
    cancel: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DaemonClient
}

describe('App e2e via opentui test renderer', () => {
  it('typing a non-slash prompt with active-agent set dispatches + logs the id', async () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const daemon = fakeDaemon()
    const { lastFrame, fireKey: pressKey, typeText: enterText } = render(
      <App daemon={daemon} />,
    )

    // Pick adapter via the agent picker.
    pressKey({ name: 'tab' })
    pressKey({ name: 'return' }) // claude-code is row 0
    enterText('hello world')
    pressKey({ name: 'return' })

    // Allow async dispatch promise to flush.
    await new Promise((r) => setTimeout(r, 50))

    expect(daemon.dispatch).toHaveBeenCalledTimes(1)
    expect(lastFrame()).toContain('dispatched 11111111')
    expect(consoleErr).not.toHaveBeenCalled()
    consoleErr.mockRestore()
  })
})
```

- [ ] **Step 4: Run the full cnkcli test suite**

```bash
npx vitest run
```

Expected: every test passes; no `Cannot find module 'ink'` anywhere; no React warnings. If a leftover non-UI test imports `ink` or `ink-testing-library`, fix the import.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(cnkcli): remove Ink files; rewrite e2e on opentui test renderer"
```

---

### Task 9: Update package docs + verify install path

**Files:**
- Modify: `packages/cnkcli/README.md`
- Modify: `CHANGELOG.md` (repo root)

- [ ] **Step 1: Open `packages/cnkcli/README.md`**

Find any references to Ink, `ink-testing-library`, `Sidebar`, `TailPane`, or `Prompt`. Replace with the new component names (`Composer`, `LiveTail`, `AgentPicker`) and update the install/diagrams.

If the existing README has an architecture diagram, update it to reflect the bottom-anchored layout:

```
┌────────────────────────────────────────┐
│ LiveTail (last 10 events, no border)   │  ← bounded inline tail
├────────────────────────────────────────┤
│ cnk · N active · Σ Ns wall · daemon✓   │  ← Statusline
│ <selected-id> · <adapter> · <phase> ·  │
├────────────────────────────────────────┤
│ [agent] > <buffer>_                     │  ← Composer
└────────────────────────────────────────┘
```

- [ ] **Step 2: Add CHANGELOG entry**

Open `CHANGELOG.md` at the repo root. Add under the most-recent `## [Unreleased]` (or create one) section:

```markdown
### Changed

- **cnkcli:** Renderer rewritten on OpenTUI (`@opentui/core` + `@opentui/react`). Persistent sidebar removed; agent selection now lives in a modal picker (Tab to open). Fixes the sparse-bordered-Box ghost-render layout class observed on Ink. Phase 1 of the OpenTUI rewrite — scrollback emission (P2) and streaming controller (P3) tracked separately.
```

- [ ] **Step 3: Re-install + relink cnkcli + smoke-run**

```bash
cd ../.. && npm install
npm run -ws build
cd packages/cnkcli && npm link
which cnkcli
```

Expected: `which cnkcli` resolves to a path under `~/.nvm/.../bin/cnkcli`.

- [ ] **Step 4: Headless smoke**

```bash
timeout 1 node packages/cnkcli/dist/main.js < /dev/null 2>&1 | head -20
```

Expected: TUI boots, prints initial frame (statusline + composer prompt), then errors out on raw-mode-not-tty (non-TTY stdin). The error is acceptable; what matters is the frame renders without React/opentui warnings.

If the frame contains stretched bordered boxes — STOP. The structural fix did not land. Re-check Task 7's App.tsx (it must not have `borderStyle` on any flexGrow=1 child).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/README.md CHANGELOG.md
git commit -m "docs(cnkcli): README + CHANGELOG for OpenTUI rewrite (Phase 1)"
```

---

### Task 10: Final verification + PR

**Files:** none modified — verification + PR creation only.

- [ ] **Step 1: Full repo build + test**

```bash
cd /Users/sanchaymittal/github/chanakya/.claude/worktrees/stoic-feistel-0ccbff
npm run -ws build && npm run -ws test 2>&1 | tail -30
```

Expected: all builds succeed, all tests pass. The pre-existing race-28 baseline flake in `packages/cnk/` is unrelated to cnkcli; ignore it but capture the test totals.

- [ ] **Step 2: Push branch**

```bash
git push -u origin <branch-name>
```

Use whichever branch the implementer is on (the recommended workflow puts this work on a branch named `feat/cnkcli-opentui-p1`).

- [ ] **Step 3: Open PR**

```bash
gh pr create --title "feat(cnkcli): OpenTUI rewrite Phase 1 — renderer parity" --body "$(cat <<'EOF'
## Summary

- Replaces Ink/React rendering with `@opentui/core` + `@opentui/react`.
- Removes persistent Sidebar (source of the ghost-border layout class observed in user screenshot 2026-05-12).
- Agent selection moves to a modal `AgentPicker` invoked by Tab or `/codingagent`.
- Bottom-anchored layout: `LiveTail` → `Statusline` → `Composer`. No border on flex-grown children — structural fix, not a patch.
- Feature parity with prior cnkcli (PR #411 + #413 + #414 + #416 cumulative): history cycle, Alt+Enter newline, slash commands, daemon auto-spawn, focus model, defaultNotify file.
- Scrollback emission (P2) and streaming controller (P3) tracked in separate plans/PRs.

## Spec

`docs/superpowers/specs/2026-05-12-cnkcli-opentui-rewrite-design.md`

## Test plan

- [x] Component tests for Composer, Statusline, LiveTail, AgentPicker, App (via `@opentui/react/test-utils`).
- [x] Integration e2e: `tests/integration/app-dispatch-e2e.test.tsx` drives App composition end-to-end through a fake daemon.
- [x] Headless smoke: `timeout 1 node packages/cnkcli/dist/main.js < /dev/null` boots without React/opentui warnings.
- [ ] Live verify on a real terminal after merge: dispatch a long-running subagent, confirm no ghost borders and LiveTail bounded to 10 rows.
EOF
)"
```

- [ ] **Step 4: Report PR URL to user**

The PR URL is the deliverable. Paste it in the response.

---

## Self-Review

**Spec coverage check:**

| Spec section | Tasks |
|---|---|
| §1 Two-region architecture (codex pattern) | Architecture context only in P1; P2 implements scrollback. P1 ships inline-viewport-only layout (Tasks 4, 5, 7). |
| §2 Why OpenTUI (Zig core + React reconciler) | Task 1 (dep swap) + Task 2 (boot). |
| §4 Components — Composer | Task 4. |
| §4 Components — Statusline | Task 3. |
| §4 Components — LiveTail | Task 5. |
| §4 Components — AgentPicker | Task 6. |
| §4 Components — App (Sidebar removed) | Task 7. |
| §5 Data flow (cnk daemon JSONL → fs.watch → state → render) | Hooks carry over unchanged; verified by Task 8 integration test. |
| §7 Error handling — non-TTY guard | Tested in Task 9 Step 4 smoke. |
| §7 Error handling — terminal-too-small | Deferred to P2 (codex pattern); P1 inherits opentui's default. |
| §7 Error handling — DECSTBM fallback | Out of scope for P1 (no DECSTBM emission yet). |
| §7 Error handling — fs.watch error / daemon disconnect | Hooks carry over unchanged. |
| §8 Testing layers | Tasks 3-7 component tests + Task 8 e2e. |
| §10 Migration — remove Ink, add opentui | Task 1 + Task 8. |
| §10 Migration — bin path stable | Task 9 Step 3 verifies. |
| §10 Migration — docs update | Task 9. |

P2 + P3 are explicitly out of scope, per the spec's phasing §9. Plan covers all P1 requirements.

**Placeholder scan:** No TBDs. Every code block contains compilable code. The two acknowledged unknowns are the exact opentui `KeyEvent` shape and the `@opentui/react/test-utils` export names — both are read from the live README at task time and named explicitly in the task ("if shape differs, adjust") so the implementer knows to verify rather than guess.

**Type consistency:** `ADAPTER_NAMES` is introduced in Task 6 and used in Task 6 + Task 7. `AdapterName` type is re-exported from `daemon/adapters.ts` already. `DaemonClient` interface used in Task 7 + Task 8 matches the existing `packages/cnkcli/src/daemon/client.ts` shape (verified via package source). `SubRow` and `AgentEvent` types unchanged.

**Scope check:** P1 alone is ~600-900 LOC across 10 tasks. Each task is independently testable + committable. Single PR feasible. P2 and P3 are explicitly out of scope and have their own future plans.
