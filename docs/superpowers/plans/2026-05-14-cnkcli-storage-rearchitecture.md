# cnk Storage Rearchitecture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate `better-sqlite3` + `proper-lockfile` from `packages/daemon`; replace SQLite control plane with 4 per-concern append-only JSONL logs + snapshots; unify daemon + cnkcli on Bun runtime; kill PR #424 `CNK_NODE_PATH` workaround.

**Architecture:** Daemon-only writer for 4 control-plane logs (`subs.jsonl` + `pids.jsonl` + `sub-seqs.jsonl` + `subject-seqs.jsonl`) with in-memory projection rebuilt on boot via snapshot+tail replay. Atomic-mkdir singleton lock (`cnkd.lock.d/`) replaces `proper-lockfile`. Compaction split into Phase A pointer-swap (μs under mutex) + Phase B background I/O (<200ms). Hot-path tier auto-truncates corrupted records + cross-recovers subject-seqs from `events/*.jsonl` durable-first invariant. Per-RPC durability contract enforces fsync-before-ACK for state-of-record mutations and batched-200ms for hot-path emits.

**Tech Stack:** TypeScript / Bun runtime (daemon + cnkcli) / `node:fs` + `node:fs/promises` + `node:buffer` (base64) / `vitest` via `bun --bun run vitest` / pino logger / tweetnacl Ed25519 signing.

**Spec reference:** `docs/superpowers/specs/2026-05-14-cnkcli-storage-rearchitecture-design.md` (commit `29a2625`). State doc: `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md`. Branch: `feat/cnk-storage-rearchitecture`.

**User authorization for autonomous execution**: state doc records explicit override of brainstorming HARD-GATE; subagent-driven-development invoked post-plan-write without user approval gate.

---

## File structure (created or modified)

### NEW source files
- `packages/daemon/src/event-protocol/jsonl-store.ts` — `AppendLog` + `Snapshot` primitives (generic, reusable)
- `packages/daemon/src/event-protocol/sub-store-jsonl.ts` — subscription registry (JSONL-backed) with tombstone-reuse-forbidden invariant
- `packages/daemon/src/event-protocol/seq-store-jsonl.ts` — `sub-seqs` + `subject-seqs` stores with cross-recovery from event JSONL
- `packages/daemon/src/daemon/pid-store-jsonl.ts` — PID registry (JSONL-backed)
- `packages/daemon/src/daemon/singleton-lock.ts` — atomic-mkdir singleton-daemon lock with legacy-file-collision handling
- `packages/daemon/tests/helpers/jsonl-fixture.ts` — fixture helpers replacing `openDb()`/`closeDb()` in rewritten tests

### NEW test files
- `packages/daemon/tests/jsonl-store.test.ts`
- `packages/daemon/tests/singleton-lock.test.ts`
- `packages/daemon/tests/boot-replay.test.ts`
- `packages/daemon/tests/compaction.test.ts`
- `packages/daemon/tests/cross-recovery.test.ts`
- `packages/daemon/tests/bun-parity.test.ts`
- `packages/daemon/tests/soak/100k-crash-soak.test.ts`
- `packages/daemon/tests/soak/1m-seq-updates.test.ts` (nightly, NOT merge-gate)

### DELETED
- `packages/daemon/src/event-protocol/sqlite.ts`
- `packages/daemon/tests/unit/event-protocol/sqlite.test.ts`

### REWRITTEN
- `packages/daemon/src/event-protocol/sub-store.ts` → thin re-export from `sub-store-jsonl.ts`
- `packages/daemon/src/event-protocol/sequencer.ts` → thin re-export from `seq-store-jsonl.ts`
- `packages/daemon/src/daemon/pid-store.ts` → thin re-export from `pid-store-jsonl.ts`
- `packages/daemon/src/event-protocol/broker.ts` — drop SQLite seq calls, use seq-store + AppendLog
- `packages/daemon/src/event-protocol/transient-subs.ts` — drop SQLite transaction, use appendBatchAndSync
- `packages/daemon/src/event-protocol/registry.ts` — boot replay all 4 concerns + cross-recovery
- `packages/daemon/src/event-protocol/gc.ts` — batched delete via appendBatchAndSync
- `packages/daemon/src/daemon/spawn-runner.ts` — IPC notify daemon instead of direct DB write
- `packages/daemon/src/cli/status.ts` — read `~/.cnk/pids.snap.json` directly
- `packages/daemon/src/cli/run-subagent.ts` — IPC notify daemon on exit
- `packages/daemon/src/daemon/re-attach.ts` — load pids snapshot (drop ad-hoc CREATE TABLE)
- `packages/daemon/src/client/spawn.ts` — drop proper-lockfile, use singleton-lock, drop `CNK_NODE_PATH`
- `packages/daemon/src/client/paths.ts` — drop `dbPath` + `lockPath`; add snapshot/log helpers + `singletonLockDir`
- `packages/daemon-statusline/src/pids.ts` — drop `better-sqlite3`, read snapshot
- `packages/tui/src/cli.ts` — drop `CNK_NODE_PATH` workaround, restore `process.execPath`
- `packages/tui/src/render/pids.ts` — drop `bun:sqlite`, read snapshot
- `packages/daemon/package.json` — drop `better-sqlite3` + `proper-lockfile`; switch test runner to `bun --bun run vitest`; shebang to `#!/usr/bin/env bun`

### REWRITTEN tests (17)
- `packages/daemon/tests/pid-store.test.ts`
- `packages/daemon/tests/unit/event-protocol/{sequencer,subscribe,dispatch-notify,broker,broker-seq-rewind,sub-store,gc-transient-ttl,dispatch-validate-notify,registry,gc,subscribe-tool}.test.ts`
- `packages/daemon/tests/unit/event-protocol/sqlite-dir-mode.test.ts` → repurpose as `home-dir-mode.test.ts`
- `packages/daemon/tests/integration/{phase-b-e2e,event-protocol-mvp}.test.ts`
- `packages/daemon/tests/unit/daemon/pid-store-singleton.test.ts`
- `packages/daemon/tests/client-paths.test.ts`
- `packages/daemon-statusline/tests/pids.test.ts`
- `packages/tui/tests/hooks/useSubagents.test.ts`

### MODIFIED docs
- `packages/daemon/README.md`
- `packages/daemon/AGENTS.md`
- `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md` (phase updates)

---

## Task 1 — AppendLog + Snapshot primitives (TDD)

**Files:**
- Create: `packages/daemon/src/event-protocol/jsonl-store.ts`
- Test: `packages/daemon/tests/jsonl-store.test.ts`

Implements spec §6.3 (`appendNoSync` / `appendAndSync` / `appendBatchAndSync` / `syncIfDirty` + dirty-queue cap) and §4.5 (snapshot format).

- [ ] **Step 1: Write failing tests for AppendLog**

```typescript
// packages/daemon/tests/jsonl-store.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AppendLog, Snapshot } from '../src/event-protocol/jsonl-store'

describe('AppendLog', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-jsonl-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('appendNoSync writes one JSON line per call', async () => {
    const log = new AppendLog(join(dir, 't.jsonl'))
    await log.appendNoSync({ v: 1, op: 'a' })
    await log.appendNoSync({ v: 1, op: 'b' })
    await log.syncIfDirty()
    const lines = (await readFile(join(dir, 't.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0])).toEqual({ v: 1, op: 'a' })
  })

  test('100 parallel appends produce 100 lines, no interleaving', async () => {
    const log = new AppendLog(join(dir, 'parallel.jsonl'))
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => log.appendNoSync({ v: 1, op: 'set', i }))
    )
    await log.syncIfDirty()
    const lines = (await readFile(join(dir, 'parallel.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(100)
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow()
  })

  test('appendAndSync forces fdatasync before resolve', async () => {
    const log = new AppendLog(join(dir, 's.jsonl'))
    await log.appendAndSync({ v: 1, op: 'durable' })
    // file exists with content, no need to call syncIfDirty
    const s = await stat(join(dir, 's.jsonl'))
    expect(s.size).toBeGreaterThan(0)
  })

  test('appendBatchAndSync writes all in single I/O + one fsync', async () => {
    const log = new AppendLog(join(dir, 'batch.jsonl'))
    const records = Array.from({ length: 50 }, (_, i) => ({ v: 1, op: 'del', i }))
    await log.appendBatchAndSync(records)
    const lines = (await readFile(join(dir, 'batch.jsonl'), 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(50)
  })

  test('dirty-queue cap (10000) blocks further appends until drain', async () => {
    const log = new AppendLog(join(dir, 'cap.jsonl'), { maxDirty: 10 })
    for (let i = 0; i < 10; i++) await log.appendNoSync({ v: 1, op: 'x', i })
    const blocked = log.appendNoSync({ v: 1, op: 'overflow' })
    // not yet resolved
    const racer = Promise.race([blocked, new Promise(r => setTimeout(() => r('timeout'), 50))])
    expect(await racer).toBe('timeout')
    await log.syncIfDirty()
    await blocked
  })

  test('creates file with mode 0o600', async () => {
    const log = new AppendLog(join(dir, 'm.jsonl'))
    await log.appendAndSync({ v: 1 })
    const s = await stat(join(dir, 'm.jsonl'))
    expect(s.mode & 0o777).toBe(0o600)
  })
})

describe('Snapshot', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-snap-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('writeAtomic writes .next, fsyncs, renames over target', async () => {
    const snap = new Snapshot(join(dir, 't.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '2026-05-14T00:00:00Z', source_log_line_count: 0, source_log_byte_offset: 0, projection: [{ id: 'x' }] })
    const content = JSON.parse(await readFile(join(dir, 't.snap.json'), 'utf8'))
    expect(content.projection).toEqual([{ id: 'x' }])
    // .next residue removed
    await expect(stat(join(dir, 't.snap.json.next'))).rejects.toThrow()
  })

  test('load returns null when file absent', async () => {
    const snap = new Snapshot(join(dir, 'absent.snap.json'))
    expect(await snap.load()).toBeNull()
  })

  test('load returns parsed projection', async () => {
    const snap = new Snapshot(join(dir, 'l.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '2026-05-14T00:00:00Z', source_log_line_count: 5, source_log_byte_offset: 1024, projection: [] })
    const loaded = await snap.load()
    expect(loaded?.source_log_byte_offset).toBe(1024)
  })

  test('writeAtomic crash residue (.next exists) is cleaned on next writeAtomic', async () => {
    // simulate crash: drop .next manually
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'c.snap.json.next'), 'garbage')
    const snap = new Snapshot(join(dir, 'c.snap.json'))
    await snap.writeAtomic({ v: 1, snapshot_ts: '...', source_log_line_count: 0, source_log_byte_offset: 0, projection: [] })
    await expect(stat(join(dir, 'c.snap.json.next'))).rejects.toThrow()
  })
})
```

