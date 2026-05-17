# cnk Storage Rearchitecture Design — 2026-05-14

**Authors**: claude (Opus 4.7) + advisor + codex consult (codex-cli 0.130.0)
**Branch**: `feat/cnk-storage-rearchitecture`
**Status**: Draft, awaiting Opus 4.7 spec review per autonomous-execution-state.md
**Supersedes (storage portion only)**: `2026-05-08-cnk-event-protocol-design.md` §4.5–§4.6

---

## §1 Goal + scope

Replace SQLite (`better-sqlite3` + `bun:sqlite`) entirely as the cnk daemon's control-plane storage. Migrate to per-concern append-only JSONL logs on the filesystem. Unify daemon + cnkcli on the Bun runtime.

### In scope
- `packages/daemon` daemon — control plane (subs, pids, seqs)
- `packages/tui` daemon-client — drops `bun:sqlite` read path, uses filesystem read instead
- `packages/daemon-statusline` daemon-client — drops `better-sqlite3` read path
- Replace `proper-lockfile` (Bun-incompat) with cross-runtime atomic-mkdir singleton lock
- Single-PR cutover, no compat read of legacy `cnk.db`

### Out of scope (explicit, separate spec required)
- cnkcli UX polish (color/padding/markdown/slash autocomplete/streaming) — covered by follow-up UI spec post-merge
- Event-protocol semantics (no change to subscription filter language, signing scheme, or delivery contract)
- Cross-machine sync (single-host local trust unchanged)

---

## §2 Why now

