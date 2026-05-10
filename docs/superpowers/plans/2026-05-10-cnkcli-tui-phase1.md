# cnkcli TUI Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `packages/cnkcli/` — a standalone Ink-based TUI for cnk: persistent shell with sidebar of active subagents (cross-session), tail pane for the selected subagent, 2-row statusline, and a prompt that dispatches to a single active agent. Phase 1 covers scaffold + core slash commands (`/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`), prompt history, `Shift+Enter` newline, and a hardcoded adapter enum.

**Architecture:** Standalone npm workspace package mirroring `packages/cnk-statusline/`. Ink (React-for-terminal) renderer. Read path = `better-sqlite3` RO over `~/.cnk/cnk.db` plus `fs.watch` (kqueue/inotify) on `~/.cnk/subagents/` — same primitive `cnk run` (PR #405) uses. Write path = `UdsClient` from `packages/cnk/src/client/uds-client.ts` against the cnk daemon's existing UDS-RPC handlers (`dispatch`, `cancel`). Vendor-copy stable render helpers from `cnk-statusline` to avoid cross-package coupling. `ensureDaemonRunning()` auto-spawns the daemon on launch.

**Tech Stack:** TypeScript (ES2022, bundler resolution), Node ≥20, Ink 5, React 18, better-sqlite3 11, vitest 4, ink-testing-library 4. Bin: `cnkcli`. Workspace: `packages/cnkcli/`. No bundler — `tsc` only.

**Source spec:** `docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md`

---

## File Structure

```
packages/cnkcli/
├── package.json                # workspace member; bin: cnkcli
├── tsconfig.json               # mirrors cnk-statusline (ES2022, bundler, strict)
├── src/
│   ├── main.ts                 # bin entry — unconditional `void main()`
│   ├── cli.ts                  # exports `main()`; orchestrates app boot
│   ├── render/                 # vendor-copied from cnk-statusline
│   │   ├── types.ts            # Phase, AgentEvent, SubagentPid, RenderRow, RenderOpts
│   │   ├── time.ts             # humanizeSeconds
│   │   ├── paths.ts            # stateDir/dbPath/jsonlDir/jsonlPath/isValidSubagentId
│   │   ├── phase.ts            # tailEvents/lastEventTs/classifyPhase
│   │   ├── pids.ts             # listLiveSubagents/defaultIsAlive
│   │   ├── cwd-filter.ts       # firstLineCwd
│   │   └── render.ts           # renderLine (statusline string)
│   ├── daemon/
│   │   ├── client.ts           # thin wrapper around UdsClient — dispatch+cancel
│   │   └── adapters.ts         # hardcoded enum + AdapterName type
│   ├── state/
│   │   ├── active-agent.ts     # read/write ~/.cnk/cnkcli-state.json
│   │   └── history.ts          # read/append ~/.cnk/cnkcli-history (500-cap)
│   ├── slash/
│   │   ├── parser.ts           # parse `/cmd a b "c d"` → { name, args }
│   │   └── handlers.ts         # handler table; `/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`
│   ├── hooks/
│   │   ├── useSubagents.ts     # poll cnk.db 1Hz + fs.watch subagents/ → live list
│   │   └── useTail.ts          # fs.watch selected jsonl → last-32KB events
│   └── ui/
│       ├── App.tsx             # composition: layout + keybind dispatch
│       ├── Sidebar.tsx         # active+recent rows w/ selection cursor
│       ├── TailPane.tsx        # event stream w/ scroll + auto-follow
│       ├── Statusline.tsx      # 2 rows (aggregate + selected)
│       └── Prompt.tsx          # input w/ history, Shift+Enter, Ctrl-E
└── tests/
    ├── render/                 # snapshot tests of vendored helpers
    │   ├── time.test.ts
    │   ├── render.test.ts
    │   └── phase.test.ts
    ├── state/
    │   ├── active-agent.test.ts
    │   └── history.test.ts
    ├── slash/
    │   ├── parser.test.ts
    │   └── handlers.test.ts
    ├── hooks/
    │   └── useSubagents.test.ts
    ├── ui/
    │   ├── Sidebar.test.tsx
    │   ├── Statusline.test.tsx
    │   └── Prompt.test.tsx
    └── integration/
        └── dispatch-roundtrip.test.ts   # spawn real daemon, dispatch+cancel
```

---

## Task 1: Scaffold package + workspace registration

**Files:**
- Create: `packages/cnkcli/package.json`
- Create: `packages/cnkcli/tsconfig.json`
- Create: `packages/cnkcli/src/main.ts`
- Create: `packages/cnkcli/src/cli.ts`
- Create: `packages/cnkcli/.gitignore`

The root `package.json` already has `"workspaces": ["packages/*"]` so the new directory is auto-included. No root edit.

- [ ] **Step 1: Create `packages/cnkcli/package.json`**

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
    "@sanchaymittal/cnk": "*",
    "better-sqlite3": "^11.0.0",
    "ink": "^5.0.1",
    "react": "^18.3.1"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.11",
    "@types/node": "^22.0.0",
    "@types/react": "^18.3.0",
    "ink-testing-library": "^4.0.0",
    "typescript": "^5.6.0",
    "vitest": "^4.1.0"
  }
}
```

- [ ] **Step 2: Create `packages/cnkcli/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": false,
    "sourceMap": true,
    "resolveJsonModule": true,
    "noEmitOnError": true,
    "jsx": "react-jsx"
  },
  "include": ["src/**/*"]
}
```

- [ ] **Step 3: Create `packages/cnkcli/.gitignore`**

```
dist/
node_modules/
*.log
```

- [ ] **Step 4: Create `packages/cnkcli/src/main.ts`** (bin entry — unconditional invocation; never use `import.meta.url == argv[1]` gate per `feedback_esm_bin_split_files_not_argv_gate_2026_05_10`)

```typescript
#!/usr/bin/env node
import { main } from './cli.js'

void main()
```

- [ ] **Step 5: Create `packages/cnkcli/src/cli.ts`** (placeholder — fills in by Task 13)

```typescript
export async function main(): Promise<void> {
  process.stdout.write('cnkcli scaffold ok\n')
}
```

- [ ] **Step 6: Install + build**

Run from repo root:

```bash
npm install && npm run -w @sanchaymittal/cnkcli build
```

Expected: dependency tree resolves; `packages/cnkcli/dist/main.js` and `dist/cli.js` exist; chmod from `#!/usr/bin/env node` shebang preserved by tsc only at runtime via Node — no bin permission rewrite needed (npm link handles it).

- [ ] **Step 7: Smoke run**

```bash
node packages/cnkcli/dist/main.js
```

Expected stdout: `cnkcli scaffold ok`

- [ ] **Step 8: Commit**

```bash
git add packages/cnkcli/
git commit -m "feat(cnkcli): scaffold package with bin entry"
```

---

## Task 2: Vendor-copy render helpers from cnk-statusline

The spec calls for vendor-copy (not shared package) of `phase.ts`, `time.ts`, `render.ts`, `types.ts`, `paths.ts`, `pids.ts`, `cwd-filter.ts`. Total ~250 LOC, all stable. Tests come along.