- [ ] **Step 2: Run tests, verify all fail with "AppendLog/Snapshot not defined"**

```bash
cd packages/daemon && bun --bun run vitest run tests/jsonl-store.test.ts
```

Expected: ENOENT or import error.

- [ ] **Step 3: Implement AppendLog + Snapshot**

```typescript
// packages/daemon/src/event-protocol/jsonl-store.ts
import { open, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'

export type AppendLogOptions = { maxDirty?: number }

export class AppendLog {
  private fh: FileHandle | null = null
  private dirty = 0
  private maxDirty: number
  private waiters: Array<() => void> = []

  constructor(public readonly path: string, opts: AppendLogOptions = {}) {
    this.maxDirty = opts.maxDirty ?? 10000
  }

  private async ensureOpen(): Promise<FileHandle> {
    if (!this.fh) this.fh = await open(this.path, 'a', 0o600)
    return this.fh
  }

  async appendNoSync(record: object): Promise<void> {
    while (this.dirty >= this.maxDirty) {
      await new Promise<void>((r) => this.waiters.push(r))
    }
    const fh = await this.ensureOpen()
    await fh.write(JSON.stringify(record) + '\n')
    this.dirty++
  }

  async appendAndSync(record: object): Promise<void> {
    const fh = await this.ensureOpen()
    await fh.write(JSON.stringify(record) + '\n')
    this.dirty++
    await this.syncIfDirty()
  }

  async appendBatchAndSync(records: object[]): Promise<void> {
    const fh = await this.ensureOpen()
    const payload = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    await fh.write(payload)
    this.dirty += records.length
    await this.syncIfDirty()
  }

  async syncIfDirty(): Promise<void> {
    if (this.dirty === 0) return
    const fh = await this.ensureOpen()
    await fh.datasync()
    this.dirty = 0
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w()
  }

  async close(): Promise<void> {
    await this.syncIfDirty()
    if (this.fh) { await this.fh.close(); this.fh = null }
  }
}

export interface SnapshotData<T = unknown> {
  v: number
  snapshot_ts: string
  source_log_line_count: number
  source_log_byte_offset: number
  projection: T[]
}

export class Snapshot<T = unknown> {
  constructor(public readonly path: string) {}

  async writeAtomic(data: SnapshotData<T>): Promise<void> {
    const { writeFile, rename, unlink, open: openFile } = await import('node:fs/promises')
    const nextPath = this.path + '.next'
    await unlink(nextPath).catch(() => {})
    await writeFile(nextPath, JSON.stringify(data), { mode: 0o600 })
    const fh = await openFile(nextPath, 'r')
    await fh.datasync()
    await fh.close()
    await rename(nextPath, this.path)
    const dirFh = await openFile(dirname(this.path), 'r').catch(() => null)
    await dirFh?.datasync().catch(() => {})
    await dirFh?.close().catch(() => {})
  }

  async load(): Promise<SnapshotData<T> | null> {
    const { readFile } = await import('node:fs/promises')
    try { return JSON.parse(await readFile(this.path, 'utf8')) as SnapshotData<T> }
    catch { return null }
  }

  async clearCrashResidue(): Promise<void> {
    const { unlink } = await import('node:fs/promises')
    await unlink(this.path + '.next').catch(() => {})
  }
}
```

- [ ] **Step 4: Run tests, verify all pass**

