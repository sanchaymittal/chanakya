# cnk Storage Rearchitecture Design — 2026-05-14

**Authors**: claude (Opus 4.7) + advisor + codex consult (codex-cli 0.130.0)
**Branch**: `feat/cnk-storage-rearchitecture`
**Status**: Draft, awaiting Opus 4.7 spec review per autonomous-execution-state.md
**Supersedes (storage portion only)**: `2026-05-08-cnk-event-protocol-design.md` §4.5–§4.6

---

## §1 Goal + scope

Replace SQLite (`better-sqlite3` + `bun:sqlite`) entirely as the cnk daemon's control-plane storage. Migrate to per-concern append-only JSONL logs on the filesystem. Unify daemon + cnkcli on the Bun runtime.

### In scope
- `packages/cnk` daemon — control plane (subs, pids, seqs)
- `packages/cnkcli` daemon-client — drops `bun:sqlite` read path, uses filesystem read instead
- `packages/cnk-statusline` daemon-client — drops `better-sqlite3` read path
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
├── cnkd.lock/                 # NEW — atomic-mkdir singleton-daemon lock (directory)
│   └── pid                    # NEW — owning daemon's PID (one-line text)
├── subs.jsonl                 # NEW — subscription registry mutations (control)
├── subs.snap.json             # NEW — subs projection snapshot (canonical baseline)
├── pids.jsonl                 # NEW — spawned subagent process registry (control)
├── pids.snap.json             # NEW — pids projection snapshot
├── sub-seqs.jsonl             # NEW — per-(sub,subject) last-seq-delivered (hot path)
├── sub-seqs.snap.json         # NEW — sub-seqs projection snapshot
├── subject-seqs.jsonl         # NEW — per-subject global monotonic seq (hot path)
├── subject-seqs.snap.json     # NEW — subject-seqs projection snapshot
└── subagents/
    └── <subagent_id>.jsonl    # existing — per-subagent event log (state of record)
```

**File modes**: all top-level cnk files `0o600`. Directory `~/.cnk/` `0o700`. `~/.cnk/subagents/` `0o700`.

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

### §5.2 Reader concurrency

Multiple readers can tail JSONL files freely. Reads do not block writes. Readers tolerate truncation (partial trailing line on read = ignore, retry).

### §5.3 Daemon singleton — atomic-mkdir lock

Replaces `proper-lockfile` (Bun-incompat).

**Acquire**:
```typescript
const lockDir = '~/.cnk/cnkd.lock'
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
  syncIfDirty(): Promise<void>                          // background timer
}
```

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

### §7.2 Algorithm (per concern, atomic + crash-safe)

```
1. acquire process-local mutex for the concern (blocks new appends briefly)
2. read current in-memory projection
3. write ~/.cnk/<concern>.snap.json.next with full projection + source_log_byte_offset = current append cursor
4. fdatasync(<concern>.snap.json.next)
5. rename ~/.cnk/<concern>.snap.json.next → ~/.cnk/<concern>.snap.json (atomic)
6. fdatasync(~/.cnk/) parent directory
7. truncate ~/.cnk/<concern>.jsonl to zero bytes
8. fdatasync(~/.cnk/<concern>.jsonl)
9. release mutex (resumes appends)
```

**Critical section duration target**: < 50ms for control-plane logs at 100k lines.

### §7.3 Crash safety during compaction

- Crash after step 4 before step 5: `.snap.json.next` exists, original `.snap.json` intact → boot ignores `.next` (delete it).
- Crash between steps 5 and 6: rename succeeded, dir fsync didn't. On boot, snapshot might "disappear" if FS crashed; replay falls back to last good snapshot + full JSONL.
- Crash after step 6 before step 7: snapshot is canonical baseline. Old JSONL lines on disk are duplicates of snapshot — replay must be idempotent (which it is, last-write-wins).
- Crash after step 7: clean state.

---

## §8 Boot replay + crash recovery

### §8.1 Boot sequence (per concern)

```
1. open ~/.cnk/<concern>.snap.json.next — if exists, delete (crash residue)
2. open ~/.cnk/<concern>.snap.json — if exists, load projection
3. open ~/.cnk/<concern>.jsonl — scan from source_log_byte_offset (or 0 if no snapshot)
4. for each line:
     - if valid JSON and recognized op → apply to projection
     - if invalid JSON mid-file → REFUSE BOOT (corruption); user must run cnk daemon --repair
     - if invalid JSON at EOF (partial trailing line) → truncate file to last valid-line end + WARN