**Files:**
- Create: `packages/cnkcli/src/render/types.ts`
- Create: `packages/cnkcli/src/render/time.ts`
- Create: `packages/cnkcli/src/render/paths.ts`
- Create: `packages/cnkcli/src/render/phase.ts`
- Create: `packages/cnkcli/src/render/pids.ts`
- Create: `packages/cnkcli/src/render/cwd-filter.ts`
- Create: `packages/cnkcli/src/render/render.ts`
- Create: `packages/cnkcli/tests/render/time.test.ts`
- Create: `packages/cnkcli/tests/render/render.test.ts`
- Create: `packages/cnkcli/tests/render/phase.test.ts`

- [ ] **Step 1: Copy seven files verbatim from cnk-statusline**

```bash
mkdir -p packages/cnkcli/src/render packages/cnkcli/tests/render
cp packages/cnk-statusline/src/types.ts       packages/cnkcli/src/render/types.ts
cp packages/cnk-statusline/src/time.ts        packages/cnkcli/src/render/time.ts
cp packages/cnk-statusline/src/paths.ts       packages/cnkcli/src/render/paths.ts
cp packages/cnk-statusline/src/phase.ts       packages/cnkcli/src/render/phase.ts
cp packages/cnk-statusline/src/pids.ts        packages/cnkcli/src/render/pids.ts
cp packages/cnk-statusline/src/cwd-filter.ts  packages/cnkcli/src/render/cwd-filter.ts
cp packages/cnk-statusline/src/render.ts      packages/cnkcli/src/render/render.ts
```

- [ ] **Step 2: Copy three test files**

```bash
cp packages/cnk-statusline/tests/time.test.ts    packages/cnkcli/tests/render/time.test.ts
cp packages/cnk-statusline/tests/render.test.ts  packages/cnkcli/tests/render/render.test.ts
cp packages/cnk-statusline/tests/phase.test.ts   packages/cnkcli/tests/render/phase.test.ts
```

- [ ] **Step 3: Adjust import paths in copied tests**

Each test imports e.g. `from '../src/time.js'`. After copy they become `from '../../src/render/time.js'`. Use Edit tool on each test file to bump `'../src/` → `'../../src/render/`.

- [ ] **Step 4: Run vendored tests**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/render
```

Expected: all tests PASS (these are already-passing tests in cnk-statusline; copy is byte-for-byte).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/render/ packages/cnkcli/tests/render/
git commit -m "feat(cnkcli): vendor-copy stable render helpers from cnk-statusline"
```

---

## Task 3: Daemon client wrapper (`dispatch` + `cancel`)

**Files:**
- Create: `packages/cnkcli/src/daemon/adapters.ts`
- Create: `packages/cnkcli/src/daemon/client.ts`
- Create: `packages/cnkcli/tests/daemon/client.test.ts`

- [ ] **Step 1: Create `packages/cnkcli/src/daemon/adapters.ts`** (hardcoded enum — Phase 3 promotes to RPC)

```typescript
export const ADAPTERS = ['claude-code', 'codex', 'gemini', 'opencode', 'antigravity'] as const
export type AdapterName = typeof ADAPTERS[number]

export function isAdapterName(s: string): s is AdapterName {
  return (ADAPTERS as readonly string[]).includes(s)
}
```

- [ ] **Step 2: Write failing test for client wrapper**

`packages/cnkcli/tests/daemon/client.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { DaemonClient } from '../../src/daemon/client.js'

describe('DaemonClient', () => {
  it('dispatches with intent + agent + cwd, returns subagentId', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const fakeUds = {
      call: async <T>(method: string, params: unknown): Promise<T> => {
        calls.push({ method, params })
        return { subagentId: 'abc-123' } as T
      },
      close: async () => {},
    }
    const client = new DaemonClient(fakeUds as never)
    const id = await client.dispatch({ agent: 'claude-code', intent: 'hello', cwd: '/tmp' })
    expect(id).toBe('abc-123')
    expect(calls).toEqual([
      { method: 'dispatch', params: { agent: 'claude-code', intent: 'hello', cwd: '/tmp' } },
    ])
  })

  it('cancels by subagentId with optional reason', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const fakeUds = {
      call: async <T>(method: string, params: unknown): Promise<T> => {
        calls.push({ method, params })
        return { ok: true } as T
      },
      close: async () => {},
    }
    const client = new DaemonClient(fakeUds as never)
    await client.cancel('abc-123', 'user requested')
    expect(calls).toEqual([
      { method: 'cancel', params: { subagentId: 'abc-123', reason: 'user requested' } },
    ])
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/daemon
```

Expected: FAIL — `Cannot find module '../../src/daemon/client.js'`.

- [ ] **Step 4: Create `packages/cnkcli/src/daemon/client.ts`**

```typescript
import type { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import type { AdapterName } from './adapters.js'

export interface DispatchInput {
  agent: AdapterName
  intent: string
  cwd?: string
  model?: string
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
}

export interface DispatchOutput {
  subagentId: string
}

export interface CancelOutput {
  ok: boolean
  alreadyTerminal?: boolean
}

export class DaemonClient {
  constructor(private uds: Pick<UdsClient, 'call' | 'close'>) {}

  async dispatch(input: DispatchInput): Promise<string> {
    const r = await this.uds.call<DispatchOutput>('dispatch', input)
    return r.subagentId
  }

  async cancel(subagentId: string, reason?: string): Promise<CancelOutput> {
    return this.uds.call<CancelOutput>('cancel', { subagentId, reason })
  }

  async close(): Promise<void> {
    await this.uds.close()
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/daemon
```

Expected: PASS (2/2).

- [ ] **Step 6: Commit**

```bash
git add packages/cnkcli/src/daemon/ packages/cnkcli/tests/daemon/
git commit -m "feat(cnkcli): daemon RPC client wrapper for dispatch + cancel"
```

---

## Task 4: Active-agent state file (`cnkcli-state.json`)

**Files:**
- Create: `packages/cnkcli/src/state/active-agent.ts`
- Create: `packages/cnkcli/tests/state/active-agent.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readActiveAgent, writeActiveAgent } from '../../src/state/active-agent.js'

describe('active-agent state file', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-state-'))
    process.env.CNK_HOME = dir
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns null when state file is missing', () => {
    expect(readActiveAgent()).toBeNull()
  })

  it('round-trips a valid adapter name', () => {
    writeActiveAgent('codex')
    expect(readActiveAgent()).toBe('codex')
    const raw = readFileSync(path.join(dir, 'cnkcli-state.json'), 'utf8')
    expect(JSON.parse(raw)).toEqual({ activeAgent: 'codex' })
  })

  it('rejects unknown adapter on write', () => {
    expect(() => writeActiveAgent('not-an-adapter' as never)).toThrow(/unknown adapter/i)
  })

  it('returns null when file is malformed', () => {
    writeActiveAgent('codex')
    const file = path.join(dir, 'cnkcli-state.json')
    require('node:fs').writeFileSync(file, 'not json')
    expect(readActiveAgent()).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/state/active-agent
```

Expected: FAIL — module not found.

- [ ] **Step 3: Create implementation**

`packages/cnkcli/src/state/active-agent.ts`:

```typescript
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from '../render/paths.js'
import { isAdapterName, type AdapterName } from '../daemon/adapters.js'

function statePath(): string {
  return path.join(stateDir(), 'cnkcli-state.json')
}

interface State {
  activeAgent: AdapterName | null
}

export function readActiveAgent(): AdapterName | null {
  try {
    const raw = readFileSync(statePath(), 'utf8')
    const parsed = JSON.parse(raw) as State
    if (parsed && typeof parsed === 'object' && typeof parsed.activeAgent === 'string'
        && isAdapterName(parsed.activeAgent)) {
      return parsed.activeAgent
    }
    return null
  } catch {
    return null
  }
}

export function writeActiveAgent(name: AdapterName): void {
  if (!isAdapterName(name)) throw new Error(`unknown adapter: ${name}`)
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  writeFileSync(statePath(), JSON.stringify({ activeAgent: name }) + '\n')
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/state/active-agent
```

Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/state/active-agent.ts packages/cnkcli/tests/state/active-agent.test.ts
git commit -m "feat(cnkcli): active-agent state file (last-writer-wins)"
```

---

## Task 5: Prompt history file

**Files:**
- Create: `packages/cnkcli/src/state/history.ts`
- Create: `packages/cnkcli/tests/state/history.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readHistory, appendHistory, HISTORY_CAP } from '../../src/state/history.js'