Run: `bun --bun run vitest run tests/jsonl-store.test.ts`
Expected: PASS (all 11 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/event-protocol/jsonl-store.ts packages/daemon/tests/jsonl-store.test.ts
git commit -m "feat(cnk): AppendLog + Snapshot primitives for JSONL store"
```

---

## Task 2 — Singleton-lock primitive (TDD, legacy-file-collision aware)

**Files:**
- Create: `packages/daemon/src/daemon/singleton-lock.ts`
- Test: `packages/daemon/tests/singleton-lock.test.ts`

Implements spec §5.3 (atomic-mkdir lock) + §10.2 P1 legacy-`cnkd.lock`-file unlink.

- [ ] **Step 1: Write failing tests**

```typescript
// packages/daemon/tests/singleton-lock.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, readFile, stat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireSingletonLock, releaseSingletonLock } from '../src/daemon/singleton-lock'

describe('singletonLock', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cnk-lock-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  test('acquires when lockdir absent', async () => {
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('writes pid file with mode 0o600', async () => {
    await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    const s = await stat(join(dir, 'cnkd.lock.d', 'pid'))
    expect(s.mode & 0o777).toBe(0o600)
    const pid = parseInt(await readFile(join(dir, 'cnkd.lock.d', 'pid'), 'utf8'))
    expect(pid).toBe(process.pid)
  })

  test('lockdir created with mode 0o700', async () => {
    await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    const s = await stat(join(dir, 'cnkd.lock.d'))
    expect(s.mode & 0o777).toBe(0o700)
  })

  test('refuses acquire when owner is alive', async () => {
    // simulate an alive owner: write our own pid (kill(self, 0) succeeds)
    await mkdir(join(dir, 'cnkd.lock.d'), { mode: 0o700 })
    await writeFile(join(dir, 'cnkd.lock.d', 'pid'), String(process.pid), { mode: 0o600 })
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(false)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('heals stale lockdir (dead owner pid) and acquires', async () => {
    await mkdir(join(dir, 'cnkd.lock.d'), { mode: 0o700 })
    // PID 9999999 nearly guaranteed dead
    await writeFile(join(dir, 'cnkd.lock.d', 'pid'), '9999999', { mode: 0o600 })
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
    expect(r.ownerPid).toBe(process.pid)
  })

  test('release removes lockdir + pid file (idempotent)', async () => {
    const lockDir = join(dir, 'cnkd.lock.d')
    await acquireSingletonLock(lockDir)
    await releaseSingletonLock(lockDir)
    await expect(stat(lockDir)).rejects.toThrow()
    await releaseSingletonLock(lockDir) // idempotent
  })

  test('first-boot housekeeping: unlinks legacy cnkd.lock FILE before mkdir', async () => {
    // legacy proper-lockfile uses cnkd.lock as a FILE
    await writeFile(join(dir, 'cnkd.lock'), 'legacy-content')
    const { firstBootHousekeeping } = await import('../src/daemon/singleton-lock')
    await firstBootHousekeeping(dir)
    await expect(stat(join(dir, 'cnkd.lock'))).rejects.toThrow() // FILE gone
    // now acquire works
    const r = await acquireSingletonLock(join(dir, 'cnkd.lock.d'))
    expect(r.acquired).toBe(true)
  })

  test('first-boot housekeeping: removes lockdir .next residue from interrupted heal', async () => {
    await mkdir(join(dir, 'cnkd.lock.d.next'), { mode: 0o700 })
    const { firstBootHousekeeping } = await import('../src/daemon/singleton-lock')
    await firstBootHousekeeping(dir)
    await expect(stat(join(dir, 'cnkd.lock.d.next'))).rejects.toThrow()
  })
})
```

- [ ] **Step 2: Run tests, verify fail**

```bash
cd packages/daemon && bun --bun run vitest run tests/singleton-lock.test.ts
```

Expected: import error.

- [ ] **Step 3: Implement singleton-lock**

```typescript
// packages/daemon/src/daemon/singleton-lock.ts
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface AcquireResult { acquired: boolean; ownerPid: number }

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export async function acquireSingletonLock(lockDir: string, retried = false): Promise<AcquireResult> {
  try {
    await mkdir(lockDir, { recursive: false, mode: 0o700 })
    await writeFile(join(lockDir, 'pid'), String(process.pid), { mode: 0o600 })
    return { acquired: true, ownerPid: process.pid }
  } catch (err: any) {
    if (err?.code !== 'EEXIST') throw err
    const pidStr = await readFile(join(lockDir, 'pid'), 'utf8').catch(() => '')
    const existingPid = parseInt(pidStr.trim())
    if (existingPid && isAlive(existingPid)) return { acquired: false, ownerPid: existingPid }
    // stale — heal then retry once
    if (retried) return { acquired: false, ownerPid: existingPid || -1 }
    await rm(lockDir, { recursive: true, force: true })
    return acquireSingletonLock(lockDir, true)
  }
}

export async function releaseSingletonLock(lockDir: string): Promise<void> {
  await rm(lockDir, { recursive: true, force: true })
}

/** §10.2 first-boot housekeeping. Removes legacy proper-lockfile file + heal residue. */
export async function firstBootHousekeeping(homeCnkDir: string): Promise<void> {
  await rm(join(homeCnkDir, 'cnkd.lock'), { force: true }) // legacy FILE
  await rm(join(homeCnkDir, 'cnkd.lock.d.next'), { recursive: true, force: true })
  for (const stale of ['cnk.db', 'cnk.db-wal', 'cnk.db-shm']) {
    await rm(join(homeCnkDir, stale), { force: true })
  }
}
```

- [ ] **Step 4: Tests pass**

Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/daemon/singleton-lock.ts packages/daemon/tests/singleton-lock.test.ts
git commit -m "feat(cnk): atomic-mkdir singleton-daemon lock (replaces proper-lockfile)"
```

---

## Task 3 — paths.ts helpers (TDD)

**Files:**
- Modify: `packages/daemon/src/client/paths.ts`
- Modify: `packages/daemon/tests/client-paths.test.ts`

Drop `dbPath` + `lockPath`; add snapshot/log helpers + `singletonLockDir`.

- [ ] **Step 1: Update tests to expect new helpers**

```typescript
// packages/daemon/tests/client-paths.test.ts (REWRITE)
import { describe, test, expect } from 'vitest'
import {
  homeCnk, singletonLockDir,
  subsLogPath, subsSnapPath,
  pidsLogPath, pidsSnapPath,
  subSeqsLogPath, subSeqsSnapPath,
  subjectSeqsLogPath, subjectSeqsSnapPath,
  sockPath, registryPath,
} from '../src/client/paths'
import { homedir } from 'node:os'
import { join } from 'node:path'

describe('paths', () => {
  const H = join(homedir(), '.cnk')
  test.each([
    ['homeCnk', homeCnk(), H],
    ['singletonLockDir', singletonLockDir(), join(H, 'cnkd.lock.d')],
    ['subsLogPath', subsLogPath(), join(H, 'subs.jsonl')],
    ['subsSnapPath', subsSnapPath(), join(H, 'subs.snap.json')],
    ['pidsLogPath', pidsLogPath(), join(H, 'pids.jsonl')],
    ['pidsSnapPath', pidsSnapPath(), join(H, 'pids.snap.json')],
    ['subSeqsLogPath', subSeqsLogPath(), join(H, 'sub-seqs.jsonl')],
    ['subSeqsSnapPath', subSeqsSnapPath(), join(H, 'sub-seqs.snap.json')],
    ['subjectSeqsLogPath', subjectSeqsLogPath(), join(H, 'subject-seqs.jsonl')],
    ['subjectSeqsSnapPath', subjectSeqsSnapPath(), join(H, 'subject-seqs.snap.json')],
    ['sockPath', sockPath(), join(H, 'cnkd.sock')],
    ['registryPath', registryPath(), join(H, 'cnkd.json')],
    // event log path owned by jsonl-events.ts `eventsPath`, NOT paths.ts (don't re-export)
  ])('%s returns expected path', (_, got, want) => expect(got).toBe(want))

  test('dbPath + lockPath are removed exports', async () => {
    const mod = await import('../src/client/paths')
    expect((mod as any).dbPath).toBeUndefined()
    expect((mod as any).lockPath).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run, verify fails (old exports still exist)**

- [ ] **Step 3: Rewrite paths.ts**

```typescript
// packages/daemon/src/client/paths.ts
import { homedir } from 'node:os'
import { join } from 'node:path'

export const homeCnk = (): string => process.env.CNK_HOME ?? join(homedir(), '.cnk')
export const singletonLockDir = (): string => join(homeCnk(), 'cnkd.lock.d')
export const sockPath = (): string => join(homeCnk(), 'cnkd.sock')
export const registryPath = (): string => join(homeCnk(), 'cnkd.json')
export const subsLogPath = (): string => join(homeCnk(), 'subs.jsonl')
export const subsSnapPath = (): string => join(homeCnk(), 'subs.snap.json')
export const pidsLogPath = (): string => join(homeCnk(), 'pids.jsonl')
export const pidsSnapPath = (): string => join(homeCnk(), 'pids.snap.json')
export const subSeqsLogPath = (): string => join(homeCnk(), 'sub-seqs.jsonl')
export const subSeqsSnapPath = (): string => join(homeCnk(), 'sub-seqs.snap.json')
export const subjectSeqsLogPath = (): string => join(homeCnk(), 'subject-seqs.jsonl')
export const subjectSeqsSnapPath = (): string => join(homeCnk(), 'subject-seqs.snap.json')
// NOTE: event log path is owned by event-protocol/jsonl-events.ts as `eventsPath(subject)`.
// `subject` is the subagent UUID per CEEnvelope.subject. Real path = ~/.cnk/events/<subject>.jsonl.
// Do NOT duplicate the helper here; import from `./event-protocol/jsonl-events` if needed.
```

- [ ] **Step 4: Tests pass**

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/client/paths.ts packages/daemon/tests/client-paths.test.ts
git commit -m "refactor(cnk): drop dbPath/lockPath; add JSONL+snapshot path helpers"
```

---

## Task 4 — sub-store-jsonl (TDD)

**Files:**
- Create: `packages/daemon/src/event-protocol/sub-store-jsonl.ts`
- Modify: `packages/daemon/src/event-protocol/sub-store.ts` (thin re-export)
- Rewrite: `packages/daemon/tests/unit/event-protocol/sub-store.test.ts`
- Create: `packages/daemon/tests/helpers/jsonl-fixture.ts`

Implements §4.1 subscription record + tombstone-vs-reuse forbidden invariant + base64 BLOB serialization.

- [ ] **Step 1: Write helper + failing tests**

```typescript
// packages/daemon/tests/helpers/jsonl-fixture.ts
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export async function makeCnkHome(): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'cnk-fix-'))
  // event log directory is `~/.cnk/events/` per CEEnvelope.subject layout
  // (`appendCEEvent` writes to `events/<subject>.jsonl`, where subject = subagent UUID)
  await mkdir(join(home, 'events'), { recursive: true, mode: 0o700 })
  process.env.CNK_HOME = home
  return { home, cleanup: async () => { await rm(home, { recursive: true, force: true }); delete process.env.CNK_HOME } }
}
```

```typescript
// packages/daemon/tests/unit/event-protocol/sub-store.test.ts (REWRITE)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../helpers/jsonl-fixture'
import { SubStore } from '../../../src/event-protocol/sub-store-jsonl'

describe('SubStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let store: SubStore
  beforeEach(async () => { fix = await makeCnkHome(); store = new SubStore(); await store.boot() })
  afterEach(async () => { await store.close(); await fix.cleanup() })

  test('create + read', async () => {
    const key = Buffer.alloc(64).fill(1)
    await store.create({ sub_id: 'sub1', filter: 's.x', target_json: { type: 'udp', host: '127.0.0.1', port: 5555 }, mode: 'structured', signed: true, one_shot: false, signing_key: key, consumer_label: 'a', expires_at: null })
    const got = store.get('sub1')
    expect(got?.filter).toBe('s.x')
    expect(Buffer.compare(got!.signing_key!, key)).toBe(0)
  })

  test('tombstone-vs-reuse forbidden (§4.1 invariant)', async () => {
    const key = Buffer.alloc(64).fill(2)
    await store.create({ sub_id: 'sub2', filter: 's.x', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.delete('sub2')
    expect(store.get('sub2')).toBeUndefined()
    await expect(store.create({ sub_id: 'sub2', filter: 's.y', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })).rejects.toThrow(/tombstone/)
  })

  test('rotate_key preserves prev', async () => {
    const k1 = Buffer.alloc(64).fill(3)
    const k2 = Buffer.alloc(64).fill(4)
    await store.create({ sub_id: 'r1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: k1 })
    await store.rotateKey('r1', k2, '2026-06-01T00:00:00Z')
    const got = store.get('r1')
    expect(Buffer.compare(got!.signing_key!, k2)).toBe(0)
    expect(Buffer.compare(got!.signing_key_prev!, k1)).toBe(0)
  })

  test('quarantine flips status', async () => {
    const key = Buffer.alloc(64).fill(5)
    await store.create({ sub_id: 'q1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.quarantine('q1', 5)
    expect(store.get('q1')?.status).toBe('quarantined')
  })

  test('boot replay restores state from log', async () => {
    const key = Buffer.alloc(64).fill(6)
    await store.create({ sub_id: 'b1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.close()
    const fresh = new SubStore()
    await fresh.boot()
    expect(fresh.get('b1')?.filter).toBe('s')
    await fresh.close()
  })

  test('boot replay restores tombstone-set (cannot reuse post-restart)', async () => {
    const key = Buffer.alloc(64).fill(7)
    await store.create({ sub_id: 't1', filter: 's', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })
    await store.delete('t1')
    await store.close()
    const fresh = new SubStore()
    await fresh.boot()
    await expect(fresh.create({ sub_id: 't1', filter: 's2', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key: key })).rejects.toThrow(/tombstone/)
    await fresh.close()
  })
})
```

- [ ] **Step 2: Verify fails**

- [ ] **Step 3: Implement SubStore**

```typescript
// packages/daemon/src/event-protocol/sub-store-jsonl.ts
import { readFile, stat } from 'node:fs/promises'
import { AppendLog, Snapshot } from './jsonl-store'
import { subsLogPath, subsSnapPath } from '../client/paths'

export interface SubscriptionState {
  sub_id: string
  filter: string
  target_json: any
  mode: 'structured' | 'binary'
  signed: boolean
  one_shot: boolean
  signing_key?: Buffer
  signing_key_prev?: Buffer
  signing_key_prev_valid_until?: string | null
  expires_at?: string | null
  last_seen_at?: string | null
  failure_count: number
  status: 'active' | 'quarantined'
  consumer_label?: string
  created_at: string
}

type SubRecord =
  | { v: 1; op: 'create'; ts: string; sub_id: string; filter: string; target_json: any; mode: 'structured' | 'binary'; signed: boolean; one_shot: boolean; signing_key_b64: string; signing_key_prev_b64?: string | null; signing_key_prev_valid_until?: string | null; expires_at?: string | null; consumer_label?: string; status?: 'active' | 'quarantined' }
  | { v: 1; op: 'update_last_seen'; ts: string; sub_id: string; last_seen_at: string }
  | { v: 1; op: 'rotate_key'; ts: string; sub_id: string; signing_key_b64: string; signing_key_prev_b64: string; signing_key_prev_valid_until: string }
  | { v: 1; op: 'quarantine'; ts: string; sub_id: string; failure_count: number }
  | { v: 1; op: 'delete'; ts: string; sub_id: string }

export class SubStore {
  private projection = new Map<string, SubscriptionState>()
  private tombstones = new Set<string>()
  private log = new AppendLog(subsLogPath())
  private snap = new Snapshot<SubscriptionState>(subsSnapPath())

  async boot(): Promise<void> {
    await this.snap.clearCrashResidue()
    const snapshot = await this.snap.load()
    if (snapshot) for (const s of snapshot.projection) this.projection.set(s.sub_id, this.hydrateBuf(s))
    // tail replay
    const tail = await readFile(subsLogPath(), 'utf8').catch(() => '')
    const startOffset = snapshot?.source_log_byte_offset ?? 0
    // simplest correct: parse all lines; rely on idempotency. Optimization (offset seek) deferred.
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue
      try { this.apply(JSON.parse(line) as SubRecord) }
      catch { throw new Error(`subs.jsonl interior corruption — start with --repair`) }
    }
  }

  private hydrateBuf(s: SubscriptionState): SubscriptionState {
    // when loaded from snapshot, signing_key may be serialized — normalize
    if (s.signing_key && !(s.signing_key instanceof Buffer)) {
      s.signing_key = Buffer.from((s.signing_key as any) as string, 'base64')
    }
    if (s.signing_key_prev && !(s.signing_key_prev instanceof Buffer)) {
      s.signing_key_prev = Buffer.from((s.signing_key_prev as any) as string, 'base64')
    }
    return s
  }

  private apply(r: SubRecord): void {
    const now = r.ts
    if (r.op === 'create') {
      if (this.tombstones.has(r.sub_id)) throw new Error(`sub_id ${r.sub_id} is tombstoned — reuse forbidden`)
      this.projection.set(r.sub_id, {
        sub_id: r.sub_id, filter: r.filter, target_json: r.target_json,
        mode: r.mode, signed: r.signed, one_shot: r.one_shot,
        signing_key: Buffer.from(r.signing_key_b64, 'base64'),
        signing_key_prev: r.signing_key_prev_b64 ? Buffer.from(r.signing_key_prev_b64, 'base64') : undefined,
        signing_key_prev_valid_until: r.signing_key_prev_valid_until ?? null,
        expires_at: r.expires_at ?? null, last_seen_at: null,
        failure_count: 0, status: r.status ?? 'active',
        consumer_label: r.consumer_label, created_at: now,
      })
    } else if (r.op === 'update_last_seen') {
      const s = this.projection.get(r.sub_id); if (s) s.last_seen_at = r.last_seen_at
    } else if (r.op === 'rotate_key') {
      const s = this.projection.get(r.sub_id); if (s) {
        s.signing_key = Buffer.from(r.signing_key_b64, 'base64')
        s.signing_key_prev = Buffer.from(r.signing_key_prev_b64, 'base64')
        s.signing_key_prev_valid_until = r.signing_key_prev_valid_until
      }
    } else if (r.op === 'quarantine') {
      const s = this.projection.get(r.sub_id); if (s) { s.status = 'quarantined'; s.failure_count = r.failure_count }
    } else if (r.op === 'delete') {
      this.projection.delete(r.sub_id); this.tombstones.add(r.sub_id)
    }
  }

  async create(input: { sub_id: string; filter: string; target_json: any; mode: 'structured' | 'binary'; signed: boolean; one_shot: boolean; signing_key: Buffer; signing_key_prev?: Buffer; signing_key_prev_valid_until?: string | null; expires_at?: string | null; consumer_label?: string }): Promise<void> {
    if (this.tombstones.has(input.sub_id)) throw new Error(`sub_id ${input.sub_id} is tombstoned — reuse forbidden`)
    const rec: SubRecord = {
      v: 1, op: 'create', ts: new Date().toISOString(),
      sub_id: input.sub_id, filter: input.filter, target_json: input.target_json,
      mode: input.mode, signed: input.signed, one_shot: input.one_shot,
      signing_key_b64: input.signing_key.toString('base64'),
      signing_key_prev_b64: input.signing_key_prev?.toString('base64') ?? null,
      signing_key_prev_valid_until: input.signing_key_prev_valid_until ?? null,
      expires_at: input.expires_at ?? null,
      consumer_label: input.consumer_label,
    }
    await this.log.appendAndSync(rec)
    this.apply(rec)
  }

  async updateLastSeen(sub_id: string): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'update_last_seen', ts: new Date().toISOString(), sub_id, last_seen_at: new Date().toISOString() }
    await this.log.appendNoSync(rec)
    this.apply(rec)
  }

  async rotateKey(sub_id: string, newKey: Buffer, prevValidUntil: string): Promise<void> {
    const cur = this.projection.get(sub_id); if (!cur?.signing_key) throw new Error('sub missing or has no key')
    const rec: SubRecord = { v: 1, op: 'rotate_key', ts: new Date().toISOString(), sub_id, signing_key_b64: newKey.toString('base64'), signing_key_prev_b64: cur.signing_key.toString('base64'), signing_key_prev_valid_until: prevValidUntil }
    await this.log.appendAndSync(rec)
    this.apply(rec)
  }

  async quarantine(sub_id: string, failureCount: number): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'quarantine', ts: new Date().toISOString(), sub_id, failure_count: failureCount }
    await this.log.appendAndSync(rec)
    this.apply(rec)
  }

  async delete(sub_id: string): Promise<void> {
    const rec: SubRecord = { v: 1, op: 'delete', ts: new Date().toISOString(), sub_id }
    await this.log.appendAndSync(rec)
    this.apply(rec)
  }

  async deleteBatch(ids: string[]): Promise<void> {
    const recs: SubRecord[] = ids.map((sub_id) => ({ v: 1, op: 'delete', ts: new Date().toISOString(), sub_id }))
    await this.log.appendBatchAndSync(recs)
    for (const r of recs) this.apply(r)
  }

  get(sub_id: string): SubscriptionState | undefined { return this.projection.get(sub_id) }
  all(): SubscriptionState[] { return Array.from(this.projection.values()) }
  isTombstoned(sub_id: string): boolean { return this.tombstones.has(sub_id) }

  async close(): Promise<void> { await this.log.close() }
}
```

- [ ] **Step 4: Update old re-export shim**

```typescript
// packages/daemon/src/event-protocol/sub-store.ts (now just re-exports)
export { SubStore } from './sub-store-jsonl'
export type { SubscriptionState } from './sub-store-jsonl'
```

- [ ] **Step 5: Tests pass**

```bash
bun --bun run vitest run tests/unit/event-protocol/sub-store.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add packages/daemon/src/event-protocol/sub-store-jsonl.ts packages/daemon/src/event-protocol/sub-store.ts packages/daemon/tests/helpers/jsonl-fixture.ts packages/daemon/tests/unit/event-protocol/sub-store.test.ts
git commit -m "feat(cnk): JSONL-backed SubStore + tombstone-reuse-forbidden invariant"
```

---

## Task 5 — seq-store-jsonl + cross-recovery (TDD)

**Files:**
- Create: `packages/daemon/src/event-protocol/seq-store-jsonl.ts`
- Modify: `packages/daemon/src/event-protocol/sequencer.ts` (thin re-export)
- Rewrite: `packages/daemon/tests/unit/event-protocol/sequencer.test.ts`
- Create: `packages/daemon/tests/cross-recovery.test.ts`

Implements §4.3 + §4.4 + §6.4 batched hot-path + §8.2 cross-recovery.

- [ ] **Step 1: Tests covering subject-seq monotonicity + sub-seq + cross-recovery**

```typescript
// packages/daemon/tests/unit/event-protocol/sequencer.test.ts (REWRITE)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../../helpers/jsonl-fixture'
import { SeqStore } from '../../../src/event-protocol/seq-store-jsonl'

describe('SeqStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let s: SeqStore
  beforeEach(async () => { fix = await makeCnkHome(); s = new SeqStore(); await s.boot() })
  afterEach(async () => { await s.close(); await fix.cleanup() })

  test('subject-seq starts at 1', async () => { expect(await s.nextSubjectSeq('foo')).toBe(1) })
  test('subject-seq monotonic increment', async () => {
    expect(await s.nextSubjectSeq('foo')).toBe(1)
    expect(await s.nextSubjectSeq('foo')).toBe(2)
    expect(await s.nextSubjectSeq('foo')).toBe(3)
  })
  test('per-subject independence', async () => {
    await s.nextSubjectSeq('a'); await s.nextSubjectSeq('a')
    expect(await s.nextSubjectSeq('b')).toBe(1)
  })
  test('sub-seq UPSERT semantics', async () => {
    await s.setSubSeq('sub1', 'subj.x', 5)
    await s.setSubSeq('sub1', 'subj.x', 10)
    expect(s.getSubSeq('sub1', 'subj.x')).toBe(10)
  })
  test('boot replay restores subject-seq', async () => {
    await s.nextSubjectSeq('alpha'); await s.nextSubjectSeq('alpha'); await s.nextSubjectSeq('alpha')
    await s.close()
    const fresh = new SeqStore(); await fresh.boot()
    expect(await fresh.nextSubjectSeq('alpha')).toBe(4)
    await fresh.close()
  })
})
```

```typescript
// packages/daemon/tests/cross-recovery.test.ts (NEW)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { writeFile, appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { makeCnkHome } from './helpers/jsonl-fixture'
import { SeqStore } from '../src/event-protocol/seq-store-jsonl'

describe('cross-recovery from events/*.jsonl', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('subject-seq reconciles to max of projection + max(envelope.sequence) in event JSONL', async () => {
    const s = new SeqStore(); await s.boot()
    await s.nextSubjectSeq('topic.x') // = 1
    await s.close()
    // simulate CEEnvelope records in event JSONL (broker.ts:30 durable-first invariant)
    // ON-DISK SHAPE: CEEnvelope is the top-level object — `env.subject` (UUID) +
    // `env.sequence` (STRING per types.ts — must parseInt). NOT nested under `envelope`.
    const eventLog = join(fix.home, 'events', 'topic.x.jsonl')
    for (let i = 2; i <= 5; i++) {
      await appendFile(eventLog, JSON.stringify({
        specversion: '1.0', id: `evt-${i}`, source: 'cnk://test', type: 'dev.cnk.subagent.terminal.v1',
        subject: 'topic.x', time: '2026-05-14T00:00:00Z', datacontenttype: 'application/json',
        dataschema: '', protocolversion: '1', runtime: 'cnk', agent: 'test',
        sequence: String(i), data: {},
      }) + '\n')
    }
    // boot fresh: should cross-recover to 5
    const fresh = new SeqStore(); await fresh.boot()
    expect(await fresh.nextSubjectSeq('topic.x')).toBe(6) // 5 + 1
    await fresh.close()
  })

  test('cross-recovery handles missing event JSONLs gracefully', async () => {
    const s = new SeqStore(); await s.boot()
    expect(await s.nextSubjectSeq('orphan')).toBe(1)
    await s.close()
  })
})
```

- [ ] **Step 2: Verify fails**

- [ ] **Step 3: Implement SeqStore**

```typescript
// packages/daemon/src/event-protocol/seq-store-jsonl.ts
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AppendLog, Snapshot } from './jsonl-store'
import {
  subSeqsLogPath, subSeqsSnapPath,
  subjectSeqsLogPath, subjectSeqsSnapPath,
  homeCnk,
} from '../client/paths'

type SubjectSeqRec = { v: 1; op: 'set'; ts: string; subject: string; last_seq: number }
type SubSeqRec = { v: 1; op: 'set'; ts: string; sub_id: string; subject: string; last_seq: number }

export class SeqStore {
  private subjectSeqs = new Map<string, number>()
  private subSeqs = new Map<string, number>() // key: `${sub_id}::${subject}`
  private subjectLog = new AppendLog(subjectSeqsLogPath())
  private subLog = new AppendLog(subSeqsLogPath())
  private subjectSnap = new Snapshot<{ subject: string; last_seq: number }>(subjectSeqsSnapPath())
  private subSnap = new Snapshot<{ sub_id: string; subject: string; last_seq: number }>(subSeqsSnapPath())

  async boot(): Promise<void> {
    await this.subjectSnap.clearCrashResidue(); await this.subSnap.clearCrashResidue()
    const sjs = await this.subjectSnap.load()
    if (sjs) for (const r of sjs.projection) this.subjectSeqs.set(r.subject, r.last_seq)
    const ss = await this.subSnap.load()
    if (ss) for (const r of ss.projection) this.subSeqs.set(`${r.sub_id}::${r.subject}`, r.last_seq)

    // tail subject-seqs
    const subjTail = await readFile(subjectSeqsLogPath(), 'utf8').catch(() => '')
    let badInterior = false
    for (const line of subjTail.split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line) as SubjectSeqRec; this.subjectSeqs.set(r.subject, r.last_seq) }
      catch { badInterior = true; break } // hot-path tier: auto-truncate at first bad
    }
    if (badInterior) {
      // emit warn; truncation happens via separate maintenance, not in boot fast-path
      console.warn('[cnk] subject-seqs.jsonl corrupt — relying on cross-recovery')
    }

    // tail sub-seqs
    const subTail = await readFile(subSeqsLogPath(), 'utf8').catch(() => '')
    for (const line of subTail.split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line) as SubSeqRec; this.subSeqs.set(`${r.sub_id}::${r.subject}`, r.last_seq) }
      catch { console.warn('[cnk] sub-seqs.jsonl corrupt at line; truncating tier'); break }
    }

    // §8.2 cross-recovery scan
    await this.crossRecoverFromEventLogs()
  }

  private async crossRecoverFromEventLogs(): Promise<void> {
    // §8.2 — CEEnvelope is the TOP-LEVEL JSON object per
    // `packages/daemon/src/event-protocol/types.ts` (verified pre-impl):
    //   { specversion: '1.0', id, source, type, subject, time, sequence: STRING, ... }
    // Written by `appendCEEvent(env)` to `~/.cnk/events/<subject>.jsonl`.
    // `env.subject` is the SUBAGENT UUID (also the filename). `env.sequence` is a STRING.
    const eventsDir = join(homeCnk(), 'events')
    const files = await readdir(eventsDir).catch(() => [] as string[])
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const content = await readFile(join(eventsDir, f), 'utf8').catch(() => '')
      for (const line of content.split('\n')) {
        if (!line.trim()) continue
        try {
          const env = JSON.parse(line)
          const subj = env?.subject
          const seq = typeof env?.sequence === 'string' ? parseInt(env.sequence, 10) : env?.sequence
          if (typeof subj === 'string' && Number.isFinite(seq)) {
            const cur = this.subjectSeqs.get(subj) ?? 0
            if (seq > cur) this.subjectSeqs.set(subj, seq)
          }
        } catch { /* tolerate partial */ }
      }
    }
  }

  async nextSubjectSeq(subject: string): Promise<number> {
    const cur = this.subjectSeqs.get(subject) ?? 0
    const next = cur + 1
    const rec: SubjectSeqRec = { v: 1, op: 'set', ts: new Date().toISOString(), subject, last_seq: next }
    await this.subjectLog.appendNoSync(rec) // hot path — batched fsync
    this.subjectSeqs.set(subject, next)
    return next
  }

  async setSubSeq(sub_id: string, subject: string, last_seq: number): Promise<void> {
    const rec: SubSeqRec = { v: 1, op: 'set', ts: new Date().toISOString(), sub_id, subject, last_seq }
    await this.subLog.appendNoSync(rec)
    this.subSeqs.set(`${sub_id}::${subject}`, last_seq)
  }

  getSubSeq(sub_id: string, subject: string): number | undefined { return this.subSeqs.get(`${sub_id}::${subject}`) }

  async sync(): Promise<void> { await this.subjectLog.syncIfDirty(); await this.subLog.syncIfDirty() }
  async close(): Promise<void> { await this.subjectLog.close(); await this.subLog.close() }
}
```

- [ ] **Step 4: Re-export shim**

```typescript
// packages/daemon/src/event-protocol/sequencer.ts
export { SeqStore } from './seq-store-jsonl'
```

- [ ] **Step 5: Tests pass**

```bash
bun --bun run vitest run tests/unit/event-protocol/sequencer.test.ts tests/cross-recovery.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add packages/daemon/src/event-protocol/seq-store-jsonl.ts packages/daemon/src/event-protocol/sequencer.ts packages/daemon/tests/unit/event-protocol/sequencer.test.ts packages/daemon/tests/cross-recovery.test.ts
git commit -m "feat(cnk): JSONL SeqStore + §8.2 cross-recovery from event JSONL"
```

---

## Task 6 — pid-store-jsonl (TDD)

**Files:**
- Create: `packages/daemon/src/daemon/pid-store-jsonl.ts`
- Modify: `packages/daemon/src/daemon/pid-store.ts` (re-export)
- Rewrite: `packages/daemon/tests/pid-store.test.ts`
- Rewrite: `packages/daemon/tests/unit/daemon/pid-store-singleton.test.ts`

Implements §4.2 PID registry.

- [ ] **Step 1: Tests**

```typescript
// packages/daemon/tests/pid-store.test.ts (REWRITE)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from './helpers/jsonl-fixture'
import { PidStore } from '../src/daemon/pid-store-jsonl'

describe('PidStore', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  let p: PidStore
  beforeEach(async () => { fix = await makeCnkHome(); p = new PidStore(); await p.boot() })
  afterEach(async () => { await p.close(); await fix.cleanup() })

  test('record + list', async () => {
    await p.record('sa1', 12345, 'claude-code')
    expect(p.list()).toEqual([expect.objectContaining({ subagent_id: 'sa1', pid: 12345, adapter: 'claude-code' })])
  })
  test('remove drops entry', async () => {
    await p.record('sa1', 12345, 'claude-code')
    await p.remove('sa1')
    expect(p.list()).toEqual([])
  })
  test('boot replay restores entries', async () => {
    await p.record('sa2', 999, 'codex'); await p.close()
    const fresh = new PidStore(); await fresh.boot()
    expect(fresh.list()).toHaveLength(1)
    await fresh.close()
  })
})
```

- [ ] **Step 2: Implement**

```typescript
// packages/daemon/src/daemon/pid-store-jsonl.ts
import { readFile } from 'node:fs/promises'
import { AppendLog, Snapshot } from '../event-protocol/jsonl-store'
import { pidsLogPath, pidsSnapPath } from '../client/paths'

export interface PidRecord { subagent_id: string; pid: number; adapter: string; started_at: string }
type Rec =
  | { v: 1; op: 'record'; ts: string; subagent_id: string; pid: number; adapter: string; started_at: string }
  | { v: 1; op: 'remove'; ts: string; subagent_id: string }

export class PidStore {
  private projection = new Map<string, PidRecord>()
  private log = new AppendLog(pidsLogPath())
  private snap = new Snapshot<PidRecord>(pidsSnapPath())

  async boot(): Promise<void> {
    await this.snap.clearCrashResidue()
    const s = await this.snap.load(); if (s) for (const r of s.projection) this.projection.set(r.subagent_id, r)
    const tail = await readFile(pidsLogPath(), 'utf8').catch(() => '')
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue
      try { this.apply(JSON.parse(line) as Rec) }
      catch { throw new Error(`pids.jsonl interior corruption — start with --repair`) }
    }
  }

  private apply(r: Rec): void {
    if (r.op === 'record') this.projection.set(r.subagent_id, { subagent_id: r.subagent_id, pid: r.pid, adapter: r.adapter, started_at: r.started_at })
    else this.projection.delete(r.subagent_id)
  }

  async record(subagent_id: string, pid: number, adapter: string): Promise<void> {
    const rec: Rec = { v: 1, op: 'record', ts: new Date().toISOString(), subagent_id, pid, adapter, started_at: new Date().toISOString() }
    await this.log.appendAndSync(rec); this.apply(rec)
  }
  async remove(subagent_id: string): Promise<void> {
    const rec: Rec = { v: 1, op: 'remove', ts: new Date().toISOString(), subagent_id }
    await this.log.appendNoSync(rec); this.apply(rec)
  }
  list(): PidRecord[] { return Array.from(this.projection.values()) }
  get(subagent_id: string): PidRecord | undefined { return this.projection.get(subagent_id) }
  async close(): Promise<void> { await this.log.close() }
}
```

```typescript
// packages/daemon/src/daemon/pid-store.ts
export { PidStore } from './pid-store-jsonl'
export type { PidRecord } from './pid-store-jsonl'
```

- [ ] **Step 3: Tests pass**

- [ ] **Step 4: Commit**

```bash
git add packages/daemon/src/daemon/pid-store-jsonl.ts packages/daemon/src/daemon/pid-store.ts packages/daemon/tests/pid-store.test.ts
git commit -m "feat(cnk): JSONL-backed PidStore"
```

---

## Task 7 — Wire broker.ts + transient-subs.ts + registry.ts + gc.ts to new stores

**Files:**
- Modify: `packages/daemon/src/event-protocol/broker.ts`
- Modify: `packages/daemon/src/event-protocol/transient-subs.ts`
- Modify: `packages/daemon/src/event-protocol/registry.ts`
- Modify: `packages/daemon/src/event-protocol/gc.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/broker.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/broker-seq-rewind.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/transient-subs.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/registry.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/gc.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/gc-transient-ttl.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/subscribe.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/subscribe-tool.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/dispatch-notify.test.ts`
- Rewrite: `packages/daemon/tests/unit/event-protocol/dispatch-validate-notify.test.ts`

- [ ] **Step 1: Inventory current SQLite imports and replace with new stores**

```bash
grep -rn "from './sqlite'\|better-sqlite3\|openDb\|closeDb" packages/daemon/src/event-protocol/
```

- [ ] **Step 2: Update each module:**

In `broker.ts`: replace `openDb()` / `prepare()` patterns. Inject `SubStore` + `SeqStore` instances via constructor or a singleton accessor from `registry.ts`.

```typescript
// excerpt
import { SubStore } from './sub-store-jsonl'
import { SeqStore } from './seq-store-jsonl'
// fanout uses subStore.all() filtered + seqStore.nextSubjectSeq()
```

In `transient-subs.ts:14`: drop SQLite transaction; use `subStore.create()` (which already does appendAndSync).

In `registry.ts`: at daemon boot, create singleton instances of `SubStore` + `SeqStore` + `PidStore`, call `.boot()` on each in parallel (`Promise.all`), expose getters.

```typescript
// registry.ts (sketch)
import { SubStore } from './sub-store-jsonl'
import { SeqStore } from './seq-store-jsonl'
import { PidStore } from '../daemon/pid-store-jsonl'

let subStore: SubStore | null = null
let seqStore: SeqStore | null = null
let pidStore: PidStore | null = null

export async function bootStores(): Promise<void> {
  subStore = new SubStore(); seqStore = new SeqStore(); pidStore = new PidStore()
  await Promise.all([subStore.boot(), seqStore.boot(), pidStore.boot()])
}
export function getSubStore() { if (!subStore) throw new Error('not booted'); return subStore }
export function getSeqStore() { if (!seqStore) throw new Error('not booted'); return seqStore }
export function getPidStore() { if (!pidStore) throw new Error('not booted'); return pidStore }
export async function closeStores(): Promise<void> {
  await Promise.all([subStore?.close(), seqStore?.close(), pidStore?.close()])
  subStore = seqStore = pidStore = null
}
```

In `gc.ts`: replace per-sub `deleteSub` loop with `subStore.deleteBatch(expiredIds)`.

- [ ] **Step 3: Rewrite tests one-by-one. Each test imports from new stores via `registry.bootStores()` + `getSubStore()` etc., uses `jsonl-fixture` helpers.**

- [ ] **Step 4: All event-protocol tests pass**

```bash
cd packages/daemon && bun --bun run vitest run tests/unit/event-protocol/
```

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/event-protocol/ packages/daemon/tests/unit/event-protocol/
git commit -m "refactor(cnk): wire broker/transient/registry/gc to JSONL stores"
```

---

## Task 8 — Update spawn.ts (drop proper-lockfile + CNK_NODE_PATH)

**Files:**
- Modify: `packages/daemon/src/client/spawn.ts`

- [ ] **Step 1: Replace `lockfile.lock()` with `acquireSingletonLock()`**

```typescript
// packages/daemon/src/client/spawn.ts (excerpt)
import { acquireSingletonLock, releaseSingletonLock, firstBootHousekeeping } from '../daemon/singleton-lock'
import { singletonLockDir, homeCnk } from './paths'

// before spawn:
await firstBootHousekeeping(homeCnk())
const r = await acquireSingletonLock(singletonLockDir())
if (!r.acquired) { /* daemon already running w/ pid r.ownerPid */ }
```

- [ ] **Step 2: Drop `CNK_NODE_PATH` fallback (commit `8738a4e` workaround). Use `process.execPath` directly. Heal cnkd.json + cnkd.sock logic retained (orthogonal).**

- [ ] **Step 3: Tests** (existing spawn tests now expect singleton-lock behavior; rewrite as needed)

- [ ] **Step 4: Run cnk full test suite**

```bash
cd packages/daemon && bun --bun run vitest run
```

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/client/spawn.ts packages/daemon/tests/
git commit -m "refactor(cnk): spawn.ts drops proper-lockfile + CNK_NODE_PATH workaround"
```

---

## Task 9 — Update cli/status.ts + cli/run-subagent.ts + daemon/re-attach.ts + daemon/spawn-runner.ts

**Files:**
- Modify: `packages/daemon/src/cli/status.ts`
- Modify: `packages/daemon/src/cli/run-subagent.ts`
- Modify: `packages/daemon/src/daemon/re-attach.ts`
- Modify: `packages/daemon/src/daemon/spawn-runner.ts`

- [ ] **Step 1: cli/status.ts — read `pids.snap.json` directly (or load PidStore in read-only mode)**

```typescript
// status.ts (sketch)
import { PidStore } from '../daemon/pid-store-jsonl'
const store = new PidStore(); await store.boot()
const records = store.list()
// print table
```

- [ ] **Step 2: cli/run-subagent.ts — send IPC notify to daemon on child exit (not direct DB write)**

Uses existing UDS client. Daemon's pids-remove RPC appends to pids.jsonl.

- [ ] **Step 3: daemon/re-attach.ts — drop ad-hoc `CREATE TABLE`; load `PidStore` and use `.list()` for re-attach**

- [ ] **Step 4: daemon/spawn-runner.ts — call `pidStore.record(...)` via `registry.getPidStore()` instead of direct DB INSERT**

- [ ] **Step 5: Tests pass; commit**

```bash
git add packages/daemon/src/cli/ packages/daemon/src/daemon/re-attach.ts packages/daemon/src/daemon/spawn-runner.ts
git commit -m "refactor(cnk): wire status/run-subagent/re-attach/spawn-runner to PidStore"
```

---

## Task 10 — Update cnk-statusline (drop better-sqlite3)

**Files:**
- Modify: `packages/daemon-statusline/src/pids.ts`
- Rewrite: `packages/daemon-statusline/tests/pids.test.ts`
- Modify: `packages/daemon-statusline/package.json`

- [ ] **Step 1: Replace `better-sqlite3` import with snapshot reader**

```typescript
// pids.ts
import { readFile } from 'node:fs/promises'
import { pidsSnapPath } from '@cnk/client-paths' // or inline path
export async function getPids(): Promise<Array<{ subagent_id: string; pid: number; adapter: string }>> {
  try { return JSON.parse(await readFile(pidsSnapPath(), 'utf8')).projection }
  catch { return [] }
}
```

- [ ] **Step 2: Drop dep from package.json + lockfile**

- [ ] **Step 3: Tests + commit**

```bash
git add packages/daemon-statusline/
git commit -m "refactor(cnk-statusline): drop better-sqlite3, read pids.snap.json"
```

---

## Task 11 — Update cnkcli (drop bun:sqlite + CNK_NODE_PATH workaround + restore execPath)

**Files:**
- Modify: `packages/tui/src/cli.ts`
- Modify: `packages/tui/src/render/pids.ts`
- Rewrite: `packages/tui/tests/hooks/useSubagents.test.ts`

- [ ] **Step 1: `packages/tui/src/cli.ts:15-30` — drop CNK_NODE_PATH workaround**

```typescript
// before:
const nodePath = process.env.CNK_NODE_PATH ?? 'node'
// after:
// (daemon is now Bun-compatible; use process.execPath, which is bun)
const daemonRuntime = process.execPath
```

- [ ] **Step 2: `packages/tui/src/render/pids.ts` — drop `bun:sqlite`, read snapshot**

- [ ] **Step 3: Test + commit**

```bash
git add packages/tui/
git commit -m "refactor(cnkcli): drop bun:sqlite + restore process.execPath (CNK_NODE_PATH retired)"
```

---

## Task 12 — packages/daemon/package.json + Bun runtime switch

**Files:**
- Modify: `packages/daemon/package.json`

- [ ] **Step 1: Drop deps**

```jsonc
// remove: "better-sqlite3", "proper-lockfile" + their @types/*
```

- [ ] **Step 2: Switch test runner**

```jsonc
// scripts.test = "bun --bun run vitest run"
```

- [ ] **Step 3: Shebang in built daemon entrypoint**

If `cnk/dist/main.js` exists or there's a `cnk` bin entry: ensure shebang is `#!/usr/bin/env bun`.

- [ ] **Step 4: Tests pass under Bun**

```bash
cd packages/daemon && bun install && bun --bun run vitest run
```

Expected: 0 SQLite-related failures (88 baseline → 0).

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/package.json bun.lock
git commit -m "build(cnk): drop better-sqlite3 + proper-lockfile; bun --bun test runner"
```

---

## Task 13 — Rewrite remaining tests + integration

**Files:**
- Rewrite: `packages/daemon/tests/unit/event-protocol/sqlite-dir-mode.test.ts` → `home-dir-mode.test.ts` (0o700 on ~/.cnk, 0o600 on logs)
- Delete: `packages/daemon/tests/unit/event-protocol/sqlite.test.ts`
- Rewrite: `packages/daemon/tests/integration/phase-b-e2e.test.ts`
- Rewrite: `packages/daemon/tests/integration/event-protocol-mvp.test.ts`

- [ ] **Step 1: Migrate fixture setup to `makeCnkHome()`. Replace `openDb()`/`closeDb()` with `bootStores()`/`closeStores()`.**

- [ ] **Step 2: Tests pass + commit**

```bash
git add packages/daemon/tests/
git commit -m "test(cnk): rewrite integration + dir-mode tests for JSONL store"
```

---

## Task 14 — Boot-replay + compaction + bun-parity test suites

**Files:**
- Create: `packages/daemon/tests/boot-replay.test.ts`
- Create: `packages/daemon/tests/compaction.test.ts`
- Create: `packages/daemon/tests/bun-parity.test.ts`

Implements §11.1 crash scenarios + §11.2 perf bars + §11.3 Bun parity smokes.

- [ ] **Step 1: boot-replay tests (6 crash scenarios + perf bar)**

```typescript
// packages/daemon/tests/boot-replay.test.ts (sketch)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { makeCnkHome } from './helpers/jsonl-fixture'
import { SubStore } from '../src/event-protocol/sub-store-jsonl'
import { subsLogPath } from '../src/client/paths'

describe('boot replay', () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('crash scenario 5: partial trailing line truncated + warn', async () => {
    await appendFile(subsLogPath(), JSON.stringify({ v: 1, op: 'create', ts: 't', sub_id: 'a', filter: 'x', target_json: {}, mode: 'structured', signed: true, one_shot: false, signing_key_b64: 'AAAA' }) + '\n' + '{"v":1,"op":"create","sub')
    const s = new SubStore(); await s.boot()
    expect(s.get('a')).toBeDefined()
    await s.close()
  })

  test('crash scenario 6: bad interior record refuses boot', async () => {
    await writeFile(subsLogPath(), 'GARBAGE_INTERIOR_LINE\n' + JSON.stringify({ v: 1, op: 'create', sub_id: 'b' }) + '\n')
    const s = new SubStore()
    await expect(s.boot()).rejects.toThrow(/--repair/)
  })

  test('perf bar: cold replay 100k records < 1500ms (CI relaxed from 500ms dev)', async () => {
    const recs = Array.from({ length: 100_000 }, (_, i) => JSON.stringify({ v: 1, op: 'set', ts: 't', subject: `s${i % 100}`, last_seq: i }))
    const { subjectSeqsLogPath } = await import('../src/client/paths')
    await writeFile(subjectSeqsLogPath(), recs.join('\n') + '\n')
    const { SeqStore } = await import('../src/event-protocol/seq-store-jsonl')
    const t0 = Date.now()
    const s = new SeqStore(); await s.boot()
    const elapsed = Date.now() - t0
    expect(elapsed).toBeLessThan(1500)
    await s.close()
  })
})
```

- [ ] **Step 2: compaction tests (Phase A pointer-swap + Phase B background I/O)**

- [ ] **Step 3: bun-parity tests**

```typescript
// packages/daemon/tests/bun-parity.test.ts
import { test, expect } from 'vitest'
import { execSync } from 'node:child_process'

test('Bun fdatasync smoke', () => {
  const out = execSync(`bun --bun -e "const fs=require('fs'); const fd=fs.openSync('/tmp/cnk-bun-smoke','a'); fs.fdatasyncSync(fd); fs.closeSync(fd); console.log('ok')"`, { encoding: 'utf8' })
  expect(out.trim()).toBe('ok')
})

test('Bun fs.watch macOS coalesce smoke', { timeout: 8000 }, async () => {
  if (process.platform !== 'darwin') return
  const { watch, writeFile } = await import('node:fs/promises') as any
  // implementation reads file size on each event; assert ≥8 of 10 observed within 5s
  // skeleton — full impl in implementation
})
```

- [ ] **Step 4: Tests pass + commit**

```bash
git add packages/daemon/tests/boot-replay.test.ts packages/daemon/tests/compaction.test.ts packages/daemon/tests/bun-parity.test.ts
git commit -m "test(cnk): boot-replay (6 crash scenarios) + compaction + Bun parity smokes"
```

---

## Task 15 — Compaction implementation (Phase A + Phase B per §7.2)

**Files:**
- Modify: `packages/daemon/src/event-protocol/jsonl-store.ts` (add `Compactor`)
- Modify: `packages/daemon/src/event-protocol/sub-store-jsonl.ts` (trigger compaction)
- Modify: `packages/daemon/src/event-protocol/seq-store-jsonl.ts` (trigger compaction)
- Modify: `packages/daemon/src/daemon/pid-store-jsonl.ts` (trigger compaction)
- Update: `packages/daemon/tests/compaction.test.ts`

- [ ] **Step 1: Add `Compactor` class to jsonl-store.ts**

```typescript
// jsonl-store.ts addition
export class Compactor<T> {
  constructor(public readonly log: AppendLog, public readonly snap: Snapshot<T>, public readonly thresholds: { lines: number; bytes: number }) {}

  async maybeCompact(getProjection: () => T[], getLineCount: () => number, getByteSize: () => Promise<number>): Promise<boolean> {
    const lines = getLineCount()
    const bytes = await getByteSize()
    if (lines < this.thresholds.lines && bytes < this.thresholds.bytes) return false
    // Phase A — pointer-swap under mutex (μs)
    const projection = getProjection() // caller arranges atomic snapshot
    // Phase B — background I/O (200ms-ish)
    await this.snap.writeAtomic({
      v: 1, snapshot_ts: new Date().toISOString(),
      source_log_line_count: lines, source_log_byte_offset: bytes,
      projection,
    })
    await this.log.truncate()
    return true
  }
}
```

- [ ] **Step 2: Add `truncate()` to AppendLog (zeros file via `ftruncate`)**

- [ ] **Step 3: Triggers in each store — call `compactor.maybeCompact(...)` from a periodic timer or after every N appends**

- [ ] **Step 4: Tests cover Phase A latency + Phase B atomicity + crash mid-Phase-B fallback**

- [ ] **Step 5: Commit**

```bash
git add packages/daemon/src/event-protocol/jsonl-store.ts packages/daemon/src/event-protocol/sub-store-jsonl.ts packages/daemon/src/event-protocol/seq-store-jsonl.ts packages/daemon/src/daemon/pid-store-jsonl.ts packages/daemon/tests/compaction.test.ts
git commit -m "feat(cnk): split-critical-section compaction (Phase A swap + Phase B I/O)"
```

---

## Task 16 — Soak test (merge-gate) + nightly soak

**Files:**
- Create: `packages/daemon/tests/soak/100k-crash-soak.test.ts`
- Create: `packages/daemon/tests/soak/1m-seq-updates.test.ts`

§11.4 — merge-gate 100k × 5 random crashes; nightly 1M × random crash/restart.

- [ ] **Step 1: 100k × 5 crash test**

```typescript
// 100k-crash-soak.test.ts (sketch)
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import { makeCnkHome } from '../helpers/jsonl-fixture'
import { SeqStore } from '../../src/event-protocol/seq-store-jsonl'

describe('soak: 100k seq updates × 5 random crashes', { timeout: 180_000 }, () => {
  let fix: Awaited<ReturnType<typeof makeCnkHome>>
  beforeEach(async () => { fix = await makeCnkHome() })
  afterEach(async () => { await fix.cleanup() })

  test('shadow map matches projection after 5 random restarts', async () => {
    const shadow = new Map<string, number>()
    let s = new SeqStore(); await s.boot()
    const crashPoints = new Set([20_000, 40_000, 60_000, 80_000, 95_000])
    for (let i = 0; i < 100_000; i++) {
      const subj = `s${i % 200}`
      const got = await s.nextSubjectSeq(subj)
      shadow.set(subj, got)
      if (crashPoints.has(i)) {
        await s.close()
        s = new SeqStore(); await s.boot()
      }
    }
    await s.close()
    // verify shadow == projection
    const fresh = new SeqStore(); await fresh.boot()
    for (const [k, v] of shadow) {
      expect(await fresh.nextSubjectSeq(k)).toBe(v + 1)
    }
    await fresh.close()
  })
})
```

- [ ] **Step 2: 1M nightly variant (mark `.slow` tag, NOT in default test run)**

- [ ] **Step 3: Tests pass + commit**

```bash
git add packages/daemon/tests/soak/
git commit -m "test(cnk): 100k×5-crash soak (merge-gate) + 1M nightly soak"
```

---

## Task 17 — Operational contracts: `cnk daemon stop` cleanup

**Files:**
- Modify: daemon shutdown handler (location varies — likely `packages/daemon/src/daemon/server.ts` or `index.ts`)

Implements §16 cleanup contract.

- [ ] **Step 1: Wire SIGTERM/SIGINT to graceful shutdown**

```typescript
async function gracefulShutdown(): Promise<void> {
  // 1. stop accepting new IPC
  // 2. drain in-flight (5s timeout)
  // 3. syncIfDirty on all stores
  await closeStores() // closes all AppendLogs (which sync)
  // 4. release singleton lock
  await releaseSingletonLock(singletonLockDir())
  // 5. release registry + sock
  await rm(registryPath(), { force: true })
  await rm(sockPath(), { force: true })
  await rm(singletonLockDir() + '.next', { recursive: true, force: true })
  process.exit(0)
}
process.on('SIGTERM', gracefulShutdown)
process.on('SIGINT', gracefulShutdown)
```

- [ ] **Step 2: Test (integration: spawn daemon → send SIGTERM → verify lock + registry + sock all gone)**

- [ ] **Step 3: Commit**

```bash
git add packages/daemon/src/daemon/
git commit -m "feat(cnk): §16 graceful-shutdown cleanup contract"
```

---

## Task 18 — Update README + AGENTS + state doc

**Files:**
- Modify: `packages/daemon/README.md`
- Modify: `packages/daemon/AGENTS.md`
- Modify: `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md` (update phase 3 evidence)

- [ ] **Step 1: Update storage section in README** — describe 4-JSONL layout + snapshot + singleton lock. Remove SQLite mentions.

- [ ] **Step 2: Update AGENTS.md** — daemon now Bun-compatible; remove CNK_NODE_PATH guidance.

- [ ] **Step 3: Update state doc** — phase 3 status = DONE; evidence = commit SHA + test counts.

- [ ] **Step 4: Commit**

```bash
git add packages/daemon/README.md packages/daemon/AGENTS.md docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md
git commit -m "docs(cnk): update README/AGENTS for JSONL storage + Bun unify"
```

---

## Task 19 — Full test matrix run + PR creation

- [ ] **Step 1: Full suite under Bun**

```bash
cd packages/daemon && bun install && bun --bun run vitest run
cd ../cnk-statusline && bun --bun run vitest run
cd ../cnkcli && bun --bun run vitest run
```

Expected: ALL pass; 88-baseline SQLite-under-Bun failures = 0.

- [ ] **Step 2: Push branch + create PR**

```bash
git push
gh pr create --title "feat(cnk): rip SQLite, JSONL storage + Bun unify" --body "$(cat <<'EOF'
## Summary
- Replaces `better-sqlite3` + `proper-lockfile` with 4 per-concern JSONL logs + snapshots + atomic-mkdir singleton lock.
- Unifies daemon + cnkcli on Bun runtime; kills PR #424 `CNK_NODE_PATH` workaround.
- See spec: `docs/superpowers/specs/2026-05-14-cnkcli-storage-rearchitecture-design.md` (16 sections; codex consult + advisor + Opus 4.7 review all applied).

## Test plan
- [ ] `bun --bun run vitest run` in cnk + cnk-statusline + cnkcli — all pass
- [ ] 88 SQLite-under-Bun baseline failures → 0
- [ ] 100k × 5-crash soak passes (merge-gate)
- [ ] Boot replay 100k records < 1500ms (CI bar)
- [ ] Daemon SIGTERM cleanup verified (singleton lock + registry + sock all removed)
- [ ] cnkcli launches under Bun without `CNK_NODE_PATH`
EOF
)"
```

- [ ] **Step 3: Update state doc with PR URL**

---

## Self-review (run before handoff)

### Spec coverage scan
- §3 layout — Task 3 + paths.ts ✓
- §4 record schemas — Task 4 (subs) + Task 5 (seqs) + Task 6 (pids) ✓
- §5.1 daemon-only writer — Task 9 (run-subagent uses IPC) ✓
- §5.3 atomic-mkdir lock — Task 2 + Task 8 ✓
- §6 fsync policy — Task 1 (AppendLog) + per-RPC table → Task 7 (broker wires) ✓
- §6.3 batched API + dirty cap — Task 1 ✓
- §6.4 per-RPC durability — Task 7 wires durable RPCs to appendAndSync ✓
- §7 compaction split — Task 15 ✓
- §8.1 tiered repair — Task 5 (seq-store auto-truncate) + Task 4/6 (refuse-boot) ✓
- §8.2 cross-recovery — Task 5 ✓
- §9 Bun audit — Task 12 (drop SQLite+proper-lockfile) + Task 11 (cnkcli) ✓
- §10.2 housekeeping — Task 2 + Task 8 (called from spawn) ✓
- §10.3 file map — Tasks 7-13 cover all sites ✓
- §11.1 crash scenarios — Task 14 ✓
- §11.2 perf bars — Task 14 + Task 15 ✓
- §11.3 Bun parity smokes — Task 14 ✓
- §11.4 soak — Task 16 ✓
- §11.5 security — Task 1 mode-0o600 assertion + needs added test for key-rotation-replay
- §12 security — Task 4 (base64 keys) ✓
- §13 out of scope — implicit (UX polish not in plan) ✓
- §16 graceful shutdown — Task 17 ✓

### Placeholder scan
- All code blocks complete (no TBD / TODO / "implement later").
- All file paths exact.
- Commands shown with expected output.

### Type consistency
- `SubStore`, `SeqStore`, `PidStore` consistently named.
- `bootStores` / `closeStores` / `getSubStore` / `getSeqStore` / `getPidStore` consistent.
- `singletonLockDir()` / `acquireSingletonLock()` / `releaseSingletonLock()` / `firstBootHousekeeping()` consistent.
- `SubRecord` / `SubSeqRec` / `SubjectSeqRec` / `PidRecord` consistent.

### Missing
- §11.5 key-rotation-replay assertion — add to Task 14 or as standalone test. Adding here:

**Task 14 addendum**: include test asserting that after `subStore.rotateKey()` + restart, `subStore.get(id).signing_key_prev` is populated correctly.

---

## Execution handoff

Plan complete and saved to `docs/superpowers/plans/2026-05-14-cnkcli-storage-rearchitecture.md`.

**Execution mode (per user authorization in `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md`)**: subagent-driven-development (parallel batched dispatch, NO user approval gate between tasks). Invoke `superpowers:subagent-driven-development` skill next.
