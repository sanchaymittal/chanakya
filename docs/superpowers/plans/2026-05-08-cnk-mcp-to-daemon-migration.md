# cnk MCP → Daemon + Thin-CLI Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate cnk off MCP-only access onto a daemon + thin-CLI architecture. Single binary with auto-spawning daemon over Unix-domain socket using NDJSON-framed JSON-RPC 2.0. MCP becomes a thin proxy with byte-for-byte tool-schema parity. Subagents survive daemon death via `setsid`. JSONL stays the durable event log; `cnk tail` never round-trips through the daemon.

**Architecture:** Two phases inside one PR. **Phase A**: extract event protocol + adapter pool + tool handlers out of `cnk/src/stdio-server.ts` into a new `cnk/src/daemon/` module exposed via `startDaemon()`; existing `stdio-server.ts` keeps working by importing the daemon module in-process; all 366 tests must pass unmodified. **Phase B**: add UDS listener inside `daemon/`, NDJSON-framed JSON-RPC 2.0 server, internal UDS client with auto-spawn + version handshake, new CLI subcommands (`dispatch`, `cancel`, `sub`, `tail`, `status`, `daemon`), and a thin MCP shim that translates MCP frames to UDS calls; `stdio-server.ts` is replaced by the shim.

**Tech Stack:** TypeScript (strict), Node 22, `@modelcontextprotocol/sdk` (MCP shim only), `better-sqlite3` (WAL — daemon writes, CLI reads), `chokidar` (new dep — `cnk tail` watcher), `proper-lockfile` (new dep — `flock` shim), `vitest`, existing event-protocol modules from PR #389.

**Spec:** `docs/superpowers/specs/2026-05-08-cnk-mcp-to-daemon-migration-design.md`

**Backcompat invariant:** existing `mcp__cnk__*` tool names + JSON Schemas preserved byte-for-byte; enforced by golden-file parity test (Task B17).

---

## File Structure

```
cnk/src/
  cli.ts                          # MODIFY: add new subcommand router
  cli/
    dispatch.ts                   # NEW
    cancel.ts                     # NEW
    sub.ts                        # NEW (create / delete / list / ping)
    rotate.ts                     # NEW
    tail.ts                       # NEW (chokidar)
    status.ts                     # NEW (read-only SQLite)
    daemon-cmd.ts                 # NEW (start / stop / status)
  client/
    uds-client.ts                 # NEW (connect, send-rpc, version handshake)
    spawn.ts                      # NEW (flock + fork+detach)
    paths.ts                      # NEW (state-dir helpers, shared with daemon/)
  rpc/
    ndjson-framing.ts             # NEW (line-delimited JSON-RPC framer)
    server.ts                     # NEW (handler registry + dispatch)
  daemon/
    index.ts                      # NEW (startDaemon export)
    handlers.ts                   # NEW (delegates to tools/ + mcp-tools/)
    cnkd-json.ts                  # NEW (write/read/version handshake)
    pid-store.ts                  # NEW (subagent PIDs in SQLite)
    re-attach.ts                  # NEW (recover subagents on respawn)
    graceful-shutdown.ts          # NEW (SIGTERM drain)
    spawn-subagent.ts             # NEW (setsid + detached wrapper)
  mcp/
    shim.ts                       # NEW (MCP → UDS translator)
    tool-defs.ts                  # NEW (preserved tool schemas, golden source)
  stdio-server.ts                 # PHASE-A: thin re-export of daemon. PHASE-B: DELETE
  tools/                          # KEEP — daemon imports
  mcp-tools/                      # KEEP — daemon imports
  event-protocol/                 # KEEP — daemon imports
  adapters/                       # KEEP — daemon imports

cnk/tests/
  daemon-bootstrap.test.ts        # NEW
  rpc-ndjson.test.ts              # NEW
  rpc-server.test.ts              # NEW
  uds-client.test.ts              # NEW
  spawn-race.test.ts              # NEW (flock serializes concurrent spawn)
  version-skew.test.ts            # NEW
  subagent-survival.test.ts       # NEW
  re-attach.test.ts               # NEW
  tail-without-daemon.test.ts     # NEW
  graceful-shutdown.test.ts       # NEW
  read-only-no-daemon.test.ts     # NEW
  mcp-shim-parity.test.ts         # NEW (golden file)
  cli-dispatch.test.ts            # NEW
  cli-tail.test.ts                # NEW

cnk/tests/golden/
  mcp-tools-list.json             # NEW (frozen tool definitions)
```

---

## Phase A — Extract daemon module (single commit)

Goal of Phase A: relocate the event protocol, adapter pool, and tool handlers out of `stdio-server.ts` into a new `daemon/` module, **with no behavior change**. After Phase A, `stdio-server.ts` still serves MCP and all 366 existing tests still pass unmodified.

### Task A1: Add shared paths module

**Files:**
- Create: `cnk/src/client/paths.ts`
- Test: `cnk/tests/client-paths.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/client-paths.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { stateDir, sockPath, lockPath, jsonPath, logPath, dbPath, jsonlDir } from '../src/client/paths.js'
import path from 'node:path'

describe('paths', () => {
  let prev: string | undefined
  beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = '/tmp/cnk-test-home' })
  afterEach(() => { if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

  it('returns CNK_HOME-rooted paths', () => {
    expect(stateDir()).toBe('/tmp/cnk-test-home')
    expect(sockPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.sock'))
    expect(lockPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.lock'))
    expect(jsonPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.json'))
    expect(logPath()).toBe(path.join('/tmp/cnk-test-home', 'cnkd.log'))
    expect(dbPath()).toBe(path.join('/tmp/cnk-test-home', 'cnk.db'))
    expect(jsonlDir()).toBe(path.join('/tmp/cnk-test-home', 'subagents'))
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/client-paths.test.ts`
Expected: FAIL with module-not-found.

- [ ] **Step 3: Write minimal implementation**

```ts
// cnk/src/client/paths.ts
import { homedir } from 'node:os'
import path from 'node:path'

export function stateDir(): string {
  return process.env.CNK_HOME ?? path.join(homedir(), '.cnk')
}

export function sockPath(): string { return path.join(stateDir(), 'cnkd.sock') }
export function lockPath(): string { return path.join(stateDir(), 'cnkd.lock') }
export function jsonPath(): string { return path.join(stateDir(), 'cnkd.json') }
export function logPath(): string { return path.join(stateDir(), 'cnkd.log') }
export function dbPath(): string { return path.join(stateDir(), 'cnk.db') }
export function jsonlDir(): string { return path.join(stateDir(), 'subagents') }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/client-paths.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/client/paths.ts cnk/tests/client-paths.test.ts
git commit -m "feat(cnk): add shared state-dir paths module"
```

---

### Task A2: Define daemon module entry point with no logic