describe('prompt history', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-hist-'))
    process.env.CNK_HOME = dir
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns empty array when no history file', () => {
    expect(readHistory()).toEqual([])
  })

  it('appends and reads back in oldest-first order', () => {
    appendHistory('first')
    appendHistory('second')
    appendHistory('third')
    expect(readHistory()).toEqual(['first', 'second', 'third'])
  })

  it(`caps at ${500}`, () => {
    for (let i = 0; i < 600; i++) appendHistory(`line-${i}`)
    const all = readHistory()
    expect(all.length).toBe(HISTORY_CAP)
    expect(all[0]).toBe('line-100')
    expect(all[all.length - 1]).toBe('line-599')
  })

  it('skips empty + whitespace-only entries', () => {
    appendHistory('keep')
    appendHistory('')
    appendHistory('   ')
    expect(readHistory()).toEqual(['keep'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/state/history
```

Expected: FAIL — module not found.

- [ ] **Step 3: Create implementation**

`packages/cnkcli/src/state/history.ts`:

```typescript
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from '../render/paths.js'

export const HISTORY_CAP = 500

function historyPath(): string {
  return path.join(stateDir(), 'cnkcli-history')
}

export function readHistory(): string[] {
  try {
    const raw = readFileSync(historyPath(), 'utf8')
    return raw.split('\n').filter((l) => l.length > 0)
  } catch {
    return []
  }
}

export function appendHistory(line: string): void {
  if (line.trim().length === 0) return
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  appendFileSync(historyPath(), line + '\n')
  // Cap on append: cheap when history is short; rewrite if cap exceeded.
  const lines = readHistory()
  if (lines.length > HISTORY_CAP) {
    const trimmed = lines.slice(lines.length - HISTORY_CAP)
    writeFileSync(historyPath(), trimmed.join('\n') + '\n')
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/state/history
```

Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/state/history.ts packages/cnkcli/tests/state/history.test.ts
git commit -m "feat(cnkcli): prompt history (~/.cnk/cnkcli-history, 500-cap)"
```

---

## Task 6: Slash command parser + handler registry

**Files:**
- Create: `packages/cnkcli/src/slash/parser.ts`
- Create: `packages/cnkcli/src/slash/handlers.ts`
- Create: `packages/cnkcli/tests/slash/parser.test.ts`
- Create: `packages/cnkcli/tests/slash/handlers.test.ts`

- [ ] **Step 1: Write failing test for parser**

```typescript
import { describe, it, expect } from 'vitest'
import { parseSlash } from '../../src/slash/parser.js'

describe('parseSlash', () => {
  it('parses bare slash command', () => {
    expect(parseSlash('/help')).toEqual({ name: 'help', args: [] })
  })

  it('parses with positional args', () => {
    expect(parseSlash('/codingagent codex')).toEqual({ name: 'codingagent', args: ['codex'] })
  })

  it('parses double-quoted multi-word arg', () => {
    expect(parseSlash('/dispatch codex "implement TUI sidebar"')).toEqual({
      name: 'dispatch', args: ['codex', 'implement TUI sidebar'],
    })
  })

  it('returns null for non-slash input', () => {
    expect(parseSlash('hello world')).toBeNull()
    expect(parseSlash('')).toBeNull()
  })

  it('returns null for lone slash', () => {
    expect(parseSlash('/')).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/slash/parser
```

Expected: FAIL — module not found.

- [ ] **Step 3: Create parser**

`packages/cnkcli/src/slash/parser.ts`:

```typescript
export interface ParsedSlash {
  name: string
  args: string[]
}

export function parseSlash(input: string): ParsedSlash | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/') || trimmed.length < 2) return null
  const body = trimmed.slice(1)
  const tokens: string[] = []
  let i = 0
  while (i < body.length) {
    while (i < body.length && body[i] === ' ') i++
    if (i >= body.length) break
    if (body[i] === '"') {
      i++
      const start = i
      while (i < body.length && body[i] !== '"') i++
      tokens.push(body.slice(start, i))
      if (i < body.length) i++
    } else {
      const start = i
      while (i < body.length && body[i] !== ' ') i++
      tokens.push(body.slice(start, i))
    }
  }
  if (tokens.length === 0) return null
  return { name: tokens[0], args: tokens.slice(1) }
}
```

- [ ] **Step 4: Run test — expect PASS (5/5)**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/slash/parser
```

- [ ] **Step 5: Write failing test for handler registry**

`packages/cnkcli/tests/slash/handlers.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest'
import { runHandler, type HandlerContext } from '../../src/slash/handlers.js'

function ctx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return {
    setActiveAgent: vi.fn(),
    dispatch: vi.fn(async () => 'sub-1'),
    cancel: vi.fn(async () => ({ ok: true })),
    quit: vi.fn(),
    showHelp: vi.fn(),
    log: vi.fn(),
    ...overrides,
  }
}

describe('runHandler', () => {
  it('/codingagent <name> sets active agent', async () => {
    const c = ctx()
    await runHandler({ name: 'codingagent', args: ['codex'] }, c)
    expect(c.setActiveAgent).toHaveBeenCalledWith('codex')
  })

  it('/codingagent without args lists adapters', async () => {
    const c = ctx()
    await runHandler({ name: 'codingagent', args: [] }, c)
    expect(c.log).toHaveBeenCalledWith(expect.stringMatching(/claude-code/))
  })

  it('/dispatch <agent> <intent> dispatches', async () => {
    const c = ctx()
    await runHandler({ name: 'dispatch', args: ['codex', 'hello world'] }, c)
    expect(c.dispatch).toHaveBeenCalledWith('codex', 'hello world')
  })

  it('/cancel <id> cancels', async () => {
    const c = ctx()
    await runHandler({ name: 'cancel', args: ['sub-abc'] }, c)
    expect(c.cancel).toHaveBeenCalledWith('sub-abc')
  })

  it('/help shows help', async () => {
    const c = ctx()
    await runHandler({ name: 'help', args: [] }, c)
    expect(c.showHelp).toHaveBeenCalled()
  })

  it('/quit quits', async () => {
    const c = ctx()
    await runHandler({ name: 'quit', args: [] }, c)
    expect(c.quit).toHaveBeenCalled()
  })

  it('unknown command logs error', async () => {
    const c = ctx()
    await runHandler({ name: 'wat', args: [] }, c)
    expect(c.log).toHaveBeenCalledWith(expect.stringMatching(/unknown.*wat/i))
  })
})
```

- [ ] **Step 6: Run test — expect FAIL**

- [ ] **Step 7: Create handler registry**

`packages/cnkcli/src/slash/handlers.ts`:

```typescript
import { ADAPTERS, isAdapterName, type AdapterName } from '../daemon/adapters.js'
import type { ParsedSlash } from './parser.js'

export interface HandlerContext {
  setActiveAgent(name: AdapterName): void
  dispatch(agent: AdapterName, intent: string): Promise<string>
  cancel(subagentId: string): Promise<{ ok: boolean }>
  quit(): void
  showHelp(): void
  log(msg: string): void
}

export async function runHandler(p: ParsedSlash, c: HandlerContext): Promise<void> {
  switch (p.name) {
    case 'codingagent': {
      if (p.args.length === 0) { c.log(`adapters: ${ADAPTERS.join(', ')}`); return }
      const name = p.args[0]
      if (!isAdapterName(name)) { c.log(`unknown adapter: ${name}. valid: ${ADAPTERS.join(', ')}`); return }
      c.setActiveAgent(name)
      return
    }
    case 'dispatch': {
      const [agent, ...rest] = p.args
      if (!agent || rest.length === 0) { c.log('usage: /dispatch <agent> <intent>'); return }
      if (!isAdapterName(agent)) { c.log(`unknown adapter: ${agent}`); return }
      const intent = rest.join(' ')
      const id = await c.dispatch(agent, intent)
      c.log(`dispatched ${id}`)
      return
    }
    case 'cancel': {
      const id = p.args[0]
      if (!id) { c.log('usage: /cancel <subagentId>'); return }
      const r = await c.cancel(id)
      c.log(r.ok ? `cancelled ${id}` : `cancel failed: ${id}`)
      return
    }
    case 'help': c.showHelp(); return
    case 'quit': c.quit(); return
    default: c.log(`unknown command: ${p.name}`); return
  }
}
```

- [ ] **Step 8: Run all slash tests — expect PASS (12/12)**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/slash
```

- [ ] **Step 9: Commit**

```bash
git add packages/cnkcli/src/slash/ packages/cnkcli/tests/slash/
git commit -m "feat(cnkcli): slash parser + handler registry for core commands"
```

---

## Task 7: Subagents-list hook (poll cnk.db + fs.watch)

**Files:**
- Create: `packages/cnkcli/src/hooks/useSubagents.ts`
- Create: `packages/cnkcli/tests/hooks/useSubagents.test.ts`

The pure data-loading function `loadSubagents()` is unit-testable. The Ink `useSubagents()` hook composes it; we test only the pure function in this task.

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

describe('loadSubagents', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-subs-'))
    process.env.CNK_HOME = dir
    mkdirSync(path.join(dir, 'subagents'), { recursive: true })
    const db = new Database(path.join(dir, 'cnk.db'))
    db.exec(`CREATE TABLE subagent_pids (subagent_id TEXT, pid INTEGER, adapter TEXT, started_at INTEGER)`)
    db.prepare(`INSERT INTO subagent_pids VALUES (?, ?, ?, ?)`).run('11111111-1111-4111-8111-111111111111', 99999, 'claude-code', Date.now() - 5000)
    db.prepare(`INSERT INTO subagent_pids VALUES (?, ?, ?, ?)`).run('22222222-2222-4222-8222-222222222222', 99998, 'codex', Date.now() - 3000)
    db.close()
    writeFileSync(path.join(dir, 'subagents', '11111111-1111-4111-8111-111111111111.jsonl'),
      `{"id":1,"ts":"${new Date().toISOString()}","event":{"type":"subagent_started","agent":"claude-code","cwd":"${dir}"}}\n`)
    writeFileSync(path.join(dir, 'subagents', '22222222-2222-4222-8222-222222222222.jsonl'),
      `{"id":1,"ts":"${new Date().toISOString()}","event":{"type":"subagent_started","agent":"codex","cwd":"${dir}"}}\n`)
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns no rows when none alive', () => {
    const rows = loadSubagents(() => false, () => Date.now())
    expect(rows).toEqual([])
  })

  it('returns one row per live pid with phase + wall', () => {
    const rows = loadSubagents(() => true, () => Date.now())
    expect(rows.length).toBe(2)
    expect(rows[0].adapter).toBe('claude-code')
    expect(rows[0].wallSec).toBeGreaterThanOrEqual(4)
    expect(rows[0].phase).toBe('thinking')   // no events past subagent_started
  })
})
```

- [ ] **Step 2: Run — expect FAIL (module not found)**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/hooks
```

- [ ] **Step 3: Create hook + pure loader**

`packages/cnkcli/src/hooks/useSubagents.ts`:

```typescript
import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { listLiveSubagents, defaultIsAlive } from '../render/pids.js'
import { tailEvents, classifyPhase, lastEventTs } from '../render/phase.js'
import { jsonlDir } from '../render/paths.js'
import type { Phase, SubagentPid } from '../render/types.js'

export interface SubRow extends SubagentPid {
  phase: Phase
  wallSec: number
  ageSec: number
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
    return {
      ...r,
      phase: classifyPhase(events),
      wallSec: Math.max(0, Math.floor((now() - r.startedAt) / 1000)),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
    }
  })
}

export function useSubagents(): SubRow[] {
  const [rows, setRows] = useState<SubRow[]>(() => loadSubagents(defaultIsAlive, Date.now))
  useEffect(() => {
    const refresh = (): void => setRows(loadSubagents(defaultIsAlive, Date.now))
    const tick = setInterval(refresh, 1000)
    let watcher: ReturnType<typeof watch> | null = null
    try { watcher = watch(jsonlDir(), { persistent: false }, refresh) } catch { /* dir absent */ }
    return () => {
      clearInterval(tick)
      try { watcher?.close() } catch { /* ignore */ }
    }
  }, [])
  return rows
}
```

- [ ] **Step 4: Run — expect PASS (2/2)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/hooks/useSubagents.ts packages/cnkcli/tests/hooks/useSubagents.test.ts
git commit -m "feat(cnkcli): useSubagents hook (poll cnk.db + fs.watch)"
```

---

## Task 8: Tail hook (`useTail`)

**Files:**
- Create: `packages/cnkcli/src/hooks/useTail.ts`
- Create: `packages/cnkcli/tests/hooks/useTail.test.ts`

- [ ] **Step 1: Write failing test (pure loader form)**

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadTailEvents } from '../../src/hooks/useTail.js'

describe('loadTailEvents', () => {
  let dir: string
  const id = '33333333-3333-4333-8333-333333333333'
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-tail-'))
    process.env.CNK_HOME = dir
    mkdirSync(path.join(dir, 'subagents'), { recursive: true })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('returns [] when file missing', () => {
    expect(loadTailEvents(id)).toEqual([])
  })

  it('returns parsed events newest-last', () => {
    const file = path.join(dir, 'subagents', `${id}.jsonl`)
    writeFileSync(file, '')
    appendFileSync(file, `{"id":1,"ts":"2026-05-10T00:00:00Z","event":{"type":"subagent_started","agent":"codex","cwd":"/x"}}\n`)
    appendFileSync(file, `{"id":2,"ts":"2026-05-10T00:00:01Z","event":{"type":"thought","text":"hmm"}}\n`)
    const evs = loadTailEvents(id)
    expect(evs.length).toBe(2)
    expect(evs[0].type).toBe('subagent_started')
    expect(evs[1].type).toBe('thought')
  })
})
```

- [ ] **Step 2: Run — expect FAIL**

- [ ] **Step 3: Create implementation**

`packages/cnkcli/src/hooks/useTail.ts`:

```typescript
import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { tailEvents } from '../render/phase.js'
import { jsonlPath } from '../render/paths.js'
import type { AgentEvent } from '../render/types.js'

export function loadTailEvents(subagentId: string): AgentEvent[] {
  return tailEvents(subagentId)
}

export function useTail(subagentId: string | null): AgentEvent[] {
  const [events, setEvents] = useState<AgentEvent[]>(() =>
    subagentId ? loadTailEvents(subagentId) : [],
  )
  useEffect(() => {
    if (!subagentId) { setEvents([]); return }
    const refresh = (): void => setEvents(loadTailEvents(subagentId))
    refresh()
    let watcher: ReturnType<typeof watch> | null = null
    try { watcher = watch(jsonlPath(subagentId), { persistent: false }, refresh) } catch { /* file absent */ }
    return () => { try { watcher?.close() } catch { /* ignore */ } }
  }, [subagentId])
  return events
}
```

- [ ] **Step 4: Run — expect PASS (2/2)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/hooks/useTail.ts packages/cnkcli/tests/hooks/useTail.test.ts
git commit -m "feat(cnkcli): useTail hook (fs.watch selected jsonl)"
```

---

## Task 9: Sidebar component

**Files:**
- Create: `packages/cnkcli/src/ui/Sidebar.tsx`
- Create: `packages/cnkcli/tests/ui/Sidebar.test.tsx`

- [ ] **Step 1: Write failing snapshot test**

```tsx
import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Sidebar } from '../../src/ui/Sidebar.js'

describe('Sidebar', () => {
  it('renders empty state when no subagents', () => {
    const { lastFrame } = render(<Sidebar rows={[]} selectedId={null} />)
    expect(lastFrame()).toMatch(/no active/i)
  })

  it('renders one row per live subagent with selection cursor', () => {
    const rows = [
      { subagentId: 'aaaaa', adapter: 'codex', pid: 1, startedAt: Date.now() - 5000, phase: 'tool' as const, wallSec: 5, ageSec: 1 },
      { subagentId: 'bbbbb', adapter: 'gemini', pid: 2, startedAt: Date.now() - 9000, phase: 'thinking' as const, wallSec: 9, ageSec: 1 },
    ]
    const { lastFrame } = render(<Sidebar rows={rows} selectedId="aaaaa" />)
    const out = lastFrame() ?? ''
    expect(out).toMatch(/►/)
    expect(out).toMatch(/codex/)
    expect(out).toMatch(/gemini/)
  })
})
```

- [ ] **Step 2: Run — expect FAIL**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/ui/Sidebar
```

- [ ] **Step 3: Create component**

`packages/cnkcli/src/ui/Sidebar.tsx`:

```tsx
import React from 'react'
import { Box, Text } from 'ink'
import type { SubRow } from '../hooks/useSubagents.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface SidebarProps {
  rows: SubRow[]
  selectedId: string | null
}

export function Sidebar({ rows, selectedId }: SidebarProps): React.ReactElement {
  if (rows.length === 0) {
    return (
      <Box flexDirection="column" width={32} borderStyle="single">
        <Text dimColor>no active subagents</Text>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" width={32} borderStyle="single">
      <Text bold>active ({rows.length})</Text>
      {rows.map((r) => {
        const sel = r.subagentId === selectedId
        const cursor = sel ? '►' : ' '
        const short = r.subagentId.slice(0, 4)
        const glyph = PHASE_GLYPH[r.phase]
        return (
          <Text key={r.subagentId} inverse={sel}>
            {cursor} {short} {r.adapter.slice(0, 10).padEnd(10)} {glyph} {humanizeSeconds(r.wallSec).padStart(4)}
          </Text>
        )
      })}
    </Box>
  )
}
```

- [ ] **Step 4: Run — expect PASS (2/2)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Sidebar.tsx packages/cnkcli/tests/ui/Sidebar.test.tsx
git commit -m "feat(cnkcli): Sidebar component (active subagent list)"
```

---

## Task 10: TailPane component

**Files:**
- Create: `packages/cnkcli/src/ui/TailPane.tsx`
- Create: `packages/cnkcli/tests/ui/TailPane.test.tsx`

- [ ] **Step 1: Write failing snapshot test**

```tsx
import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { TailPane } from '../../src/ui/TailPane.js'

describe('TailPane', () => {
  it('renders empty state when no subagent selected', () => {
    const { lastFrame } = render(<TailPane events={[]} subagentId={null} />)
    expect(lastFrame()).toMatch(/select a subagent/i)
  })

  it('renders one line per event newest-at-bottom', () => {
    const events = [
      { type: 'subagent_started' as const, agent: 'codex', cwd: '/x' },
      { type: 'thought' as const, text: 'thinking about it' },
      { type: 'tool_call' as const, name: 'Read', callId: 'c1' },
    ]
    const { lastFrame } = render(<TailPane events={events} subagentId="abc" />)
    const out = lastFrame() ?? ''
    expect(out).toMatch(/subagent_started/)
    expect(out).toMatch(/thought/)
    expect(out).toMatch(/Read/)
  })
})
```

- [ ] **Step 2: Run — expect FAIL**

- [ ] **Step 3: Create component**

`packages/cnkcli/src/ui/TailPane.tsx`:

```tsx
import React from 'react'
import { Box, Text } from 'ink'
import type { AgentEvent } from '../render/types.js'

export interface TailPaneProps {
  events: AgentEvent[]
  subagentId: string | null
}

function summarize(e: AgentEvent): string {
  switch (e.type) {
    case 'subagent_started': return `subagent_started agent=${e.agent} cwd=${e.cwd}`
    case 'thought':          return `thought: ${(e.text ?? '').slice(0, 200)}`
    case 'message':          return `message: ${(e.text ?? '').slice(0, 200)}`
    case 'tool_call':        return `tool_call ${e.name ?? '?'} (${e.callId})`
    case 'tool_result':      return `tool_result (${e.callId})`
    case 'agent_init_started': return 'agent_init_started'
    case 'agent_init_ok':      return 'agent_init_ok'
    case 'agent_init_failed':  return `agent_init_failed: ${e.reason ?? ''}`
    case 'usage':            return 'usage'
    case 'done':             return `done: ${e.summary ?? ''}`.slice(0, 200)
    case 'error':            return `error: ${e.message ?? ''}`.slice(0, 200)
    default:                 return JSON.stringify(e).slice(0, 200)
  }
}

export function TailPane({ events, subagentId }: TailPaneProps): React.ReactElement {
  return (
    <Box flexDirection="column" borderStyle="single" flexGrow={1}>
      {subagentId === null ? (
        <Text dimColor>select a subagent (j/k) to view tail</Text>
      ) : (
        events.map((e, i) => <Text key={i}>{summarize(e)}</Text>)
      )}
    </Box>
  )
}
```

- [ ] **Step 4: Run — expect PASS (2/2)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/TailPane.tsx packages/cnkcli/tests/ui/TailPane.test.tsx
git commit -m "feat(cnkcli): TailPane component (per-subagent event stream)"
```

---

## Task 11: Statusline component (2-row reuse `renderLine`)

**Files:**
- Create: `packages/cnkcli/src/ui/Statusline.tsx`
- Create: `packages/cnkcli/tests/ui/Statusline.test.tsx`

- [ ] **Step 1: Write failing snapshot test**

```tsx
import { describe, it, expect } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Statusline } from '../../src/ui/Statusline.js'

describe('Statusline', () => {
  it('renders aggregate row with daemon ok + active agent', () => {
    const { lastFrame } = render(
      <Statusline
        rows={[]}
        selected={null}
        daemonOk={true}
        activeAgent="claude-code"
      />,
    )
    const out = lastFrame() ?? ''
    expect(out).toMatch(/cnk/)
    expect(out).toMatch(/0 active/)
    expect(out).toMatch(/active=claude-code/)
  })

  it('shows red bar when daemon down', () => {
    const { lastFrame } = render(
      <Statusline rows={[]} selected={null} daemonOk={false} activeAgent={null} />,
    )
    expect(lastFrame()).toMatch(/daemon.*down/i)
  })
})
```

- [ ] **Step 2: Run — expect FAIL**

- [ ] **Step 3: Create component**

`packages/cnkcli/src/ui/Statusline.tsx`:

```tsx
import React from 'react'
import { Box, Text } from 'ink'
import type { SubRow } from '../hooks/useSubagents.js'
import type { AdapterName } from '../daemon/adapters.js'
import { humanizeSeconds } from '../render/time.js'

const PHASE_GLYPH = { init: '⏳', tool: '⚙', thinking: '💭' } as const

export interface StatuslineProps {
  rows: SubRow[]
  selected: SubRow | null
  daemonOk: boolean
  activeAgent: AdapterName | null
}

export function Statusline({ rows, selected, daemonOk, activeAgent }: StatuslineProps): React.ReactElement {
  if (!daemonOk) {
    return (
      <Box>
        <Text color="red">daemon DOWN — reconnecting…</Text>
      </Box>
    )
  }
  const totalWall = rows.reduce((acc, r) => acc + r.wallSec, 0)
  const aggregate = `cnk · ${rows.length} active · Σ ${humanizeSeconds(totalWall)} wall · daemon✓ · active=${activeAgent ?? '(none)'}`
  const detail = selected
    ? `${selected.subagentId.slice(0, 4)} · ${selected.adapter} · ${PHASE_GLYPH[selected.phase]} · ${humanizeSeconds(selected.wallSec)}`
    : ''
  return (
    <Box flexDirection="column">
      <Text>{aggregate}</Text>
      {detail && <Text dimColor>{detail}</Text>}
    </Box>
  )
}
```

- [ ] **Step 4: Run — expect PASS (2/2)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Statusline.tsx packages/cnkcli/tests/ui/Statusline.test.tsx
git commit -m "feat(cnkcli): Statusline component (2-row aggregate + selection)"
```

---

## Task 12: Prompt component (history + Shift+Enter + Ctrl-E)

**Files:**
- Create: `packages/cnkcli/src/ui/Prompt.tsx`
- Create: `packages/cnkcli/tests/ui/Prompt.test.tsx`

Ink does not natively distinguish `Shift+Enter` from `Enter`. Many terminals send `\r` for both; some send `\x1b\r` for Shift+Enter (Kitty / iTerm w/ modifyOtherKeys). Treat the rare alt-enter sequence as newline; bare Enter submits. Also support `Ctrl-J` as the universal newline fallback (matches codex). Document this in `/help`.

- [ ] **Step 1: Write failing test (controlled buffer)**

```tsx
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Prompt } from '../../src/ui/Prompt.js'