5. emit boot-replay metric (line count, ms elapsed) to pino logger
```

### §8.2 `--repair` flag

When `cnk daemon start --repair` is passed: truncate at first invalid JSON line + warn + log dropped records' byte range. Recovery tool of last resort.

### §8.3 Perf target

Cold replay of 100k control-plane records < 500ms on dev SSD. Measured via integration test in §11.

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

- `packages/cnkcli/dist/main.js` shebang: `#!/usr/bin/env bun` (unchanged).
- `packages/cnk/dist/main.js` shebang changes: `#!/usr/bin/env node` → `#!/usr/bin/env bun`.
- Drop `CNK_NODE_PATH` env var + workaround comment block in `packages/cnkcli/src/cli.ts:16-24` (PR #424).
- Drop fallback `defaultSpawn` node-not-execPath logic; restore `process.execPath` (now Bun for both).

### §9.3 Test runner

`packages/cnk` test runner switches from `node --test`/`vitest --runner node` to `bun --bun run vitest`. Same as `packages/cnkcli`.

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
10. Update `packages/cnk/package.json` — drop `better-sqlite3` + `proper-lockfile`, add nothing (all replacements use stdlib).
11. Update test suite — 88-baseline-failure SQLite-under-Bun tests should now pass (now zero SQLite under any runtime).
12. Update README.md + AGENTS.md storage section.

### §10.2 First-boot housekeeping

In daemon startup, before lock acquire:
```typescript
for (const stale of ['cnk.db', 'cnk.db-wal', 'cnk.db-shm']) {
  await fs.rm(path.join(homeCnk(), stale), { force: true })
}
```

One-shot. Users on upgrade lose existing subs (acceptable per locked decision §4 of state doc).

### §10.3 Coupling map — files to change

Per §1.5 of context audit:

**Delete or rewrite (tight coupling, ~4 modules)**:
- `packages/cnk/src/event-protocol/sqlite.ts` — DELETE
- `packages/cnk/src/event-protocol/sub-store.ts` — REWRITE (JSONL-backed)
- `packages/cnk/src/event-protocol/sequencer.ts` — REWRITE
- `packages/cnk/src/daemon/pid-store.ts` — REWRITE

**Update (moderate coupling)**:
- `packages/cnk/src/event-protocol/broker.ts:7`
- `packages/cnk/src/event-protocol/transient-subs.ts:14`
- `packages/cnk/src/event-protocol/registry.ts`
- `packages/cnk/src/event-protocol/gc.ts`
- `packages/cnk/src/daemon/spawn-runner.ts:9`
- `packages/cnk/src/cli/run-subagent.ts:13`
- `packages/cnk/src/cli/status.ts:1`
- `packages/cnk/src/daemon/re-attach.ts:2`
- `packages/cnk/src/client/spawn.ts` (drop proper-lockfile + node-not-bun fallback)
- `packages/cnk/src/client/paths.ts:21` (drop dbPath; add snapshot path helpers)

**Update (loose coupling)**:
- `packages/cnk-statusline/src/pids.ts:1` (drop better-sqlite3)
- `packages/cnk-statusline/tests/pids.test.ts:2` (rewrite fixture)
- `packages/cnkcli/src/cli.ts:15-30` (drop CNK_NODE_PATH workaround)
- `packages/cnkcli/src/render/pids.ts:1` (drop bun:sqlite)
- `packages/cnkcli/tests/hooks/useSubagents.test.ts:5` (rewrite fixture)

**Tests — new**:
- `packages/cnk/tests/jsonl-store.test.ts` (AppendLog + Snapshot unit)
- `packages/cnk/tests/singleton-lock.test.ts` (atomic-mkdir lock + stale heal)
- `packages/cnk/tests/boot-replay.test.ts` (cold replay perf + crash recovery scenarios §11)
- `packages/cnk/tests/compaction.test.ts` (atomic rename + crash safety)
- `packages/cnk/tests/soak/1m-seq-updates.test.ts` (long-running, mark `slow`)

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
| Compaction critical section (100k → 10k live records) | < 50ms |
| Snapshot write (100k records) | < 200ms |

### §11.3 Bun parity

- Full `packages/cnk` test suite runs under `bun --bun run vitest`. Required: **0 failures attributable to SQLite/native bindings** (the 88 baseline failures per memory must go to 0).
- Daemon spawn path under Bun without `CNK_NODE_PATH` — verified by spawn test.
- File watcher tests on macOS local + Linux CI.

### §11.4 Soak (slow, optional but recommended)

- 1M seq updates in one daemon process; periodic random crash/restart via test harness; final projection compared against shadow in-memory model.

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

## §14 Open questions for Opus 4.7 spec review

The Opus 4.7 review (per autonomous-execution-state.md phase 1) should specifically pressure-test:

1. **§5.3 atomic-mkdir lock** — is `fs.mkdir({recursive:false})` actually POSIX-atomic on **all filesystems Bun targets** (APFS, ext4, NTFS via WSL, btrfs)? Or only POSIX-atomic on POSIX FS, with edge cases on networked / non-POSIX?
2. **§6 fsync timer accuracy** — Bun's `setInterval(200ms)` jitter under daemon load. Worst-case drift before sync?
3. **§7.2 compaction critical section** — does in-memory projection materialization actually fit in < 50ms for 100k subs? Need cost model.
4. **§8.1 boot replay invalid-interior-record** — should we offer auto-repair-with-warn instead of `--repair` flag (lower ops friction)? Or is hard-fail the right default?
5. **§10.3 spawn.ts changes** — does dropping `proper-lockfile` ALSO simplify the cnkd.json + cnkd.sock + cnkd.lock three-piece heal logic from PR #424? Or is the lockdir replacement orthogonal?
6. **§11.4 soak test** — should it be a merge-gate or follow-up? 1M updates × random crash is slow; CI minute cost vs. signal.
7. **Signing-key BLOB serialization** — base64 in JSONL line vs `tweetnacl.util.encodeBase64` specifically — encoding library choice (sodium / nodejs Buffer / tweetnacl-util)?
8. **What's missing entirely** — Codex's audit covered 8 questions; this spec's design surface is larger. What gaps?

---

## §15 References

- `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnk_stale_daemon_registry_pr424_2026_05_14.md` — PR #424 context (the workaround this spec eliminates)
- `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnkcli_storage_rearch_brainstorm_2026_05_14.md` — brainstorm trail
- Codex CLI source (reference impl): `codex-rs/message-history/src/lib.rs`, `codex-rs/rollout/src/session_index.rs`
- Existing event-protocol spec (superseded portion): `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md` §4.5–§4.6
- Autonomous execution state: `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md`