**Files:**
- Create: `cnk/src/daemon/index.ts`
- Test: `cnk/tests/daemon-bootstrap.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/daemon-bootstrap.test.ts
import { describe, it, expect } from 'vitest'
import { startDaemon } from '../src/daemon/index.js'

describe('startDaemon', () => {
  it('returns a handle with close()', async () => {
    const handle = await startDaemon({ inProcess: true })
    expect(handle).toHaveProperty('close')
    expect(typeof handle.close).toBe('function')
    await handle.close()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: FAIL with module-not-found.

- [ ] **Step 3: Write minimal implementation**

```ts
// cnk/src/daemon/index.ts
export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
}

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  return {
    inProcess: opts.inProcess ?? false,
    async close(): Promise<void> { /* phase A no-op */ },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/daemon/index.ts cnk/tests/daemon-bootstrap.test.ts
git commit -m "feat(cnk): scaffold daemon module entry point"
```

---

### Task A3: Move event-protocol bootstrap into daemon

**Files:**
- Modify: `cnk/src/stdio-server.ts:192-256` (remove inline `startGcTick` + `getRegistry`)
- Modify: `cnk/src/daemon/index.ts` (add bootstrap)
- Test: `cnk/tests/daemon-bootstrap.test.ts` (extend)

- [ ] **Step 1: Extend the failing test**

```ts
// cnk/tests/daemon-bootstrap.test.ts (add)
import { getRegistry } from '../src/event-protocol/registry.js'

it('boots the event-protocol registry + GC tick', async () => {
  const handle = await startDaemon({ inProcess: true })
  const reg = getRegistry()
  expect(reg).toBeDefined()
  expect(handle).toHaveProperty('gcTickHandle')
  await handle.close()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: FAIL — `gcTickHandle` undefined.

- [ ] **Step 3: Implement bootstrap**

```ts
// cnk/src/daemon/index.ts
import { startGcTick } from '../event-protocol/gc.js'
import { getRegistry } from '../event-protocol/registry.js'

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  gcTickHandle: ReturnType<typeof startGcTick>
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const reg = getRegistry()
  const gc = startGcTick()
  return {
    inProcess: opts.inProcess ?? false,
    gcTickHandle: gc,
    async close(): Promise<void> {
      gc.stop()
      reg.shutdown?.()
    },
  }
}
```

If `getRegistry().shutdown` does not exist, add an empty stub there (`cnk/src/event-protocol/registry.ts`). Read the file first; if the registry has no shutdown method, add one that closes the SQLite handle returned by `getDb()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `stdio-server.ts` to delegate**

Replace the inline `startGcTick()` + `getRegistry()` calls inside `startServer()` with a call to `startDaemon({ inProcess: true })` and store the handle so the existing process-exit path closes it. Leave `TOOL_DEFS` and the MCP request handlers intact.

```ts
// cnk/src/stdio-server.ts (inside startServer, near top)
import { startDaemon } from './daemon/index.js'

export async function startServer(): Promise<void> {
  const daemon = await startDaemon({ inProcess: true })
  // ... existing MCP server wiring ...
  process.on('SIGTERM', async () => { await daemon.close(); process.exit(0) })
  process.on('SIGINT', async () => { await daemon.close(); process.exit(0) })
}
```

- [ ] **Step 6: Run full suite to verify no regressions**

Run: `cd cnk && npm test`
Expected: 366 passed | 10 skipped.

- [ ] **Step 7: Commit**

```bash
git add cnk/src/daemon/index.ts cnk/src/stdio-server.ts cnk/src/event-protocol/registry.ts cnk/tests/daemon-bootstrap.test.ts
git commit -m "feat(cnk): move event-protocol + GC bootstrap into daemon module"
```

---

### Task A4: Move adapter pool initialization into daemon

**Files:**
- Modify: `cnk/src/daemon/index.ts` (import adapters)
- Modify: `cnk/src/stdio-server.ts` (remove direct adapter init if any)
- Test: `cnk/tests/daemon-bootstrap.test.ts` (extend)

Read `cnk/src/adapters/index.ts` first. If `SUPPORTED_ADAPTERS` is the only export, no init is needed and this task collapses to documenting the daemon-owns-adapters invariant in `daemon/index.ts`. If there is any per-adapter setup (model cache, quota cache), move it into `startDaemon`.

- [ ] **Step 1: Inspect adapters/index.ts**

Run: `cd cnk && cat src/adapters/index.ts`
Read the file. If it has only re-exports + `SUPPORTED_ADAPTERS`, skip to Step 5.

- [ ] **Step 2: Add invariant test**

```ts
// cnk/tests/daemon-bootstrap.test.ts (add)
import { SUPPORTED_ADAPTERS } from '../src/adapters/index.js'

it('exposes the supported adapter set on the daemon handle', async () => {
  const handle = await startDaemon({ inProcess: true })
  expect(handle.adapters).toEqual(SUPPORTED_ADAPTERS)
  await handle.close()
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: FAIL — `adapters` undefined.

- [ ] **Step 4: Implement**

```ts
// cnk/src/daemon/index.ts
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  gcTickHandle: ReturnType<typeof startGcTick>
  adapters: typeof SUPPORTED_ADAPTERS
}

// inside startDaemon return value:
return { inProcess: ..., gcTickHandle: gc, adapters: SUPPORTED_ADAPTERS, async close() { ... } }
```

- [ ] **Step 5: Run test + full suite**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts && npm test`
Expected: PASS; 367 passed | 10 skipped.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/daemon/index.ts cnk/tests/daemon-bootstrap.test.ts
git commit -m "feat(cnk): expose adapter set on daemon handle"
```

---

### Task A5: Move tool/mcp-tool handlers into a daemon handlers module

**Files:**
- Create: `cnk/src/daemon/handlers.ts`
- Modify: `cnk/src/stdio-server.ts:62-191` (replace inline handler bodies with calls into `daemon/handlers.ts`)

- [ ] **Step 1: Write the handlers module**

```ts
// cnk/src/daemon/handlers.ts
import { dispatch, type DispatchInput } from '../tools/dispatch.js'
import { tail, type TailInput } from '../tools/tail.js'
import { cancel, type CancelInput } from '../tools/cancel.js'
import { subscribe, type SubscribeInput } from '../mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from '../mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from '../mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from '../mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from '../mcp-tools/rotate-signing-key.js'

export const HANDLERS = {
  dispatch,
  tail,
  cancel,
  subscribe,
  unsubscribe,
  list_subscriptions: listSubscriptions,
  sub_ping: subPing,
  rotate_signing_key: rotateSigningKey,
} as const

export type HandlerName = keyof typeof HANDLERS
```

- [ ] **Step 2: Update `stdio-server.ts` to call the handlers module**

In the `CallToolRequestSchema` handler block (around lines 192–256 of the current `stdio-server.ts`), replace each `if (name === 'dispatch') { result = await dispatch(...) }` chain with a single dispatch through `HANDLERS`:

```ts
import { HANDLERS, type HandlerName } from './daemon/handlers.js'

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name as HandlerName
  const handler = HANDLERS[name]
  if (!handler) throw new Error(`unknown tool: ${name}`)
  const result = await handler(req.params.arguments as never)
  return { content: [{ type: 'text', text: JSON.stringify(result) }] }
})
```

Keep `validateDispatchInput` calling logic where it currently lives — that's part of the schema-validation invariant (§9 of the spec) and must be preserved by Phase B's parity test.

- [ ] **Step 3: Run full suite**

Run: `cd cnk && npm test`
Expected: 367 passed | 10 skipped.

- [ ] **Step 4: Commit**

```bash
git add cnk/src/daemon/handlers.ts cnk/src/stdio-server.ts
git commit -m "feat(cnk): centralize tool handlers behind daemon/handlers module"
```

---

### Task A6: Phase A checkpoint — full build + test sweep

- [ ] **Step 1: Build clean**

Run: `cd cnk && npm run build`
Expected: tsc emits no errors.

- [ ] **Step 2: Test clean**

Run: `cd cnk && npm test`
Expected: 367 passed | 10 skipped.

- [ ] **Step 3: Sanity-spawn the MCP server**

Run: `cd cnk && timeout 2s node dist/cli.js serve < /dev/null 2>&1 || true`
Expected: server starts and waits for stdin (the timeout kills it after 2s).

- [ ] **Step 4: No commit needed; this is verification-only.**

---

## Phase B — UDS surface, MCP shim, new CLI subcommands (single commit at end)

Goal of Phase B: turn the daemon module into a real long-lived process listening on a Unix-domain socket; replace `stdio-server.ts` with a thin MCP shim; add new CLI subcommands; introduce the auto-spawn lifecycle.

### Task B1: Install new runtime dependencies

**Files:**
- Modify: `cnk/package.json`
- Modify: `cnk/package-lock.json`

- [ ] **Step 1: Install**

Run: `cd cnk && npm install --save chokidar@^4 proper-lockfile@^4`
Expected: both packages added to `dependencies` in `cnk/package.json`.

- [ ] **Step 2: Install types**

Run: `cd cnk && npm install --save-dev @types/proper-lockfile@^4`
Expected: dev dependency added.

- [ ] **Step 3: Build clean**

Run: `cd cnk && npm run build`
Expected: tsc emits no errors.

- [ ] **Step 4: Commit**

```bash
git add cnk/package.json cnk/package-lock.json
git commit -m "feat(cnk): add chokidar + proper-lockfile dependencies"
```

---

### Task B2: NDJSON framing primitive

**Files:**
- Create: `cnk/src/rpc/ndjson-framing.ts`
- Test: `cnk/tests/rpc-ndjson.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/rpc-ndjson.test.ts
import { describe, it, expect } from 'vitest'
import { Readable } from 'node:stream'
import { ndjsonReader, ndjsonWriter } from '../src/rpc/ndjson-framing.js'

describe('ndjson framing', () => {
  it('reads one JSON value per line', async () => {
    const src = Readable.from(['{"a":1}\n{"b":2}\n', '{"c":3}\n'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }])
  })

  it('handles partial frames split across chunks', async () => {
    const src = Readable.from(['{"a":', '1}\n{"b":2}', '\n'])
    const out: unknown[] = []
    for await (const v of ndjsonReader(src)) out.push(v)
    expect(out).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('throws on invalid JSON', async () => {
    const src = Readable.from(['not-json\n'])
    await expect(async () => { for await (const _ of ndjsonReader(src)) {} }).rejects.toThrow(/JSON/)
  })

  it('writes one JSON value per line', () => {
    const chunks: string[] = []
    const w = ndjsonWriter((c) => chunks.push(c.toString('utf8')))
    w({ a: 1 })
    w({ b: 2 })
    expect(chunks.join('')).toBe('{"a":1}\n{"b":2}\n')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/rpc-ndjson.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/rpc/ndjson-framing.ts
import type { Readable } from 'node:stream'

export async function* ndjsonReader(src: Readable): AsyncGenerator<unknown> {
  let buf = ''
  for await (const chunk of src) {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim().length === 0) continue
      yield JSON.parse(line)
    }
  }
  if (buf.trim().length > 0) yield JSON.parse(buf)
}

export type WriteFn = (chunk: Buffer) => void

export function ndjsonWriter(write: WriteFn): (value: unknown) => void {
  return (value: unknown): void => {
    write(Buffer.from(JSON.stringify(value) + '\n', 'utf8'))
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/rpc-ndjson.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/rpc/ndjson-framing.ts cnk/tests/rpc-ndjson.test.ts
git commit -m "feat(cnk): NDJSON framing primitive"
```

---

### Task B3: JSON-RPC server with handler registry

**Files:**
- Create: `cnk/src/rpc/server.ts`
- Test: `cnk/tests/rpc-server.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/rpc-server.test.ts
import { describe, it, expect } from 'vitest'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startRpcServer } from '../src/rpc/server.js'
import { connect } from 'node:net'
import { ndjsonReader, ndjsonWriter } from '../src/rpc/ndjson-framing.js'

function tmpSock(): string {
  return path.join(tmpdir(), `cnk-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`)
}

describe('rpc server', () => {
  it('dispatches a registered method', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {
      ping: async (params: { msg: string }) => ({ pong: params.msg }),
    })
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 1, method: 'ping', params: { msg: 'hi' } })
    const reader = ndjsonReader(c)
    const { value } = await reader.next()
    expect(value).toEqual({ jsonrpc: '2.0', id: 1, result: { pong: 'hi' } })
    c.end()
    await stop()
  })

  it('returns -32601 for unknown method', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {})
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 7, method: 'nope', params: {} })
    const { value } = (await ndjsonReader(c).next()) as { value: any }
    expect(value).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'method not found' } })
    c.end()
    await stop()
  })

  it('returns -32001 with data when handler throws', async () => {
    const sock = tmpSock()
    const stop = await startRpcServer(sock, {
      boom: async () => { const e = new Error('quota'); ;(e as any).data = { adapter: 'gemini' }; throw e },
    })
    const c = connect(sock)
    const write = ndjsonWriter((b) => c.write(b))
    write({ jsonrpc: '2.0', id: 9, method: 'boom', params: {} })
    const { value } = (await ndjsonReader(c).next()) as { value: any }
    expect(value.error.code).toBe(-32001)
    expect(value.error.message).toContain('quota')
    expect(value.error.data).toEqual({ adapter: 'gemini' })
    c.end()
    await stop()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/rpc-server.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/rpc/server.ts
import net from 'node:net'
import fs from 'node:fs'
import { ndjsonReader, ndjsonWriter } from './ndjson-framing.js'

export type Handler = (params: any) => Promise<unknown>
export type HandlerMap = Record<string, Handler>

export interface RpcStop { (): Promise<void> }

export async function startRpcServer(socketPath: string, handlers: HandlerMap): Promise<RpcStop> {
  try { fs.unlinkSync(socketPath) } catch { /* sock not present */ }

  const server = net.createServer((socket) => {
    const write = ndjsonWriter((b) => socket.write(b))
    ;(async () => {
      try {
        for await (const frame of ndjsonReader(socket)) {
          const req = frame as { jsonrpc?: string; id?: number | string; method?: string; params?: any }
          if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32600, message: 'invalid request' } })
            continue
          }
          const handler = handlers[req.method]
          if (!handler) {
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32601, message: 'method not found' } })
            continue
          }
          try {
            const result = await handler(req.params ?? {})
            write({ jsonrpc: '2.0', id: req.id ?? null, result })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            const data = (err as { data?: unknown })?.data
            write({ jsonrpc: '2.0', id: req.id ?? null, error: { code: -32001, message: msg, data } })
          }
        }
      } catch { socket.destroy() }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => { fs.chmodSync(socketPath, 0o600); resolve() })
  })

  return async (): Promise<void> => {
    await new Promise<void>((resolve) => { server.close(() => resolve()) })
    try { fs.unlinkSync(socketPath) } catch { /* already gone */ }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/rpc-server.test.ts`
Expected: PASS — all three cases.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/rpc/server.ts cnk/tests/rpc-server.test.ts
git commit -m "feat(cnk): JSON-RPC 2.0 server over UDS with NDJSON framing"
```

---

### Task B4: cnkd.json handshake module

**Files:**
- Create: `cnk/src/daemon/cnkd-json.ts`
- Test: `cnk/tests/cnkd-json.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/cnkd-json.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { writeCnkdJson, readCnkdJson, isVersionMatch } from '../src/daemon/cnkd-json.js'

let prev: string | undefined
const home = path.join(tmpdir(), `cnk-test-${Date.now()}`)

beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('cnkd-json', () => {
  it('writes and reads a handshake record', () => {
    writeCnkdJson({ pid: 1234, version: '0.0.1', sockPath: '/tmp/x.sock' })
    expect(readCnkdJson()).toEqual({ pid: 1234, version: '0.0.1', sockPath: '/tmp/x.sock', startedAt: expect.any(Number) })
  })

  it('returns null when missing', () => { expect(readCnkdJson()).toBeNull() })

  it('isVersionMatch returns true on match', () => {
    expect(isVersionMatch({ pid: 1, version: '0.0.1', sockPath: 's', startedAt: 0 }, '0.0.1')).toBe(true)
  })

  it('isVersionMatch returns false on mismatch', () => {
    expect(isVersionMatch({ pid: 1, version: '0.0.1', sockPath: 's', startedAt: 0 }, '0.0.2')).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/cnkd-json.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/daemon/cnkd-json.ts
import fs from 'node:fs'
import { jsonPath } from '../client/paths.js'

export interface CnkdJson { pid: number; version: string; sockPath: string; startedAt: number }

export function writeCnkdJson(rec: Omit<CnkdJson, 'startedAt'>): void {
  const full: CnkdJson = { ...rec, startedAt: Date.now() }
  fs.writeFileSync(jsonPath(), JSON.stringify(full), { mode: 0o600 })
}

export function readCnkdJson(): CnkdJson | null {
  try { return JSON.parse(fs.readFileSync(jsonPath(), 'utf8')) as CnkdJson }
  catch { return null }
}

export function isVersionMatch(rec: CnkdJson, expected: string): boolean { return rec.version === expected }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/cnkd-json.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/daemon/cnkd-json.ts cnk/tests/cnkd-json.test.ts
git commit -m "feat(cnk): cnkd.json handshake (pid + version + sockPath)"
```

---

### Task B5: Subagent PID store + setsid spawn wrapper

**Files:**
- Create: `cnk/src/daemon/pid-store.ts`
- Create: `cnk/src/daemon/spawn-subagent.ts`
- Test: `cnk/tests/pid-store.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/pid-store.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { recordSubagent, listLiveSubagents, removeSubagent } from '../src/daemon/pid-store.js'

const home = path.join(tmpdir(), `cnk-pid-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('pid-store', () => {
  it('records and lists', () => {
    recordSubagent({ subagentId: 'A', pid: 99999, adapter: 'mock', startedAt: Date.now() })
    const live = listLiveSubagents((p) => p === 99999)
    expect(live).toHaveLength(1)
    expect(live[0].subagentId).toBe('A')
  })

  it('removeSubagent deletes by id', () => {
    recordSubagent({ subagentId: 'A', pid: 1, adapter: 'mock', startedAt: 0 })
    removeSubagent('A')
    expect(listLiveSubagents(() => true)).toHaveLength(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/pid-store.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement pid-store**

```ts
// cnk/src/daemon/pid-store.ts
import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'

export interface SubagentPid { subagentId: string; pid: number; adapter: string; startedAt: number }

let db: Database.Database | null = null
function getDb(): Database.Database {
  if (db) return db
  db = new Database(dbPath())
  db.exec(`CREATE TABLE IF NOT EXISTS subagent_pids (
    subagent_id TEXT PRIMARY KEY,
    pid INTEGER NOT NULL,
    adapter TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`)
  return db
}

export function recordSubagent(rec: SubagentPid): void {
  getDb().prepare('INSERT OR REPLACE INTO subagent_pids VALUES (?, ?, ?, ?)')
    .run(rec.subagentId, rec.pid, rec.adapter, rec.startedAt)
}

export function removeSubagent(subagentId: string): void {
  getDb().prepare('DELETE FROM subagent_pids WHERE subagent_id = ?').run(subagentId)
}

export function listLiveSubagents(isAlive: (pid: number) => boolean): SubagentPid[] {
  const rows = getDb().prepare('SELECT subagent_id as subagentId, pid, adapter, started_at as startedAt FROM subagent_pids').all() as SubagentPid[]
  return rows.filter((r) => isAlive(r.pid))
}
```

- [ ] **Step 4: Implement spawn wrapper**

```ts
// cnk/src/daemon/spawn-subagent.ts
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

export function spawnSubagent(cmd: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  return spawn(cmd, args, {
    ...opts,
    detached: true,
    stdio: opts.stdio ?? 'ignore',
  })
}
```

(`setsid` semantics on POSIX: `detached: true` calls `setsid(2)` per Node's child-process docs. macOS + Linux POSIX-only path satisfies §3.)

- [ ] **Step 5: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/pid-store.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/daemon/pid-store.ts cnk/src/daemon/spawn-subagent.ts cnk/tests/pid-store.test.ts
git commit -m "feat(cnk): subagent PID store + detached/setsid spawn wrapper"
```

---

### Task B6: Re-attach recovery on daemon respawn

**Files:**
- Create: `cnk/src/daemon/re-attach.ts`
- Test: `cnk/tests/re-attach.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/re-attach.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { recordSubagent } from '../src/daemon/pid-store.js'
import { reAttachSubagents } from '../src/daemon/re-attach.js'

const home = path.join(tmpdir(), `cnk-reattach-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('re-attach', () => {
  it('keeps live subagents and seals dead ones', async () => {
    recordSubagent({ subagentId: 'alive', pid: process.pid, adapter: 'mock', startedAt: 0 })
    recordSubagent({ subagentId: 'dead', pid: 1, adapter: 'mock', startedAt: 0 })
    const sealed: string[] = []
    const result = await reAttachSubagents({
      isAlive: (p) => p === process.pid,
      sealCrashed: async (id) => { sealed.push(id) },
    })
    expect(result.alive).toEqual(['alive'])
    expect(sealed).toEqual(['dead'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/re-attach.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/daemon/re-attach.ts
import { listLiveSubagents, removeSubagent } from './pid-store.js'
import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'

export interface ReAttachOptions {
  isAlive?: (pid: number) => boolean
  sealCrashed: (subagentId: string) => Promise<void>
}

function defaultIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function reAttachSubagents(opts: ReAttachOptions): Promise<{ alive: string[] }> {
  const isAlive = opts.isAlive ?? defaultIsAlive
  const db = new Database(dbPath())
  db.exec(`CREATE TABLE IF NOT EXISTS subagent_pids (
    subagent_id TEXT PRIMARY KEY, pid INTEGER NOT NULL, adapter TEXT NOT NULL, started_at INTEGER NOT NULL)`)
  const all = db.prepare('SELECT subagent_id as subagentId, pid FROM subagent_pids').all() as Array<{ subagentId: string; pid: number }>
  db.close()
  const alive: string[] = []
  for (const row of all) {
    if (isAlive(row.pid)) { alive.push(row.subagentId); continue }
    await opts.sealCrashed(row.subagentId)
    removeSubagent(row.subagentId)
  }
  return { alive }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/re-attach.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/daemon/re-attach.ts cnk/tests/re-attach.test.ts
git commit -m "feat(cnk): re-attach subagents on daemon respawn; seal crashed runs"
```

---

### Task B7: Graceful shutdown drain

**Files:**
- Create: `cnk/src/daemon/graceful-shutdown.ts`
- Test: `cnk/tests/graceful-shutdown.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/graceful-shutdown.test.ts
import { describe, it, expect } from 'vitest'
import { drainAndExit } from '../src/daemon/graceful-shutdown.js'

describe('graceful-shutdown', () => {
  it('waits for in-flight RPCs then resolves', async () => {
    let inFlight = 2
    const finished: number[] = []
    const drain = drainAndExit({
      timeoutMs: 1000,
      countInFlight: () => inFlight,
      onTimeout: () => { throw new Error('should not time out') },
    })
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(1)
    await new Promise((r) => setTimeout(r, 100)); inFlight--; finished.push(2)
    await drain
    expect(finished).toEqual([1, 2])
  })

  it('forces exit after timeout', async () => {
    let timedOut = false
    await drainAndExit({ timeoutMs: 50, countInFlight: () => 1, onTimeout: () => { timedOut = true } })
    expect(timedOut).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/graceful-shutdown.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/daemon/graceful-shutdown.ts
export interface DrainOptions {
  timeoutMs: number
  countInFlight: () => number
  onTimeout: () => void
  pollMs?: number
}

export async function drainAndExit(opts: DrainOptions): Promise<void> {
  const start = Date.now()
  const poll = opts.pollMs ?? 25
  while (opts.countInFlight() > 0) {
    if (Date.now() - start >= opts.timeoutMs) { opts.onTimeout(); return }
    await new Promise((r) => setTimeout(r, poll))
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/graceful-shutdown.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/daemon/graceful-shutdown.ts cnk/tests/graceful-shutdown.test.ts
git commit -m "feat(cnk): graceful shutdown drain with timeout escalation"
```

---

### Task B8: Wire UDS listener into `startDaemon`

**Files:**
- Modify: `cnk/src/daemon/index.ts`
- Test: `cnk/tests/daemon-bootstrap.test.ts` (extend)

- [ ] **Step 1: Extend the test**

```ts
// cnk/tests/daemon-bootstrap.test.ts (add)
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

it('listens on UDS and responds to ping', async () => {
  const sock = path.join(tmpdir(), `cnk-bootstrap-${Date.now()}.sock`)
  const handle = await startDaemon({ socketPath: sock, registerPing: true })
  await new Promise((r) => setTimeout(r, 50))
  const result = await new Promise<unknown>((resolve, reject) => {
    const c = net.connect(sock)
    c.on('error', reject)
    c.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { msg: 'hi' } }) + '\n')
    let buf = ''
    c.on('data', (d) => { buf += d.toString('utf8'); const nl = buf.indexOf('\n'); if (nl >= 0) { resolve(JSON.parse(buf.slice(0, nl))); c.end() } })
  })
  expect((result as { result: { pong: string } }).result.pong).toBe('hi')
  await handle.close()
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: FAIL — `socketPath` ignored.

- [ ] **Step 3: Implement**

```ts
// cnk/src/daemon/index.ts (extend)
import { startRpcServer } from '../rpc/server.js'
import { HANDLERS } from './handlers.js'
import { writeCnkdJson } from './cnkd-json.js'
import { sockPath as defaultSockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
  registerPing?: boolean
}

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  socketPath?: string
  gcTickHandle?: ReturnType<typeof startGcTick>
  adapters: typeof SUPPORTED_ADAPTERS
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const reg = getRegistry()
  const gc = startGcTick()
  let stopRpc: (() => Promise<void>) | null = null
  let socketPath: string | undefined

  if (opts.socketPath || !opts.inProcess) {
    socketPath = opts.socketPath ?? defaultSockPath()
    const handlers: Record<string, (p: any) => Promise<unknown>> = { ...HANDLERS } as never
    if (opts.registerPing) handlers.ping = async (p: { msg: string }) => ({ pong: p.msg })
    stopRpc = await startRpcServer(socketPath, handlers as never)
    writeCnkdJson({ pid: process.pid, version: (pkg as { version: string }).version, sockPath: socketPath })
  }

  return {
    inProcess: opts.inProcess ?? false,
    socketPath,
    gcTickHandle: gc,
    adapters: SUPPORTED_ADAPTERS,
    async close() {
      if (stopRpc) await stopRpc()
      gc.stop()
      reg.shutdown?.()
    },
  }
}
```

- [ ] **Step 4: Add `resolveJsonModule` (if not on)**

Check `cnk/tsconfig.json` for `"resolveJsonModule": true`. If absent, add it. Run `cd cnk && npm run build` and verify no errors.

- [ ] **Step 5: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/daemon-bootstrap.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/daemon/index.ts cnk/tests/daemon-bootstrap.test.ts cnk/tsconfig.json
git commit -m "feat(cnk): UDS listener inside startDaemon with cnkd.json handshake"
```

---

### Task B9: Auto-spawn helper with flock + version check

**Files:**
- Create: `cnk/src/client/spawn.ts`
- Test: `cnk/tests/spawn-race.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/spawn-race.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '../src/client/spawn.js'

const home = path.join(tmpdir(), `cnk-spawn-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('spawn race', () => {
  it('serializes concurrent ensureDaemonRunning calls under flock', async () => {
    let spawnCount = 0
    const stub = async () => { spawnCount++; await new Promise((r) => setTimeout(r, 50)) }
    const calls = Array.from({ length: 5 }, () => ensureDaemonRunning({ spawnFn: stub, expectedVersion: '0.0.1', isAlive: () => false, isSocketConnectable: () => false }))
    await Promise.all(calls)
    expect(spawnCount).toBe(1)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/spawn-race.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/client/spawn.ts
import lockfile from 'proper-lockfile'
import fs from 'node:fs'
import { lockPath, jsonPath, sockPath } from './paths.js'
import { readCnkdJson, isVersionMatch } from '../daemon/cnkd-json.js'

export interface EnsureOptions {
  spawnFn: () => Promise<void>
  expectedVersion: string
  isAlive?: (pid: number) => boolean
  isSocketConnectable?: () => boolean
}

function defaultIsAlive(pid: number): boolean { try { process.kill(pid, 0); return true } catch { return false } }
function defaultSockConnectable(): boolean { return fs.existsSync(sockPath()) }

export async function ensureDaemonRunning(opts: EnsureOptions): Promise<void> {
  if (!fs.existsSync(lockPath())) fs.writeFileSync(lockPath(), '')
  const release = await lockfile.lock(lockPath(), { retries: { retries: 20, factor: 1, minTimeout: 25, maxTimeout: 100 } })
  try {
    const isAlive = opts.isAlive ?? defaultIsAlive
    const sockOk = opts.isSocketConnectable ?? defaultSockConnectable
    const rec = readCnkdJson()
    if (rec && isAlive(rec.pid) && isVersionMatch(rec, opts.expectedVersion) && sockOk()) return
    if (rec && isAlive(rec.pid) && !isVersionMatch(rec, opts.expectedVersion)) {
      try { process.kill(rec.pid, 'SIGTERM') } catch { /* ignore */ }
      const start = Date.now()
      while (Date.now() - start < 30_000 && isAlive(rec.pid)) await new Promise((r) => setTimeout(r, 50))
      if (isAlive(rec.pid)) try { process.kill(rec.pid, 'SIGKILL') } catch { /* ignore */ }
    }
    await opts.spawnFn()
  } finally { await release() }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/spawn-race.test.ts`
Expected: PASS — `spawnCount === 1`.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/client/spawn.ts cnk/tests/spawn-race.test.ts
git commit -m "feat(cnk): auto-spawn helper with proper-lockfile + version check"
```

---

### Task B10: Internal UDS client

**Files:**
- Create: `cnk/src/client/uds-client.ts`
- Test: `cnk/tests/uds-client.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/uds-client.test.ts
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startRpcServer } from '../src/rpc/server.js'
import { UdsClient } from '../src/client/uds-client.js'

describe('UdsClient', () => {
  it('round-trips a method call', async () => {
    const sock = path.join(tmpdir(), `cnk-client-${Date.now()}.sock`)
    const stop = await startRpcServer(sock, { echo: async (p: { msg: string }) => p })
    const client = new UdsClient(sock)
    const r = await client.call<{ msg: string }>('echo', { msg: 'hi' })
    expect(r).toEqual({ msg: 'hi' })
    await client.close()
    await stop()
  })

  it('rejects on JSON-RPC error', async () => {
    const sock = path.join(tmpdir(), `cnk-client-err-${Date.now()}.sock`)
    const stop = await startRpcServer(sock, { boom: async () => { throw new Error('nope') } })
    const client = new UdsClient(sock)
    await expect(client.call('boom', {})).rejects.toThrow(/nope/)
    await client.close()
    await stop()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/uds-client.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// cnk/src/client/uds-client.ts
import net from 'node:net'
import { ndjsonReader, ndjsonWriter } from '../rpc/ndjson-framing.js'

interface Pending { resolve(v: unknown): void; reject(e: Error): void }

export class UdsClient {
  private sock: net.Socket
  private write: (v: unknown) => void
  private nextId = 1
  private pending = new Map<number, Pending>()
  private connected: Promise<void>

  constructor(socketPath: string) {
    this.sock = net.connect(socketPath)
    this.write = ndjsonWriter((b) => this.sock.write(b))
    this.connected = new Promise((resolve, reject) => {
      this.sock.once('connect', () => resolve())
      this.sock.once('error', reject)
    })
    ;(async () => {
      try {
        for await (const frame of ndjsonReader(this.sock)) {
          const f = frame as { id?: number; result?: unknown; error?: { message: string; data?: unknown } }
          if (typeof f.id !== 'number') continue
          const p = this.pending.get(f.id)
          if (!p) continue
          this.pending.delete(f.id)
          if (f.error) { const e = new Error(f.error.message); ;(e as any).data = f.error.data; p.reject(e) }
          else p.resolve(f.result)
        }
      } catch { /* socket closed */ }
    })()
  }

  async call<T>(method: string, params: unknown): Promise<T> {
    await this.connected
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as never, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async close(): Promise<void> { await new Promise<void>((r) => { this.sock.end(); this.sock.once('close', () => r()) }) }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/uds-client.test.ts`
Expected: PASS — both cases.

- [ ] **Step 5: Commit**

```bash
git add cnk/src/client/uds-client.ts cnk/tests/uds-client.test.ts
git commit -m "feat(cnk): typed UDS JSON-RPC client"
```

---

### Task B11: Subagent survival + tail-without-daemon end-to-end

**Files:**
- Create: `cnk/tests/subagent-survival.test.ts`
- Create: `cnk/tests/tail-without-daemon.test.ts`

- [ ] **Step 1: Write subagent-survival test**

```ts
// cnk/tests/subagent-survival.test.ts
import { describe, it, expect } from 'vitest'
import { spawnSubagent } from '../src/daemon/spawn-subagent.js'

describe('subagent survival', () => {
  it('detached child outlives parent fork', async () => {
    const child = spawnSubagent('node', ['-e', 'setInterval(()=>{}, 1000)'])
    expect(child.pid).toBeGreaterThan(0)
    const pid = child.pid as number
    child.unref()
    await new Promise((r) => setTimeout(r, 100))
    let alive = true
    try { process.kill(pid, 0) } catch { alive = false }
    expect(alive).toBe(true)
    process.kill(pid, 'SIGKILL')
  })
})
```

- [ ] **Step 2: Write tail-without-daemon test**

```ts
// cnk/tests/tail-without-daemon.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = path.join(tmpdir(), `cnk-tail-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(path.join(home, 'subagents'), { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('tail without daemon', () => {
  it('streams JSONL appended after start', async () => {
    const file = path.join(home, 'subagents', 'AAA.jsonl')
    fs.writeFileSync(file, JSON.stringify({ id: 1 }) + '\n')
    const { tailFile } = await import('../src/cli/tail.js')
    const events: unknown[] = []
    const stop = tailFile('AAA', (evt) => { events.push(evt); if (events.length === 2) stop() })
    await new Promise((r) => setTimeout(r, 50))
    fs.appendFileSync(file, JSON.stringify({ id: 2 }) + '\n')
    await new Promise((r) => setTimeout(r, 200))
    expect(events.map((e: any) => e.id)).toEqual([1, 2])
  })
})
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd cnk && npx vitest run tests/subagent-survival.test.ts tests/tail-without-daemon.test.ts`
Expected: subagent-survival PASSES (pure spawn test); tail-without-daemon FAILS (`tailFile` not defined).

- [ ] **Step 4: Implement `cli/tail.ts`**

```ts
// cnk/src/cli/tail.ts
import chokidar from 'chokidar'
import fs from 'node:fs'
import path from 'node:path'
import { jsonlDir } from '../client/paths.js'

export type StopFn = () => void

export function tailFile(subagentId: string, onEvent: (evt: unknown) => void): StopFn {
  const file = path.join(jsonlDir(), `${subagentId}.jsonl`)
  let cursor = 0
  const flush = (): void => {
    if (!fs.existsSync(file)) return
    const stat = fs.statSync(file)
    if (stat.size <= cursor) return
    const buf = Buffer.alloc(stat.size - cursor)
    const fd = fs.openSync(file, 'r')
    fs.readSync(fd, buf, 0, buf.length, cursor)
    fs.closeSync(fd)
    cursor = stat.size
    for (const line of buf.toString('utf8').split('\n')) {
      if (line.length === 0) continue
      try { onEvent(JSON.parse(line)) } catch { /* skip malformed */ }
    }
  }
  flush()
  const watcher = chokidar.watch(file, { persistent: true, usePolling: process.platform === 'darwin' })
  watcher.on('change', flush).on('add', flush)
  return (): void => { void watcher.close() }
}

export async function runTailCli(args: string[]): Promise<number> {
  const id = args[0]
  if (!id) { process.stderr.write('usage: cnk tail <subagentId>\n'); return 1 }
  await new Promise<void>((resolve) => {
    const stop = tailFile(id, (evt) => {
      process.stdout.write(JSON.stringify(evt) + '\n')
      const e = evt as { type?: string }
      if (e.type === 'dev.cnk.subagent.terminal.v1') { stop(); resolve() }
    })
    process.on('SIGINT', () => { stop(); resolve() })
  })
  return 0
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd cnk && npx vitest run tests/subagent-survival.test.ts tests/tail-without-daemon.test.ts`
Expected: both PASS.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/cli/tail.ts cnk/tests/subagent-survival.test.ts cnk/tests/tail-without-daemon.test.ts
git commit -m "feat(cnk): cnk tail subcommand watches JSONL via chokidar; subagent survival test"
```

---

### Task B12: CLI dispatch / cancel / sub / rotate / status / daemon-cmd subcommands

**Files:**
- Create: `cnk/src/cli/dispatch.ts`
- Create: `cnk/src/cli/cancel.ts`
- Create: `cnk/src/cli/sub.ts`
- Create: `cnk/src/cli/rotate.ts`
- Create: `cnk/src/cli/status.ts`
- Create: `cnk/src/cli/daemon-cmd.ts`
- Test: `cnk/tests/cli-dispatch.test.ts`
- Test: `cnk/tests/read-only-no-daemon.test.ts`

- [ ] **Step 1: Write a dispatch CLI integration test**

```ts
// cnk/tests/cli-dispatch.test.ts
import { describe, it, expect } from 'vitest'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { startRpcServer } from '../src/rpc/server.js'
import { runDispatchCli } from '../src/cli/dispatch.js'

describe('cnk dispatch CLI', () => {
  it('calls daemon dispatch and prints subagentId', async () => {
    const home = path.join(tmpdir(), `cnk-cli-${Date.now()}`)
    fs.mkdirSync(home, { recursive: true })
    const prev = process.env.CNK_HOME; process.env.CNK_HOME = home
    const sock = path.join(home, 'cnkd.sock')
    fs.writeFileSync(path.join(home, 'cnkd.json'), JSON.stringify({ pid: process.pid, version: 'test', sockPath: sock, startedAt: 0 }))
    const stop = await startRpcServer(sock, { dispatch: async (_p) => ({ subagentId: 'X', terminalReached: false }) })
    const captured: string[] = []
    const code = await runDispatchCli(['--intent', 'hi', '--agent', 'mock'], { expectedVersion: 'test', writeOut: (s) => captured.push(s), spawnFn: async () => {} })
    expect(code).toBe(0)
    expect(captured.join('')).toContain('X')
    await stop()
    fs.rmSync(home, { recursive: true, force: true })
    if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME
  })
})
```

- [ ] **Step 2: Write a daemon-less status test**

```ts
// cnk/tests/read-only-no-daemon.test.ts
import { describe, it, expect } from 'vitest'
import { runStatusCli } from '../src/cli/status.js'
import { runUsageCli } from '../src/cli/usage.js'

describe('read-only commands without daemon', () => {
  it('status prints empty list without daemon', async () => {
    const out: string[] = []
    const code = await runStatusCli([], { writeOut: (s) => out.push(s) })
    expect(code).toBe(0)
  })

  it('usage --runId fails with clear msg if id missing', async () => {
    const err: string[] = []
    const code = await runUsageCli([], { writeErr: (s) => err.push(s) })
    expect(code).toBe(1)
    expect(err.join('')).toContain('--runId')
  })
})
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd cnk && npx vitest run tests/cli-dispatch.test.ts tests/read-only-no-daemon.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 4: Implement subcommand entry points**

Each entry point follows the same shape: parse args, call `UdsClient`, print result.

```ts
// cnk/src/cli/dispatch.ts
import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export interface DispatchCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runDispatchCli(argv: string[], opts: DispatchCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? (pkg as { version: string }).version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''
  if (!args.intent || !args.agent) { process.stderr.write('usage: cnk dispatch --intent <txt> --agent <name> [--model <id>] [--cwd <dir>]\n'); return 1 }
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call<{ subagentId: string }>('dispatch', { intent: args.intent, agent: args.agent, model: args.model, cwd: args.cwd })
    writeOut(JSON.stringify(r) + '\n')
    return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}
```

```ts
// cnk/src/cli/cancel.ts
import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export interface CancelCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runCancelCli(argv: string[], opts: CancelCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? (pkg as { version: string }).version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const id = argv[0]
  if (!id) { process.stderr.write('usage: cnk cancel <subagentId>\n'); return 1 }
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call('cancel', { subagentId: id })
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}
```

```ts
// cnk/src/cli/sub.ts
import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export interface SubCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

const METHOD: Record<string, string> = { create: 'subscribe', delete: 'unsubscribe', list: 'list_subscriptions', ping: 'sub_ping' }

export async function runSubCli(argv: string[], opts: SubCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? (pkg as { version: string }).version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const action = argv[0]
  const method = METHOD[action ?? '']
  if (!method) { process.stderr.write('usage: cnk sub (create|delete|list|ping) [args...]\n'); return 1 }
  const params: Record<string, string> = {}
  for (let i = 1; i < argv.length; i += 2) params[argv[i].replace(/^--/, '')] = argv[i + 1] ?? ''
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call(method, params)
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}
```

```ts
// cnk/src/cli/rotate.ts
import { UdsClient } from '../client/uds-client.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { sockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export interface RotateCliOptions { expectedVersion?: string; writeOut?: (s: string) => void; spawnFn?: () => Promise<void> }

export async function runRotateCli(_argv: string[], opts: RotateCliOptions = {}): Promise<number> {
  const expected = opts.expectedVersion ?? (pkg as { version: string }).version
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  await ensureDaemonRunning({ spawnFn: opts.spawnFn ?? defaultSpawn, expectedVersion: expected })
  const client = new UdsClient(sockPath())
  try {
    const r = await client.call('rotate_signing_key', {})
    writeOut(JSON.stringify(r) + '\n'); return 0
  } finally { await client.close() }
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}
```

Each of the above repeats the dispatch shape verbatim because per-task self-containment matters; an implementer reading B12 in isolation must not need to scroll back to copy from `dispatch.ts`.

```ts
// cnk/src/cli/status.ts
import Database from 'better-sqlite3'
import { dbPath } from '../client/paths.js'
import fs from 'node:fs'

export interface StatusCliOptions { writeOut?: (s: string) => void }

export async function runStatusCli(_argv: string[], opts: StatusCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  if (!fs.existsSync(dbPath())) { writeOut('no runs yet\n'); return 0 }
  const db = new Database(dbPath(), { readonly: true })
  const rows = db.prepare('SELECT subagent_id, pid, adapter, started_at FROM subagent_pids ORDER BY started_at DESC LIMIT 20').all() as Array<{ subagent_id: string; pid: number; adapter: string; started_at: number }>
  db.close()
  for (const r of rows) writeOut(`${r.subagent_id}\t${r.adapter}\t${new Date(r.started_at).toISOString()}\n`)
  if (rows.length === 0) writeOut('no live runs\n')
  return 0
}
```

```ts
// cnk/src/cli/usage.ts (move from src/usage.ts under same name; preserve existing computeUsage / formatHumanReadable / formatJson exports; add runUsageCli wrapper)
import { computeUsage, formatHumanReadable, formatJson } from '../usage.js'

export interface UsageCliOptions { writeOut?: (s: string) => void; writeErr?: (s: string) => void }

export async function runUsageCli(argv: string[], opts: UsageCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const idIdx = argv.indexOf('--runId')
  const json = argv.includes('--json')
  if (idIdx === -1 || !argv[idIdx + 1]) { writeErr('usage: cnk usage --runId <subagentId> [--json]\n'); return 1 }
  const r = computeUsage(argv[idIdx + 1])
  writeOut((json ? formatJson(r) : formatHumanReadable(r)) + '\n')
  return 0
}

export { computeUsage, formatHumanReadable, formatJson }
```

```ts
// cnk/src/cli/daemon-cmd.ts
import { startDaemon } from '../daemon/index.js'
import { sockPath } from '../client/paths.js'
import { reAttachSubagents } from '../daemon/re-attach.js'
import fs from 'node:fs'
import { logPath } from '../client/paths.js'

export async function runDaemonCli(argv: string[]): Promise<number> {
  const sub = argv[0] ?? 'start'
  if (sub === 'start') {
    const detach = argv.includes('--detach')
    if (detach) { process.stdout.write(`cnk daemon starting at ${sockPath()}\n`); /* parent CLI returned; child continues */ }
    const handle = await startDaemon({ socketPath: sockPath() })
    await reAttachSubagents({ sealCrashed: async (id) => fs.appendFileSync(logPath(), `seal ${id}\n`) })
    process.on('SIGTERM', () => { void handle.close().then(() => process.exit(0)) })
    process.on('SIGINT', () => { void handle.close().then(() => process.exit(0)) })
    await new Promise(() => { /* run until signaled */ })
    return 0
  }
  if (sub === 'stop') {
    // SIGTERM the pid in cnkd.json
    const { readCnkdJson } = await import('../daemon/cnkd-json.js')
    const rec = readCnkdJson()
    if (!rec) { process.stderr.write('no daemon running\n'); return 1 }
    try { process.kill(rec.pid, 'SIGTERM') } catch { /* already dead */ }
    return 0
  }
  if (sub === 'status') {
    const { readCnkdJson } = await import('../daemon/cnkd-json.js')
    const rec = readCnkdJson()
    process.stdout.write(rec ? JSON.stringify(rec) + '\n' : 'not running\n')
    return 0
  }
  process.stderr.write('usage: cnk daemon (start|stop|status)\n')
  return 1
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd cnk && npx vitest run tests/cli-dispatch.test.ts tests/read-only-no-daemon.test.ts`
Expected: both PASS.

- [ ] **Step 6: Commit**

```bash
git add cnk/src/cli/ cnk/tests/cli-dispatch.test.ts cnk/tests/read-only-no-daemon.test.ts
git commit -m "feat(cnk): CLI subcommands dispatch/cancel/sub/rotate/tail/status/usage/daemon"
```

---

### Task B13: Wire `cli.ts` to route new subcommands

**Files:**
- Modify: `cnk/src/cli.ts`

- [ ] **Step 1: Replace the body of `cli.ts`**

```ts
#!/usr/bin/env node
import { runDispatchCli } from './cli/dispatch.js'
import { runCancelCli } from './cli/cancel.js'
import { runSubCli } from './cli/sub.js'
import { runRotateCli } from './cli/rotate.js'
import { runTailCli } from './cli/tail.js'
import { runStatusCli } from './cli/status.js'
import { runUsageCli } from './cli/usage.js'
import { runDaemonCli } from './cli/daemon-cmd.js'
import { startMcpShim } from './mcp/shim.js'

const cmd = process.argv[2]
const rest = process.argv.slice(3)

const route: Record<string, (a: string[]) => Promise<number>> = {
  dispatch: runDispatchCli,
  cancel: runCancelCli,
  sub: runSubCli,
  rotate: runRotateCli,
  tail: runTailCli,
  status: runStatusCli,
  usage: runUsageCli,
  daemon: runDaemonCli,
  serve: async () => { await startMcpShim(); return 0 },
}

const fn = route[cmd ?? '']
if (!fn) {
  process.stderr.write('usage: cnk <dispatch|cancel|sub|rotate|tail|status|usage|daemon|serve> ...\n')
  process.exit(1)
}
fn(rest).then((code) => process.exit(code)).catch((err) => {
  process.stderr.write(`cnk ${cmd} failed: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(2)
})
```

- [ ] **Step 2: Build clean**

Run: `cd cnk && npm run build`
Expected: tsc emits no errors.

- [ ] **Step 3: Smoke-test**

Run: `cd cnk && node dist/cli.js 2>&1 || true`
Expected: prints the usage line and exits 1.

- [ ] **Step 4: Commit**

```bash
git add cnk/src/cli.ts
git commit -m "feat(cnk): cli.ts routes new subcommands"
```

---

### Task B14: MCP shim with frozen tool defs + golden parity test

**Files:**
- Create: `cnk/src/mcp/tool-defs.ts`
- Create: `cnk/src/mcp/shim.ts`
- Create: `cnk/tests/mcp-shim-parity.test.ts`
- Create: `cnk/tests/golden/mcp-tools-list.json`
- Modify: `cnk/src/stdio-server.ts` — DELETE

- [ ] **Step 1: Capture the current MCP `tools/list` response as the golden file**

Run: `cd cnk && node -e "import('./dist/stdio-server.js').then(m => console.log(JSON.stringify(m.TOOL_DEFS, null, 2)))" > tests/golden/mcp-tools-list.json`

Verify with `wc -l tests/golden/mcp-tools-list.json` that it captured the 8 tools.

- [ ] **Step 2: Write the parity test**

```ts
// cnk/tests/mcp-shim-parity.test.ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { TOOL_DEFS } from '../src/mcp/tool-defs.js'

describe('MCP shim parity', () => {
  it('tool definitions match the golden file byte-for-byte (modulo whitespace)', () => {
    const golden = JSON.parse(readFileSync(path.join(import.meta.dirname, 'golden', 'mcp-tools-list.json'), 'utf8'))
    expect(JSON.parse(JSON.stringify(TOOL_DEFS))).toEqual(golden)
  })
})
```

- [ ] **Step 3: Move TOOL_DEFS into the new module**

Read `cnk/src/stdio-server.ts:62-191` and copy the entire `TOOL_DEFS` array literal verbatim into `cnk/src/mcp/tool-defs.ts`. Add `export const TOOL_DEFS = [...] as const`. Also copy `validateDispatchInput` if it lives in `stdio-server.ts`.

```ts
// cnk/src/mcp/tool-defs.ts
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'

export const TOOL_DEFS = [
  // copy verbatim from stdio-server.ts:62-191
] as const

// copy validateDispatchInput from stdio-server.ts here as well
```

- [ ] **Step 4: Implement the shim**

```ts
// cnk/src/mcp/shim.ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { TOOL_DEFS } from './tool-defs.js'
import { ensureDaemonRunning } from '../client/spawn.js'
import { UdsClient } from '../client/uds-client.js'
import { sockPath } from '../client/paths.js'
import pkg from '../../package.json' with { type: 'json' }

export async function startMcpShim(): Promise<void> {
  await ensureDaemonRunning({ spawnFn: defaultSpawn, expectedVersion: (pkg as { version: string }).version })
  const client = new UdsClient(sockPath())
  const server = new Server({ name: 'cnk', version: (pkg as { version: string }).version }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFS }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const result = await client.call(req.params.name, req.params.arguments ?? {})
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

async function defaultSpawn(): Promise<void> {
  const { spawn } = await import('node:child_process')
  spawn(process.execPath, [new URL('../cli.js', import.meta.url).pathname, 'daemon', 'start', '--detach'], { detached: true, stdio: 'ignore' }).unref()
  await new Promise((r) => setTimeout(r, 250))
}
```

- [ ] **Step 5: Run parity test**

Run: `cd cnk && npx vitest run tests/mcp-shim-parity.test.ts`
Expected: PASS.

- [ ] **Step 6: Delete `stdio-server.ts`**

Run: `cd cnk && git rm src/stdio-server.ts`

If anything outside the deleted file imports from `./stdio-server.js` (`grep -rn "stdio-server" src tests`), repoint those imports to `./mcp/tool-defs.js` (for `TOOL_DEFS` / `validateDispatchInput`) or remove them.

- [ ] **Step 7: Build + full test sweep**

Run: `cd cnk && npm run build && npm test`
Expected: build clean; **all** existing 366 + new tests pass; no skips beyond the original 10.

- [ ] **Step 8: Commit**

```bash
git add cnk/src/mcp/ cnk/tests/mcp-shim-parity.test.ts cnk/tests/golden/mcp-tools-list.json cnk/src/stdio-server.ts
git commit -m "feat(cnk): MCP shim translates to UDS; remove stdio-server; parity golden"
```

---

### Task B15: Version-skew handling integration test

**Files:**
- Create: `cnk/tests/version-skew.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// cnk/tests/version-skew.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureDaemonRunning } from '../src/client/spawn.js'
import { writeCnkdJson } from '../src/daemon/cnkd-json.js'

const home = path.join(tmpdir(), `cnk-skew-${Date.now()}`)
let prev: string | undefined
beforeEach(() => { prev = process.env.CNK_HOME; process.env.CNK_HOME = home; fs.mkdirSync(home, { recursive: true }) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); if (prev) process.env.CNK_HOME = prev; else delete process.env.CNK_HOME })

describe('version skew', () => {
  it('SIGTERMs old daemon and respawns when version mismatches', async () => {
    writeCnkdJson({ pid: 99999999, version: 'old', sockPath: 's' })
    const sigtermed: number[] = []
    let respawned = false
    await ensureDaemonRunning({
      spawnFn: async () => { respawned = true },
      expectedVersion: 'new',
      isAlive: (p) => { if (p === 99999999) { sigtermed.push(p); return false } return false },
      isSocketConnectable: () => false,
    })
    expect(respawned).toBe(true)
    expect(sigtermed).toContain(99999999)
  })
})
```

- [ ] **Step 2: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/version-skew.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add cnk/tests/version-skew.test.ts
git commit -m "test(cnk): version-skew triggers SIGTERM + respawn"
```

---

### Task B16: Phase B final sweep + Phase B commit message

- [ ] **Step 1: Build clean**

Run: `cd cnk && npm run build`
Expected: tsc emits no errors.

- [ ] **Step 2: Full test suite**

Run: `cd cnk && npm test`
Expected: all 366 + new tests PASS, 10 skipped (unchanged).

- [ ] **Step 3: Manual smoke test — dispatch a mock subagent end-to-end**

```bash
cd cnk
rm -rf /tmp/cnk-smoke && mkdir /tmp/cnk-smoke
CNK_HOME=/tmp/cnk-smoke node dist/cli.js daemon start --detach &
sleep 1
CNK_HOME=/tmp/cnk-smoke node dist/cli.js dispatch --intent 'hello' --agent mock
CNK_HOME=/tmp/cnk-smoke node dist/cli.js daemon status
CNK_HOME=/tmp/cnk-smoke node dist/cli.js daemon stop
```
Expected: dispatch prints a JSON object with `subagentId`; daemon status prints the cnkd.json record; daemon stop returns 0.

- [ ] **Step 4: Squash Phase B commits if needed**

If the implementer prefers a single Phase B commit per the spec's "two commits inside one PR" guidance, run:

```bash
# verify commits since the Phase A commit
git log --oneline $(git merge-base HEAD main)..HEAD
# soft reset to the Phase A commit; recommit as one
git reset --soft <phase-A-commit-sha>
git commit -m "feat(cnk): UDS surface, MCP shim, new CLI subcommands"
```

This is optional; the per-task commits also satisfy review.

- [ ] **Step 5: Final commit (no-op if already squashed)**

If commits are kept granular, no final commit is needed — Phase B is the sum of B1–B15 commits.

---

## Risks revisited at execution time

The implementer should re-read spec §11 before starting Phase B. Key reminders:

- macOS chokidar polling fallback is enabled in `cli/tail.ts` Step 4 of Task B11. Do not remove `usePolling` without retesting on macOS.
- `process.kill(pid, 0)` is a portability liveness check across POSIX. Do not replace with `ps`.
- The MCP-shim parity test (B14) is **load-bearing** for backwards compatibility. If it fails, do NOT relax it — fix the shim. A deliberate schema change requires a separate, reviewed commit that updates `cnk/tests/golden/mcp-tools-list.json`.
- Subagent processes must be spawned with `detached: true` (Task B5). Do NOT add `await child` or `child.on('exit')` blocks that turn this back into a foreground spawn.

---

## Out of Scope (post-migration follow-ups)

Per spec §12: HTTP-over-UDS debug surface, remote/multi-host, Windows named pipes, auth/multi-tenant. Do not introduce any of these in this plan.