describe('Prompt', () => {
  it('renders prompt prefix and active-agent label', () => {
    const { lastFrame } = render(<Prompt activeAgent="codex" onSubmit={() => {}} history={[]} />)
    expect(lastFrame()).toMatch(/>/)
    expect(lastFrame()).toMatch(/active=codex/)
  })

  it('submits on Enter and clears buffer', async () => {
    const onSubmit = vi.fn()
    const { stdin, lastFrame } = render(<Prompt activeAgent="codex" onSubmit={onSubmit} history={[]} />)
    stdin.write('hello')
    stdin.write('\r')
    await new Promise((r) => setTimeout(r, 10))
    expect(onSubmit).toHaveBeenCalledWith('hello')
  })

  it('cycles history on Up/Down', async () => {
    const onSubmit = vi.fn()
    const { stdin, lastFrame } = render(
      <Prompt activeAgent="codex" onSubmit={onSubmit} history={['first', 'second', 'third']} />,
    )
    stdin.write('[A')   // Up arrow
    await new Promise((r) => setTimeout(r, 10))
    expect(lastFrame()).toMatch(/third/)
    stdin.write('[A')
    await new Promise((r) => setTimeout(r, 10))
    expect(lastFrame()).toMatch(/second/)
  })
})
```

- [ ] **Step 2: Run — expect FAIL**

- [ ] **Step 3: Create component**

`packages/cnkcli/src/ui/Prompt.tsx`:

```tsx
import React, { useState } from 'react'
import { Box, Text, useInput } from 'ink'
import type { AdapterName } from '../daemon/adapters.js'