1. `better-sqlite3` native binding is Bun-incompatible. Forces cnkcli (Bun) to spawn cnk daemon under Node via `CNK_NODE_PATH ?? 'node'` workaround (PR #424). Daemon-cnkcli runtime split is an ongoing source of friction.
2. Industry pattern (Claude Code = pure JSONL, Codex CLI = JSONL canonical + SQLite optional index) diverges from chanakya's current "SQLite primary, JSONL secondary" inversion.
3. The control-plane tables (`subscriptions`, `subscription_seq`, `subagent_pids`, `subagent_seq`) are append-friendly / last-write-wins state. SQLite buys no real value over JSONL replay + in-memory projection.

---

## §3 Filesystem layout

```
~/.cnk/
├── cnkd.json                  # existing — daemon registry (PID + port + sock path)
├── cnkd.sock                  # existing — UDS socket
├── cnkd.lock.d/               # NEW — atomic-mkdir singleton-daemon lock (directory)
│   └── pid                    # NEW — owning daemon's PID (one-line text)
│                              # NOTE: dir suffix `.d` avoids collision with legacy
│                              # `cnkd.lock` FILE used by proper-lockfile (§10.2 unlinks it).
├── subs.jsonl                 # NEW — subscription registry mutations (control)
├── subs.snap.json             # NEW — subs projection snapshot (canonical baseline)
├── pids.jsonl                 # NEW — spawned subagent process registry (control)
├── pids.snap.json             # NEW — pids projection snapshot
├── sub-seqs.jsonl             # NEW — per-(sub,subject) last-seq-delivered (hot path)
├── sub-seqs.snap.json         # NEW — sub-seqs projection snapshot
├── subject-seqs.jsonl         # NEW — per-subject global monotonic seq (hot path)
├── subject-seqs.snap.json     # NEW — subject-seqs projection snapshot
└── events/
    └── <subject>.jsonl        # existing — per-subagent CloudEvents log (state of record);
                               # filename `<subject>` is the subagent UUID per CEEnvelope.subject
                               # written by `appendCEEvent(env)` → `eventsPath(env.subject)`
```

**File modes**: all top-level cnk files `0o600`. Directory `~/.cnk/` `0o700`. `~/.cnk/events/` `0o700`.

**Deleted on first post-upgrade daemon boot**: `~/.cnk/cnk.db`, `~/.cnk/cnk.db-wal`, `~/.cnk/cnk.db-shm` (one-shot housekeeping, no migration read).

---

## §4 Record schemas

All records are JSON objects, one per line, UTF-8. `ts` is RFC3339 UTC. Every record carries `op` (operation type) + `v` (schema version, integer, starts at 1).

### §4.1 `subs.jsonl`

```jsonc
// op = "create"
{
  "v": 1, "op": "create", "ts": "2026-05-14T...",
  "sub_id": "ulid...",
  "filter": "subagent.event.subject_glob",
  "target_json": {"type":"udp","host":"127.0.0.1","port":5555},
  "mode": "structured",                  // | "binary"
  "signed": true,                        // false for mode=binary
  "one_shot": false,
  "signing_key_b64": "<base64 ed25519 64-byte secret>",
  "signing_key_prev_b64": null,          // populated on rotate
  "signing_key_prev_valid_until": null,
  "expires_at": "2026-05-15T...",        // ISO or null
  "consumer_label": "orchestrator-foo",
  "status": "active"                     // | "quarantined"
}

// op = "update_last_seen"
{ "v": 1, "op": "update_last_seen", "ts": "...", "sub_id": "...", "last_seen_at": "..." }

// op = "rotate_key"
{ "v": 1, "op": "rotate_key", "ts": "...", "sub_id": "...",
  "signing_key_b64": "<new>", "signing_key_prev_b64": "<old>",
  "signing_key_prev_valid_until": "2026-05-14T..." }

// op = "quarantine"
{ "v": 1, "op": "quarantine", "ts": "...", "sub_id": "...", "failure_count": 5 }

// op = "delete"  (tombstone)
{ "v": 1, "op": "delete", "ts": "...", "sub_id": "..." }
```

**Projection**: in-memory `Map<sub_id, SubscriptionState>` rebuilt by replaying `subs.snap.json` then applying tail of `subs.jsonl`. Latest record wins per `sub_id`. Tombstones drop the entry.

**Tombstone-vs-reuse invariant (per Opus review §12 P3):** `sub_id` IS terminal once `delete` is appended. The same `sub_id` MUST NOT be reused for a subsequent `create`. ULIDs make this naturally safe (time-monotonic 80-bit randomness), but the daemon MUST also reject create with `sub_id ∈ tombstones` at append time. Tombstones are pruned from in-memory after next compaction; tombstone-set is rebuilt on boot from snapshot+tail scan.

### §4.2 `pids.jsonl`

```jsonc
// op = "record"
{ "v": 1, "op": "record", "ts": "...", "subagent_id": "...", "pid": 12345, "adapter": "claude-code", "started_at": "..." }

// op = "remove"
{ "v": 1, "op": "remove", "ts": "...", "subagent_id": "..." }
```

**Projection**: `Map<subagent_id, PidRecord>`. Tombstones drop entries.

### §4.3 `sub-seqs.jsonl`

```jsonc
{ "v": 1, "op": "set", "ts": "...", "sub_id": "...", "subject": "...", "last_seq": 42 }
```

**Projection**: `Map<sub_id, Map<subject, last_seq>>`. Last-write-wins per `(sub_id, subject)`. Foreign-key cleanup = on `sub_id` delete in `subs.jsonl`, project drops all `sub-seqs` entries for that `sub_id` from in-memory state (no log scrub needed; next compaction prunes).

### §4.4 `subject-seqs.jsonl`

```jsonc
{ "v": 1, "op": "set", "ts": "...", "subject": "...", "last_seq": 1337 }
```

**Projection**: `Map<subject, last_seq>`. Monotonicity invariant: `next_seq = max(last_seq, persisted_last_seq) + 1` on emission.

### §4.5 Snapshot file format (`*.snap.json`)

```jsonc
{
  "v": 1,
  "snapshot_ts": "2026-05-14T...",
  "source_log_line_count": 50123,
  "source_log_byte_offset": 16834521,
  "projection": [ /* full materialized array of live records, one object per entity */ ]
}
```

Snapshot replay = read `.snap.json` → load `projection` into in-memory map. Then replay `*.jsonl` lines starting at `source_log_byte_offset`.

---

## §5 Concurrency model

### §5.1 Daemon-only writer (control plane)

The cnk daemon is the SOLE writer of `subs.jsonl`, `pids.jsonl`, `sub-seqs.jsonl`, `subject-seqs.jsonl`, and all `*.snap.json` files.

CLI tools (`cnk status`, `cnk run-subagent`, `cnk-statusline`, cnkcli) are READ-ONLY. They:
- Read snapshot + tail to rebuild a local projection (cheap), or
- Read snapshot directly when full projection isn't needed (e.g., statusline reads pids count).

For mutations (e.g., `cnk run-subagent` cleanup on child exit), the client SHOULD send an IPC message to the daemon via the UDS socket; daemon applies the mutation. If daemon is unreachable, the client logs a warning and exits — daemon's next boot scans stale PIDs and reaps via `kill(0, pid)` test.

**Rationale (per codex consult)**: "O_APPEND line atomicity is not enough once you care about total order across pids, subs, and seq state. A child writing pid.removed directly means your replay ordering can diverge from daemon decisions."

**Design ancestry note (per Opus 4.7 review §5.1 P2):** The snapshot+atomic-rename+truncate model below (§7.2) is closer to LevelDB/etcd checkpointing than Codex CLI. Codex `message-history` uses `try_lock` + retries + in-place trim + flush; Codex `rollout/session_index` uses unlocked append-only scan-from-end. We borrow from Codex selectively: `0o600` ACL, base64 BLOB serialization, and JSONL-as-canonical-record. The snapshot+atomic-rename compaction is OUR design, defensible on its own merits (deterministic compaction trigger + crash-safe rename invariant).

### §5.2 Reader concurrency

Multiple readers can tail JSONL files freely. Reads do not block writes. Readers tolerate truncation (partial trailing line on read = ignore, retry).

### §5.3 Daemon singleton — atomic-mkdir lock

Replaces `proper-lockfile` (Bun-incompat).

**Acquire**:
```typescript
const lockDir = '~/.cnk/cnkd.lock.d'
try {
  await fs.mkdir(lockDir, { recursive: false, mode: 0o700 })  // atomic
  await fs.writeFile(`${lockDir}/pid`, String(process.pid), { mode: 0o600 })
  return { acquired: true }
} catch (err) {
  if (err.code !== 'EEXIST') throw err
  // lockdir exists — check liveness
  const existingPid = parseInt(await fs.readFile(`${lockDir}/pid`, 'utf8').catch(() => ''))
  if (existingPid && isAlive(existingPid)) return { acquired: false, ownerPid: existingPid }
  // stale — heal
  await fs.rm(lockDir, { recursive: true, force: true })
  return await acquireLock()  // single retry
}
```

`isAlive(pid)` = `process.kill(pid, 0)` returns true if process exists, false on `ESRCH`.

**Release**: on daemon graceful shutdown (SIGTERM/SIGINT), `fs.rm(lockDir, { recursive: true, force: true })`. Idempotent.

**Heal layer**: same pattern as PR #424's `cnkd.json` heal. `spawn.ts` checks `cnkd.lock/pid` liveness before failing to acquire — auto-removes stale lock.

**Cross-runtime verified**: Node `fs.mkdir({recursive:false})` and Bun `fs.mkdir({recursive:false})` both POSIX-atomic. No native binding. No mtime precision dep.

**Scope (per Opus review §14.1 P2):** atomicity guaranteed on **local POSIX FS** (APFS, ext4, btrfs, NTFS-WSL via ext4-VHD). NFSv3 NOT guaranteed atomic across clients; NFSv4 better but untested. cnk is **single-host local-trust scoped** (§12) so networked FS is explicitly out-of-scope. Daemon refuses to boot if `~/.cnk/` resides on a known-non-local mount (best-effort detection: `statfs.f_type` not in {APFS, EXT4, BTRFS, OVERLAYFS, TMPFS}, warn-only).

---

## §6 Fsync + durability policy

### §6.1 Hot path (sub-seqs + subject-seqs)

```
append → write buffer immediate flush → in-memory mark dirty
```

Background timer `setInterval(syncDirtyLogs, 200)` triggers `fdatasync` on any log with pending writes. 200ms = midpoint of codex-recommended 100-250ms range.

**Worst-case loss**: last 200ms of seq updates. Acceptable per spec: monotonicity restored from subagent event JSONL replay on daemon restart.

### §6.2 Sync points (force fdatasync regardless of timer)

- Subscription create / delete / quarantine / rotate-key (mutation visibility matters)
- Terminal subagent event (subagent_completed / subagent_error / subagent_cancelled)
- Daemon graceful shutdown
- Snapshot write completion (see §7)
- Before responding "OK" on IPC mutations that promise durability

### §6.3 Write API

```typescript
class AppendLog {
  appendNoSync(record: object): Promise<void>          // hot path
  appendAndSync(record: object): Promise<void>          // critical mutations
  appendBatchAndSync(records: object[]): Promise<void>  // batched (GC sweeps)
  syncIfDirty(): Promise<void>                          // background timer
}
```

**`appendBatchAndSync` rationale (per Opus review §12 P3):** `gc.ts:31` currently calls `deleteSub` per expired sub. At 1000s of TTL'd transient subs, one append per delete dominates write traffic. Batched API writes all records in one I/O + one fdatasync.

**Dirty-queue backpressure cap (per Opus review §6.1 P3):** AppendLog enforces `maxDirtyRecords = 10000` per log. On burst exceeding cap, `appendNoSync` blocks until `syncIfDirty()` drains. Documents acceptable RSS bound and prevents unbounded growth between 200ms syncs.

### §6.4 Per-RPC durability contract (per Opus review §6.2 P3)

| IPC RPC | Durability before ACK |
|---------|----------------------|
| `subscribe` | YES — `appendAndSync` on subs.jsonl |
| `unsubscribe` | YES — `appendAndSync` on subs.jsonl |
| `rotate_key` | YES — `appendAndSync` on subs.jsonl |
| `quarantine` | YES — `appendAndSync` on subs.jsonl |
| `dispatch` (creates pid record) | YES — `appendAndSync` on pids.jsonl |
| `cancel` (terminates subagent) | YES — `appendAndSync` on subs (if transient sub) + pids |
| `subagent.emit` (hot path) | BATCHED — `appendNoSync` on subject-seqs.jsonl + sub-seqs.jsonl; durability deferred to 200ms timer |
| `child.exit` (pid removal) | BATCHED — `appendNoSync` on pids.jsonl; durability deferred (next dispatch will durable-write) |
| `terminal_event` (subagent_completed/error/cancelled) | YES — `appendAndSync` to guarantee final-state observable |

**Worst-case loss window** for BATCHED RPCs: ~700ms (timer interval + jitter, per Opus review §14.2 answer).

---

## §7 Compaction policy

### §7.1 Triggers (any condition)

| Log              | Lines threshold | Bytes threshold |
|------------------|----------------:|----------------:|
| `subs.jsonl`     | 50,000          | 8 MiB           |
| `pids.jsonl`     | 50,000          | 8 MiB           |
| `sub-seqs.jsonl` | 100,000         | 16 MiB          |
| `subject-seqs.jsonl` | 50,000      | 16 MiB          |

Plus: tombstone-ratio trigger for `subs.jsonl` / `pids.jsonl` when superseded+deleted records exceed 50% of total lines.

### §7.2 Algorithm (per concern, atomic + crash-safe, **split critical section**)

**Phase A — under mutex (microseconds):**
```
1. acquire process-local mutex for the concern (blocks new appends)
2. snapshot in-memory projection by REFERENCE (Map<T> pointer swap)
   — pointer-swap into `pendingSnapshot[concern] = projection`
   — replace live projection with cloned-empty-shell that copies-on-write
3. record current append cursor as `source_log_byte_offset`
4. release mutex (appends resume IMMEDIATELY against new projection)
```

**Phase B — outside mutex (200ms-ish I/O bound):**
```
5. serialize `pendingSnapshot[concern]` to JSON
6. write ~/.cnk/<concern>.snap.json.next
7. fdatasync(<concern>.snap.json.next)
8. rename ~/.cnk/<concern>.snap.json.next → ~/.cnk/<concern>.snap.json (atomic)
9. fdatasync(~/.cnk/) parent directory
10. truncate ~/.cnk/<concern>.jsonl prefix to source_log_byte_offset
    (preserving any lines appended during Phase B; for hot logs this matters)
11. fdatasync(~/.cnk/<concern>.jsonl)
12. clear pendingSnapshot[concern]
```

**Rationale (per Opus 4.7 review §7.2 P1):** 100k subs × ~500B JSON ≈ 50MB I/O at 80-120ms NVMe minimum — cannot fit in original <50ms critical-section target. Split decouples critical section from I/O.

**Truncation note**: step 10 uses `fs.truncate(fd, 0)` if zero new appends occurred during Phase B, or copy-tail-then-rename if appends raced. Simplest correct impl = `ftruncate` to zero then re-append the new lines from Phase B in-memory (already in the projection, which becomes part of next snapshot anyway). Detailed in plan task.

### §7.3 Crash safety during compaction

- Crash after step 4 before step 5: `.snap.json.next` exists, original `.snap.json` intact → boot ignores `.next` (delete it).
- Crash between steps 5 and 6: rename succeeded, dir fsync didn't. On boot, snapshot might "disappear" if FS crashed; replay falls back to last good snapshot + full JSONL.
- Crash after step 6 before step 7: snapshot is canonical baseline. Old JSONL lines on disk are duplicates of snapshot — replay must be idempotent (which it is, last-write-wins).
- Crash after step 7: clean state.

---

## §8 Boot replay + crash recovery

### §8.1 Boot sequence (per concern, tiered per Opus review §8.1 P2)

**Logs are tiered by recoverability**:

| Log | Tier | Bad-interior-record policy |
|-----|------|---------------------------|
| `subs.jsonl` | state-of-record (irrecoverable) | REFUSE BOOT; require `--repair` flag |
| `pids.jsonl` | state-of-record (irrecoverable) | REFUSE BOOT; require `--repair` flag |
| `sub-seqs.jsonl` | hot-path (recoverable from event JSONL) | AUTO-TRUNCATE at first bad line + warn |
| `subject-seqs.jsonl` | hot-path (recoverable from event JSONL) | AUTO-TRUNCATE at first bad line + warn |

Partial trailing line at EOF (from crash mid-append) is ALWAYS truncate-and-warn for ALL tiers (normal append-log recovery).

**Boot sequence per concern**:
```
1. open ~/.cnk/<concern>.snap.json.next — if exists, delete (crash residue)
2. open ~/.cnk/<concern>.snap.json — if exists, load projection
3. open ~/.cnk/<concern>.jsonl — scan from source_log_byte_offset (or 0 if no snapshot)
4. for each line:
     - if valid JSON and recognized op → apply to projection
     - if invalid JSON mid-file:
         - tier = state-of-record → REFUSE BOOT (require --repair flag)
         - tier = hot-path → AUTO-TRUNCATE at this offset + warn (recoverable from event JSONL §8.2.b)
     - if invalid JSON at EOF (partial trailing line) → truncate to last valid-line end + WARN
5. emit boot-replay metric (line count, ms elapsed) to pino logger
```

### §8.2 Cross-recovery (subject-seqs from event JSONL replay)

**Required for the §6.1 "monotonicity restored on restart" claim to hold (per Opus review §8.1 P2).**

`broker.ts:30` appends CEEvent JSONL to `~/.cnk/events/<id>.jsonl` BEFORE fan-out (durable-first invariant). If `subject-seqs.jsonl` loses its last <700ms via §6.1 timer drift (per Opus review §14.2 jitter answer), the projection's `last_seq` per subject may be stale → on next boot, `broker.emit` could re-issue an already-delivered seq → MONOTONICITY VIOLATION.

**Cross-recovery sequence (runs AFTER all 4 control-plane logs replayed):**

```
1. for each subagent JSONL file under ~/.cnk/events/:
   - scan envelope.sequence + envelope.subject from each event
   - track max(sequence) per subject in shadowMap<subject, seq>
2. for each subject in subject-seqs projection:
   - reconciled = max(projection[subject].last_seq, shadowMap[subject])
   - if reconciled > projection[subject].last_seq:
       - emit info log: "subject-seq cross-recovery: subject=X projected=Y reconciled=Z"
       - update projection[subject].last_seq = reconciled
3. similar reconcile for sub-seqs (per-(sub,subject) last_seq_delivered) using delivery-receipts in event log
```

Cost: linear in total event-JSONL byte size across all subagents. Bounded by retention policy (event JSONL files are rotated/archived per separate spec). For typical user with <100MB event history, < 1 second on dev SSD.

### §8.3 `--repair` flag

When `cnk daemon start --repair` is passed: for state-of-record logs (subs/pids), truncate at first invalid JSON line + warn + log dropped records' byte range. Recovery tool of last resort. NOT needed for hot-path logs (auto-truncate is default).

### §8.4 Perf target

Cold replay of 100k control-plane records < 500ms on dev SSD. Cross-recovery scan of ≤100MB event JSONLs < 1000ms on dev SSD. Measured via integration test in §11.

---

## §9 Bun runtime audit

### §9.1 Dep status per codex consult

| Dep              | Status      | Action                                       |
|------------------|-------------|----------------------------------------------|
| `better-sqlite3` | REMOVE      | Drop entirely (this rewrite).                |
| `proper-lockfile`| REMOVE      | Replace with atomic-mkdir lock (§5.3).       |
| `chokidar`       | KEEP, medium risk | Keep; add Bun parity test for fs.watch behavior. |
| `ws`             | KEEP        | Verified Bun-compat.                         |
| `express`        | KEEP        | Verified Bun-compat.                         |
| `commander`      | KEEP        | Pure JS.                                     |
| `pino`           | KEEP        | Keep core logger; avoid pino transports/extreme modes. |
| `nanoid` / `ulid`| KEEP        | Pure JS.                                     |
| `tweetnacl`      | KEEP        | Pure JS, Ed25519 OK on Bun.                  |
| `uuid`           | KEEP        | Pure JS.                                     |

### §9.2 Shebang + dist

- `packages/tui/dist/main.js` shebang: `#!/usr/bin/env bun` (unchanged).
- `packages/daemon/dist/main.js` shebang changes: `#!/usr/bin/env node` → `#!/usr/bin/env bun`.
- Drop `CNK_NODE_PATH` env var + workaround comment block in `packages/tui/src/cli.ts:16-24` (PR #424).
- Drop fallback `defaultSpawn` node-not-execPath logic; restore `process.execPath` (now Bun for both).

### §9.3 Test runner

`packages/daemon` test runner switches from `node --test`/`vitest --runner node` to `bun --bun run vitest`. Same as `packages/tui`.

---

## §10 Migration — single-PR cutover

### §10.1 What lands in the PR

1. New `event-protocol/jsonl-store.ts` module — generic AppendLog + Snapshot primitives.
2. New per-concern store modules — `event-protocol/sub-store-jsonl.ts`, `event-protocol/seq-store-jsonl.ts`, `daemon/pid-store-jsonl.ts`.
3. Replace all SQLite imports (file:line map at end of this section).
4. New `daemon/singleton-lock.ts` — atomic-mkdir lock primitive.
5. Update `client/spawn.ts` — drop `proper-lockfile`, use `singleton-lock`, drop `CNK_NODE_PATH`.
6. Update `cnkcli/src/cli.ts` — drop node-not-execPath workaround, restore `process.execPath`.
7. Update `cnkcli/src/render/pids.ts` — drop `bun:sqlite`, read `~/.cnk/pids.snap.json` + tail.
8. Update `cnk-statusline/src/pids.ts` — drop `better-sqlite3`, read snapshot.
9. Delete: `event-protocol/sqlite.ts`, all raw-SQL files.
10. Update `packages/daemon/package.json` — drop `better-sqlite3` + `proper-lockfile`, add nothing (all replacements use stdlib).
11. Update test suite — 88-baseline-failure SQLite-under-Bun tests should now pass (now zero SQLite under any runtime).
12. Update README.md + AGENTS.md storage section.

### §10.2 First-boot housekeeping

In daemon startup, BEFORE lock acquire:

```typescript
// Delete legacy SQLite files (one-shot; users on upgrade lose existing subs)
for (const stale of ['cnk.db', 'cnk.db-wal', 'cnk.db-shm']) {
  await fs.rm(path.join(homeCnk(), stale), { force: true })
}

// CRITICAL: unlink legacy `cnkd.lock` FILE (used by proper-lockfile pre-rewrite).
// Without this, mkdir('cnkd.lock.d') would NOT collide, but readers of the old
// path would, AND the legacy file would persist as dead disk garbage. We also
// unlink any stray cnkd.lock.d.next directory left over from interrupted heal.
await fs.rm(path.join(homeCnk(), 'cnkd.lock'), { force: true })          // legacy FILE
await fs.rm(path.join(homeCnk(), 'cnkd.lock.d.next'), { recursive: true, force: true })  // heal crash residue
```

The new lock directory `cnkd.lock.d/` is named with `.d` suffix specifically to avoid the legacy-file collision identified in Opus 4.7 review §10.2 P1.

`packages/daemon/src/client/paths.ts:18` `lockPath()` export — DELETE (proper-lockfile only consumer). Replace with `singletonLockDir()` returning the new directory path.

### §10.3 Coupling map — files to change

Per §1.5 of context audit:

**Delete or rewrite (tight coupling, ~4 modules)**:
- `packages/daemon/src/event-protocol/sqlite.ts` — DELETE
- `packages/daemon/src/event-protocol/sub-store.ts` — REWRITE (JSONL-backed)
- `packages/daemon/src/event-protocol/sequencer.ts` — REWRITE
- `packages/daemon/src/daemon/pid-store.ts` — REWRITE

**Update (moderate coupling)**:
- `packages/daemon/src/event-protocol/broker.ts:7`
- `packages/daemon/src/event-protocol/transient-subs.ts:14`
- `packages/daemon/src/event-protocol/registry.ts`
- `packages/daemon/src/event-protocol/gc.ts`
- `packages/daemon/src/daemon/spawn-runner.ts:9`
- `packages/daemon/src/cli/run-subagent.ts:13`
- `packages/daemon/src/cli/status.ts:1,10` — has direct `new Database(dbPath())` outside openDb() wrapper (Opus review §10.3 P2). Full rewrite to read snapshot.
- `packages/daemon/src/daemon/re-attach.ts:2,45-48` — has ad-hoc `CREATE TABLE subagent_pids` outside the canonical schema (Opus review §10.3 P2). Full rewrite to load `~/.cnk/pids.snap.json` + tail.
- `packages/daemon/src/client/spawn.ts` (drop proper-lockfile + node-not-bun fallback)
- `packages/daemon/src/client/paths.ts:18,21` (drop `dbPath` + `lockPath` exports; add `singletonLockDir`, `subsLogPath`, `subsSnapPath`, `pidsLogPath`, `pidsSnapPath`, `subSeqsLogPath`, `subSeqsSnapPath`, `subjectSeqsLogPath`, `subjectSeqsSnapPath` helpers).

**Update (loose coupling)**:
- `packages/daemon-statusline/src/pids.ts:1` (drop better-sqlite3)
- `packages/daemon-statusline/tests/pids.test.ts:2` (rewrite fixture)
- `packages/tui/src/cli.ts:15-30` (drop CNK_NODE_PATH workaround)
- `packages/tui/src/render/pids.ts:1` (drop bun:sqlite)
- `packages/tui/tests/hooks/useSubagents.test.ts:5` (rewrite fixture)

**Tests — REWRITE (existing tests import closeDb/openDb directly, must be rewritten not deleted; per Opus review §10.3 P2)**:
- `packages/daemon/tests/pid-store.test.ts`
- `packages/daemon/tests/unit/event-protocol/sequencer.test.ts`
- `packages/daemon/tests/unit/event-protocol/subscribe.test.ts`
- `packages/daemon/tests/unit/event-protocol/dispatch-notify.test.ts`
- `packages/daemon/tests/unit/event-protocol/broker.test.ts`
- `packages/daemon/tests/unit/event-protocol/broker-seq-rewind.test.ts`
- `packages/daemon/tests/unit/event-protocol/sub-store.test.ts`
- `packages/daemon/tests/unit/event-protocol/gc-transient-ttl.test.ts`
- `packages/daemon/tests/unit/event-protocol/dispatch-validate-notify.test.ts`
- `packages/daemon/tests/unit/event-protocol/registry.test.ts`
- `packages/daemon/tests/unit/event-protocol/gc.test.ts`
- `packages/daemon/tests/unit/event-protocol/subscribe-tool.test.ts`
- `packages/daemon/tests/unit/event-protocol/sqlite.test.ts` — DELETE (SQLite no longer exists)
- `packages/daemon/tests/unit/event-protocol/sqlite-dir-mode.test.ts` — REPURPOSE as `home-dir-mode.test.ts` (0o700 on ~/.cnk, 0o600 on logs)
- `packages/daemon/tests/integration/phase-b-e2e.test.ts`
- `packages/daemon/tests/integration/event-protocol-mvp.test.ts`
- `packages/daemon/tests/unit/daemon/pid-store-singleton.test.ts`
- `packages/daemon/tests/client-paths.test.ts` (dbPath/lockPath removed; snapshot/log path helpers added)

Rewrite budget: ~17 test files, primarily fixture/setup swaps (`openDb()`/`closeDb()` → JSONL fixture writers from `tests/helpers/jsonl-fixture.ts`). Bulk of test bodies unchanged.

**Tests — new**:
- `packages/daemon/tests/jsonl-store.test.ts` (AppendLog + Snapshot unit)
- `packages/daemon/tests/singleton-lock.test.ts` (atomic-mkdir lock + stale heal + legacy-file-collision unlink)
- `packages/daemon/tests/boot-replay.test.ts` (cold replay perf + 6 crash recovery scenarios §11)
- `packages/daemon/tests/compaction.test.ts` (split critical section + atomic rename + crash safety)
- `packages/daemon/tests/cross-recovery.test.ts` (subject-seq reconciliation from events/*.jsonl after sync loss)
- `packages/daemon/tests/bun-parity.test.ts` (`bun --bun -e "fs.fdatasyncSync(...)"` smoke)
- `packages/daemon/tests/soak/100k-crash-soak.test.ts` (merge-gate: 100k seq updates × 5 random crashes, minutes-scale)
- `packages/daemon/tests/soak/1m-seq-updates.test.ts` (FOLLOW-UP, nightly, NOT merge-gate per Opus review §11.4)
- `packages/daemon/tests/helpers/jsonl-fixture.ts` (new fixture helpers for the rewritten tests above)

---

## §11 Test matrix + perf bars

### §11.1 Unit + integration (per merge gate)

| Test                           | Criterion |
|--------------------------------|-----------|
| AppendLog atomic O_APPEND      | 100 parallel appends produce 100 lines, no interleaving |
| Snapshot atomic rename         | Concurrent reader during compaction sees old OR new, never partial |
| Boot replay determinism        | Same state from raw logs as from `snapshot + tail` |
| Idempotent replay              | Replay-twice produces same state as replay-once |
| Crash scenario 1: append pre-sync | Last unsync'd record may be lost; state otherwise consistent |
| Crash scenario 2: mid-snapshot | `.snap.json.next` ignored; falls back to old snap + full log |
| Crash scenario 3: post-snap-fsync pre-rename | `.snap.json.next` ignored on boot |
| Crash scenario 4: post-rename pre-dirfsync | New snapshot used; possibly missing on FS crash, log replay still correct |
| Crash scenario 5: partial trailing line | Truncate + warn |
| Crash scenario 6: bad interior record | Refuse boot without `--repair` |
| Compaction correctness         | Live state preserved exactly; tombstones dropped; seq monotonicity preserved |
| Ordering — concurrent ops      | One daemon process: dispatch + cancel + subscribe + unsubscribe under load; no seq rewind; no duplicate delivery after restart |
| Singleton lock — concurrent acquire | Two daemons spawn simultaneously: exactly one acquires lock |
| Singleton lock — stale heal    | Lock owner crashed (pid file present, `kill(pid, 0)` returns false); next boot heals + acquires |

### §11.2 Perf bars (CI gate)

| Bar                                  | Threshold |
|--------------------------------------|-----------|
| Cold replay 100k control-plane records | < 500ms on dev SSD (CI: < 1500ms on GitHub-Actions ubuntu-latest) |
| Hot-path append (1 subscriber, exclude downstream notify) | p50 < 1ms, p95 < 5ms |
| Compaction critical section Phase A (pointer-swap only) | < 5ms |
| Compaction Phase B (serialize + write + fdatasync + rename + dir fsync, 100k records) | < 200ms |

### §11.3 Bun parity

- Full `packages/daemon` test suite runs under `bun --bun run vitest`. Required: **0 failures attributable to SQLite/native bindings** (the 88 baseline failures per memory must go to 0).
- Daemon spawn path under Bun without `CNK_NODE_PATH` — verified by spawn test.
- File watcher tests on macOS local + Linux CI.
- **Bun fdatasync parity smoke** (per Opus review §11.3 P3): `bun --bun -e "const fs = require('fs'); const fd = fs.openSync('/tmp/cnk-bun-smoke', 'a'); fs.fdatasyncSync(fd); fs.closeSync(fd);"` exits 0 on both macOS + Linux.
- **Bun fs.watch macOS coalescing smoke** (per Opus review §9.1 P3): write 10 events at 100ms intervals; assert `useSubagents` hook observes ≥8 of 10 within 5s on macOS (FSEvents-coalesce-aware, not 1:1).

### §11.4 Soak (per Opus review §11.4 P3 — tier-split)

**Merge-gate (minutes-scale, required for PR merge):**
- 100k seq updates in one daemon process × 5 random crashes; final projection compared against shadow in-memory model; replay determinism verified.

**Nightly follow-up (NOT merge-gate):**
- 1M seq updates × random crash/restart cycle; runs on schedule, alerts on regression but does not block PRs.

### §11.5 Security

- `subs.jsonl` + all snapshots created `0o600` (assertion in tests).
- `~/.cnk/` created `0o700`.
- Key rotation replay: rotate → restart daemon → verify in-memory state has both `signing_key_b64` + `signing_key_prev_b64` populated correctly.
- No secrets in pino logs at default level (assertion: grep logs for ed25519 key material after a rotation).

---

## §12 Security

- Filesystem ACL is the trust boundary. `subs.jsonl` `0o600` + `~/.cnk/` `0o700`. Same model as legacy `cnk.db` `0o600`.
- Base64-encoded `signing_key_b64` BLOB in JSON records. Ed25519 secret = 64 bytes = 88-char base64. Storage overhead negligible.
- Key rotation: write a single `rotate_key` record with new + prev keys + `signing_key_prev_valid_until`. Projection applies it like any other op.
- No key material in logs at default pino level (warn). At debug level, redaction filter masks `signing_key*` fields.
- Single-host trust assumed. No cross-machine sync. No HSM integration.

---

## §13 Out of scope (separate spec)

The 2026-05-13 cnkcli P4 polish gap (color, padding, user-msg identification, markdown render, slash autocomplete, live agent reply streaming, ASCII banner) is **explicitly out of scope** for this spec. Covered by follow-up UI spec at `docs/superpowers/specs/2026-05-14-cnkcli-ux-polish-design.md` (TBD post-storage merge).

---

## §14 Opus 4.7 review answers (RESOLVED — review completed 2026-05-14)

The Opus 4.7 review pressure-tested each open question. Answers below; all integrated into the relevant sections above.

1. **§5.3 atomic-mkdir lock cross-FS** — Atomic on local POSIX FS only (APFS, ext4, btrfs, NTFS-WSL via ext4-VHD). NFSv3 NOT guaranteed; NFSv4 better but untested. Networked FS out-of-scope per single-host trust. **Applied to §5.3.**
2. **§6 fsync timer jitter** — Worst-case drift under event-loop saturation ~500-700ms (not 200ms). Loss window ≈ 700ms. Acceptable with subagent-JSONL cross-recovery; documented accurately in §8.2.
3. **§7.2 compaction <50ms feasibility** — NOT feasible @ 100k records (50MB serialize+write+fsync ≈ 80-120ms on NVMe). Split into Phase A pointer-swap (μs under mutex) + Phase B background I/O (<200ms). **Applied to §7.2 + §11.2.**
4. **§8.1 hard-fail-without-`--repair`** — Wrong default for hot-path logs (sub-seqs/subject-seqs are recoverable from event JSONL). Tier per log: state-of-record hard-fail, hot-path auto-truncate-with-warn + cross-recovery scan. **Applied to §8.1 + §8.2.**
5. **§10.3 spawn.ts simplification** — Partial. mkdir-lock replaces `lockfile.lock()` (~40 LOC). PR #424's cnkd.json + cnkd.sock heal is **orthogonal** (registry hygiene ≠ mutex) — keep. Net simplification ~30-50 LOC.
6. **§11.4 soak merge-gate?** — Follow-up. 100k × 5 crashes (minutes-scale) becomes merge-gate; 1M × random crash runs nightly. **Applied to §11.4.**
7. **Signing-key base64 library** — `Buffer.from(str,'base64')` / `Buffer.toString('base64')` from `node:buffer`. Fully implemented under Bun. **Zero new dep.** No tweetnacl-util / sodium needed.
8. **What's missing entirely** — Per-RPC durability contract (§6.4) / hot-path subject-seq cross-dependency on broker JSONL durable-first invariant (§8.2) / tombstone amplification + GC batching (§6.3 batch API + §4.1 reuse-forbidden) / dirty-queue backpressure cap (§6.3) / sub_id reuse-forbidden rule (§4.1) / chokidar fs.watch macOS coalescing (§9.1 + §11.3 smoke) / Bun fdatasync parity smoke (§11.3) / hot-reload of `~/.cnk/` during running daemon (DOCUMENTED as undefined-behavior; see §16 below) / `cnk daemon stop` cleanup contract (§16). **All applied.**

## §15 References

- `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnk_stale_daemon_registry_pr424_2026_05_14.md` — PR #424 context (the workaround this spec eliminates)
- `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnkcli_storage_rearch_brainstorm_2026_05_14.md` — brainstorm trail
- Codex CLI source (reference impl for 0o600 + base64 + JSONL-first ONLY; compaction design is OURS): `codex-rs/message-history/src/lib.rs`, `codex-rs/rollout/src/session_index.rs`
- Existing event-protocol spec (superseded portion): `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md` §4.5–§4.6
- Autonomous execution state: `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md`
- Opus 4.7 spec review (2026-05-14): verdict PASS WITH FIXES; 2 P1 + 7 P2 + 3 P3 findings; all P1 + P2 applied above; P3s carried into implementation plan as tasks

## §16 Operational contracts (newly surfaced by Opus review)

### `cnk daemon stop` cleanup contract

On graceful shutdown (SIGTERM / SIGINT / explicit stop RPC):
1. Stop accepting new IPC connections.
2. Drain in-flight RPC handlers (with bounded timeout: 5s).
3. `syncIfDirty()` flush on all 4 control-plane logs (final durability).
4. Snapshot if any log exceeded threshold during session (best-effort, not blocking shutdown).
5. `fs.rm(cnkd.lock.d, { recursive: true, force: true })` — release singleton lock.
6. `fs.rm(cnkd.json, { force: true })` — release daemon registry.
7. `fs.rm(cnkd.sock, { force: true })` — release UDS socket.
8. `fs.rm(cnkd.lock.d.next, { recursive: true, force: true })` — any heal residue.
9. Process exit 0.

Idempotent: re-entering shutdown handler short-circuits to noop.

### `~/.cnk/` hot-reload behavior

UNDEFINED. If user moves `~/.cnk/` to another disk while daemon is running (e.g., `mv ~/.cnk /Volumes/external/`), daemon retains open file descriptors to the old inodes — writes succeed but go nowhere visible to readers. **No detection / no auto-recovery.** Operator must `cnk daemon stop` then restart. Documented as known limitation; not in scope for this rewrite.

### chokidar fs.watch macOS coalescing failure mode

macOS FSEvents (Bun + Node both use this for `fs.watch`) coalesces multi-events within ~1-2s window into single event. `useSubagents` hook relies on watch-per-jsonl-file. Failure mode: 10 rapid events emit 1-3 watch callbacks. **Mitigation**: hook polls file size on watch callback rather than trusting count; tested in §11.3 macOS-coalesce smoke.