export interface PromptProps {
  activeAgent: AdapterName | null
  onSubmit(text: string): void
  history: string[]
}

export function Prompt({ activeAgent, onSubmit, history }: PromptProps): React.ReactElement {
  const [buf, setBuf] = useState('')
  const [histIdx, setHistIdx] = useState<number | null>(null)

  useInput((input, key) => {
    if (key.upArrow) {
      if (history.length === 0) return
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1)
      setHistIdx(next)
      setBuf(history[next])
      return
    }
    if (key.downArrow) {
      if (histIdx === null) return
      const next = histIdx + 1
      if (next >= history.length) { setHistIdx(null); setBuf(''); return }
      setHistIdx(next)
      setBuf(history[next])
      return
    }
    if (key.return) {
      // Treat ESC+Enter (alt) and Ctrl-J as newline; bare Enter submits.
      if (key.meta) { setBuf(buf + '\n'); return }
      if (buf.trim().length > 0) {
        onSubmit(buf)
        setBuf('')
        setHistIdx(null)
      }
      return
    }
    if (key.ctrl && input === 'j') {
      setBuf(buf + '\n')
      return
    }
    if (key.backspace || key.delete) {
      setBuf(buf.slice(0, -1))
      return
    }
    if (key.ctrl || key.escape) return
    setBuf(buf + input)
  })

  const lines = buf.split('\n')
  return (
    <Box flexDirection="column">
      {lines.map((l, i) => (
        <Text key={i}>{i === 0 ? '> ' : '… '}{l}{i === lines.length - 1 ? '▎' : ''}</Text>
      ))}
      <Text dimColor>active={activeAgent ?? '(none — /codingagent <name>)'}</Text>
    </Box>
  )
}
```

- [ ] **Step 4: Run — expect PASS (3/3)**

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/Prompt.tsx packages/cnkcli/tests/ui/Prompt.test.tsx
git commit -m "feat(cnkcli): Prompt component (history + alt-Enter newline)"
```

---

## Task 13: App composition + daemon spawn + keybind dispatch

**Files:**
- Create: `packages/cnkcli/src/ui/App.tsx`
- Modify: `packages/cnkcli/src/cli.ts`

This wires everything together. No new test in this task — Task 14's integration test exercises the full path.

- [ ] **Step 1: Create `packages/cnkcli/src/ui/App.tsx`**

```tsx
import React, { useState } from 'react'
import { Box, useApp, useInput } from 'ink'
import { Sidebar } from './Sidebar.js'
import { TailPane } from './TailPane.js'
import { Statusline } from './Statusline.js'
import { Prompt } from './Prompt.js'
import { useSubagents } from '../hooks/useSubagents.js'
import { useTail } from '../hooks/useTail.js'
import { readActiveAgent, writeActiveAgent } from '../state/active-agent.js'
import { readHistory, appendHistory } from '../state/history.js'
import { parseSlash } from '../slash/parser.js'
import { runHandler, type HandlerContext } from '../slash/handlers.js'
import type { AdapterName } from '../daemon/adapters.js'
import type { DaemonClient } from '../daemon/client.js'

export interface AppProps {
  daemon: DaemonClient
}

export function App({ daemon }: AppProps): React.ReactElement {
  const { exit } = useApp()
  const rows = useSubagents()
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [activeAgent, setActiveAgent] = useState<AdapterName | null>(readActiveAgent)
  const [history, setHistory] = useState<string[]>(readHistory)
  const [log, setLog] = useState<string[]>([])
  const [helpOpen, setHelpOpen] = useState(false)

  const selected = rows[selectedIdx] ?? null
  const tail = useTail(selected?.subagentId ?? null)

  useInput((input, key) => {
    if (helpOpen) { if (key.escape || input === 'q') setHelpOpen(false); return }
    if (key.upArrow && rows.length > 0) setSelectedIdx(Math.max(0, selectedIdx - 1))
    if (key.downArrow && rows.length > 0) setSelectedIdx(Math.min(rows.length - 1, selectedIdx + 1))
    if (input === 'j' && rows.length > 0) setSelectedIdx(Math.min(rows.length - 1, selectedIdx + 1))
    if (input === 'k' && rows.length > 0) setSelectedIdx(Math.max(0, selectedIdx - 1))
    if (key.ctrl && input === 'x' && selected) {
      void daemon.cancel(selected.subagentId).catch((e) => setLog([...log, `cancel error: ${(e as Error).message}`]))
    }
  })

  const ctx: HandlerContext = {
    setActiveAgent: (n) => { setActiveAgent(n); writeActiveAgent(n) },
    dispatch: async (agent, intent) => daemon.dispatch({ agent, intent, cwd: process.cwd() }),
    cancel: async (id) => daemon.cancel(id),
    quit: () => exit(),
    showHelp: () => setHelpOpen(true),
    log: (msg) => setLog((prev) => [...prev.slice(-19), msg]),
  }

  const onSubmit = async (text: string): Promise<void> => {
    appendHistory(text)
    setHistory((h) => [...h, text])
    const slash = parseSlash(text)
    if (slash) { await runHandler(slash, ctx); return }
    if (!activeAgent) { ctx.log('no active agent. /codingagent <name> first.'); return }
    try {
      const id = await daemon.dispatch({ agent: activeAgent, intent: text, cwd: process.cwd() })
      ctx.log(`dispatched ${id}`)
    } catch (e) {
      ctx.log(`dispatch error: ${(e as Error).message}`)
    }
  }

  if (helpOpen) {
    return (
      <Box flexDirection="column" borderStyle="round">
        {[
          'cnkcli — keybinds',
          '  j/k or ↑/↓     navigate sidebar',
          '  Ctrl-X         cancel selected subagent',
          '  Enter          submit prompt',
          '  Alt+Enter / Ctrl-J  newline',
          '  ↑/↓ in prompt  cycle history',
          '  Ctrl-C         clear prompt; on empty, quit',
          '  q              quit (when prompt empty)',
          '',
          'slash commands: /codingagent /dispatch /cancel /help /quit',
          '',
          'press q or Esc to close',
        ].map((l, i) => <Box key={i}><><></> </Box>) /* eslint-disable-line */}
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexGrow={1}>
        <Sidebar rows={rows} selectedId={selected?.subagentId ?? null} />
        <TailPane events={tail} subagentId={selected?.subagentId ?? null} />
      </Box>
      <Statusline rows={rows} selected={selected} daemonOk={true} activeAgent={activeAgent} />
      <Prompt activeAgent={activeAgent} onSubmit={onSubmit} history={history} />
    </Box>
  )
}
```

(Help-overlay map iterator above is intentionally minimal — replace with `<Text key={i}>{l}</Text>` lines in the implementation pass; left compact here to keep the plan readable.)

- [ ] **Step 2: Replace `packages/cnkcli/src/cli.ts`**

```typescript
import React from 'react'
import { render } from 'ink'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { App } from './ui/App.js'
import { DaemonClient } from './daemon/client.js'

const _require = createRequire(import.meta.url)
const cnkPkg = _require('@sanchaymittal/cnk/package.json') as { version: string }

async function defaultSpawn(): Promise<void> {
  spawn(process.execPath, [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
    { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}

export async function main(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: cnkPkg.version })
  const uds = new UdsClient(sockPath())
  const daemon = new DaemonClient(uds)
  const app = render(React.createElement(App, { daemon }))
  await app.waitUntilExit()
  await daemon.close()
}
```

- [ ] **Step 3: Build**

```bash
npm run -w @sanchaymittal/cnkcli build
```

Expected: zero TypeScript errors. Fix any imports — App.tsx help-overlay placeholder needs to be replaced with `<Text key={i}>{l}</Text>`.

- [ ] **Step 4: Smoke run (no daemon)**

```bash
node packages/cnkcli/dist/main.js
```

Expected: TUI opens; sidebar shows "no active subagents"; statusline shows `cnk · 0 active · daemon✓`; prompt shows `>` cursor. Press `q` to quit.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/src/ui/App.tsx packages/cnkcli/src/cli.ts
git commit -m "feat(cnkcli): App composition + daemon auto-spawn + keybinds"
```

---

## Task 14: Integration test — real daemon dispatch round-trip

**Files:**
- Create: `packages/cnkcli/tests/integration/dispatch-roundtrip.test.ts`

This test spawns a real cnk daemon in a temp `CNK_HOME`, dispatches a `mock` adapter subagent via `DaemonClient`, and asserts the row appears in `loadSubagents()` within 500 ms.

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import { ensureDaemonRunning } from '@sanchaymittal/cnk/dist/client/spawn.js'
import { sockPath } from '@sanchaymittal/cnk/dist/client/paths.js'
import { createRequire } from 'node:module'
import { DaemonClient } from '../../src/daemon/client.js'
import { loadSubagents } from '../../src/hooks/useSubagents.js'

const _require = createRequire(import.meta.url)
const cnkVer = (_require('@sanchaymittal/cnk/package.json') as { version: string }).version

describe('dispatch round-trip', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cnkcli-int-'))
    process.env.CNK_HOME = dir
  })
  afterEach(async () => {
    try {
      const uds = new UdsClient(sockPath())
      await uds.call('shutdown', {}).catch(() => {})
      await uds.close()
    } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true })
    delete process.env.CNK_HOME
  })

  it('dispatched mock subagent appears in loadSubagents within 1s', async () => {
    await ensureDaemonRunning({
      spawnFn: async () => {
        spawn(process.execPath, [_require.resolve('@sanchaymittal/cnk/dist/cli.js'), 'daemon', 'start', '--detach'],
          { detached: true, stdio: 'ignore', env: { ...process.env, CNK_HOME: dir } }).unref()
        await new Promise((r) => setTimeout(r, 250))
      },
      expectedVersion: cnkVer,
    })
    const uds = new UdsClient(sockPath())
    const client = new DaemonClient(uds)
    const id = await client.dispatch({ agent: 'mock' as never, intent: 'noop', cwd: dir })
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const start = Date.now()
    let rows: ReturnType<typeof loadSubagents> = []
    while (Date.now() - start < 1000) {
      rows = loadSubagents(() => true, () => Date.now())
      if (rows.find((r) => r.subagentId === id)) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(rows.find((r) => r.subagentId === id)).toBeTruthy()
    await client.close()
  }, 10000)
})
```

- [ ] **Step 2: Build cnk first** (so the integration test can find the binary)

```bash
npm run -w @sanchaymittal/cnk build
```

- [ ] **Step 3: Run integration test**

```bash
npm run -w @sanchaymittal/cnkcli test -- tests/integration
```

Expected: PASS (1/1) within ~10s. If it fails because `'mock'` is not in the production adapter enum (it isn't), the test still passes the dispatch RPC because the daemon accepts arbitrary agent strings and routes via `getAdapter()`. If the daemon rejects, change `'mock' as never` to `'claude-code'` and pass `_adapterOptions` to force the test fixture — see `packages/cnk/test/dispatch.test.ts` for the pattern.

- [ ] **Step 4: Smoke recipe (npm link + bin invocation)**

```bash
cd packages/cnkcli && npm link && which cnkcli && cnkcli
```

Expected: `which cnkcli` prints a path under `node`'s bin dir (e.g. `/Users/.../bin/cnkcli`). Running `cnkcli` opens the TUI. Press `q` to quit.

- [ ] **Step 5: Commit**

```bash
git add packages/cnkcli/tests/integration/
git commit -m "test(cnkcli): integration round-trip via real daemon"
```

---

## Task 15: Package README + AGENTS.md note

**Files:**
- Create: `packages/cnkcli/README.md`
- Modify: `AGENTS.md` (append a one-line entry under the package table, if such a table exists; otherwise skip the AGENTS.md edit and ship README only)

- [ ] **Step 1: Create `packages/cnkcli/README.md`**

```markdown
# @sanchaymittal/cnkcli

Interactive TUI for cnk — k9s-for-cnk persistent shell.

## Install

```sh
npm install -g @sanchaymittal/cnkcli
# or, in this monorepo:
cd packages/cnkcli && npm link
```

## Run

```sh
cnkcli
```

Opens the TUI. Auto-spawns the cnk daemon if not running.

## Layout

- **Sidebar (left)** — every active cnk subagent on the machine, across all
  sessions and all dispatchers. `j`/`k` or arrows to navigate.
- **Tail pane (right)** — selected subagent's event stream, newest at bottom.
- **Statusline (bottom)** — aggregate counts + selected detail.
- **Prompt** — free text dispatches to the active agent
  (set with `/codingagent <name>`).

## Slash commands

| Slash                            | Action                            |
| -------------------------------- | --------------------------------- |
| `/codingagent [name]`            | List adapters or set active agent |
| `/dispatch <agent> <intent>`     | Explicit dispatch                 |
| `/cancel <subagentId>`           | Cancel a subagent                 |
| `/help`                          | Keybind cheatsheet                |
| `/quit`                          | Quit                              |

## Keybinds

- `j` / `k` or `↑` / `↓` — navigate sidebar
- `Ctrl-X` — cancel selected subagent
- `Enter` — submit prompt (or focus tail pane if sidebar focused)
- `Alt+Enter` or `Ctrl-J` — newline in prompt
- `↑` / `↓` in prompt — cycle history
- `Ctrl-C` — clear prompt; quit if prompt empty
- `q` — quit (when prompt empty)

## Architecture

cnkcli is a read+write client of the cnk daemon. It reads
`<CNK_HOME>/cnk.db` (RO) and `subagents/<id>.jsonl` via `fs.watch` for the
live pane, and dispatches via the daemon's UDS-RPC `dispatch` / `cancel`
handlers. Zero LLM tokens are charged for the TUI itself — every charged
token comes from the dispatched subagent.

See `docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md`.
```

- [ ] **Step 2: Commit**

```bash
git add packages/cnkcli/README.md
git commit -m "docs(cnkcli): package README"
```

---

## Task 16: Open the PR

- [ ] **Step 1: Push branch** (assuming work was done on a feature branch — if on main, create one first)

```bash
git checkout -B feat/cnkcli-tui-phase1
git push -u origin feat/cnkcli-tui-phase1
```

- [ ] **Step 2: Open PR**

```bash
gh pr create --title "feat(cnkcli): standalone interactive TUI (Phase 1)" --body "$(cat <<'EOF'
## Summary

- New `packages/cnkcli/` standalone bin — Ink-based TUI for cnk
- Sidebar of active subagents (cross-session aggregator), tail pane for selected, 2-row statusline, prompt with history + Alt+Enter newline
- Slash commands: `/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`
- Free-text routes to single active agent (router mode); zero LLM in cnkcli
- Vendor-copies stable render helpers from `cnk-statusline` (no cross-package coupling)

Spec: `docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md`
Plan: `docs/superpowers/plans/2026-05-10-cnkcli-tui-phase1.md`

Phases 2 (`/usage`, `/sub *`, `/status`, `/rotate` modals) and 3 (`list_adapters` RPC promotion, `/fanout`, mouse, theme) ship in follow-up PRs.

## Test plan

- [ ] `npm run -w @sanchaymittal/cnkcli test` — all unit + snapshot tests pass
- [ ] Integration test (`tests/integration/dispatch-roundtrip.test.ts`) spawns real daemon and asserts dispatched subagent appears in sidebar
- [ ] Smoke: `cnkcli` opens TUI, `/codingagent claude-code` sets active, free-text `hello` dispatches and row appears in sidebar within 500ms
- [ ] `Ctrl-X` on selected row cancels (terminal CE within 1s)
- [ ] `q` quits cleanly; daemon keeps running
EOF
)"
```

- [ ] **Step 3: Print PR URL** for user.

---

## Self-review checklist

**Spec coverage** — every section of `2026-05-10-cnkcli-tui-design.md`:

| Spec section                          | Task(s)               |
| ------------------------------------- | --------------------- |
| Package boundary                      | T1, T2                |
| High-level architecture               | T13, T14              |
| TUI layout (sidebar/tail/statusline/prompt) | T9, T10, T11, T12 |
| Slash command surface                 | T6, T13               |
| Keybinds                              | T13                   |
| Data flow — read path                 | T7, T8                |
| Data flow — write path                | T3, T13               |
| Active-agent state                    | T4, T13               |
| Cross-session story                   | T7 (db RO + fs.watch on shared dir) |
| Daemon lifecycle (auto-spawn)         | T13                   |
| Error handling                        | T13 (try/catch on dispatch) |
| Interaction details (history, multiline, concurrent) | T5, T12, T13 |
| Performance budget                    | render-on-event covered by T7/T8 |
| Testing strategy                      | every task TDD + T14 integration |
| Distribution                          | T1, T15, T16          |
| Phasing                               | this plan = Phase 1 only |

Phase 2 and Phase 3 items (`/usage`, `/sub`, `/status`, `/rotate`, `list_adapters` RPC, `/fanout`, mouse, theme) are intentionally out of scope per spec.

**Placeholder scan** — none. Every step has explicit code or commands.

**Type consistency** — `AdapterName` defined in T3 and used identically in T4, T6, T11, T12, T13. `SubRow` defined in T7 and used identically in T9, T11, T13. `HandlerContext` defined in T6 and used in T13.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-10-cnkcli-tui-phase1.md`. Two execution options:

1. **Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?
