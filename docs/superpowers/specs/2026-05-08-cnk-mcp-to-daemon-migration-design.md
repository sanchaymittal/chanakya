# cnk: MCP → Daemon + Thin-CLI Migration — Design

**Date:** 2026-05-08
**Status:** Draft, awaiting user review
**Scope:** Single-host. v1 = POSIX (macOS + Linux); Windows = future.
**Predecessor:** `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md` (event protocol MVP, shipped PR #389).

## 1. Problem

cnk currently exposes its surface (`dispatch / tail / cancel / subscribe / unsubscribe / list_subscriptions / sub_ping / rotate_signing_key`) only as MCP tools served by `cnk serve` (stdio MCP). Three pain points:

1. **Stability.** MCP server crashes / schema-cache staleness / host disconnect drop in-flight runs. Lifecycle is tied to a single Claude Code session.
2. **Architecture mismatch.** cnk runs cannot outlive the host that started them, cannot be triggered from cron / CI / scripts, and cannot be addressed by non-MCP-speaking agents (Cursor, Codex CLI, Gemini CLI, OpenCode, Antigravity).
3. **Ergonomics.** MCP forces tool schemas into every orchestrator system prompt, and tail polling injects JSONL into context. Out-of-band file-based delivery is cheaper for the orchestrator.

## 2. Goals

- Single-host scope; multi-host out of scope, but design must not preclude it.
- One process model: `cnk` (CLI) talks to `cnkd` (daemon, same binary) over UDS.
- All current MCP tools remain available, byte-for-byte schema-compatible, via a thin MCP shim.
- Shell / cron / CI can drive cnk: `cnk dispatch ... | jq`, exit codes, machine-readable JSON.
- Other coding agents (Cursor, Codex CLI, etc.) can call `cnk dispatch` without speaking MCP.
- Subagents survive daemon crashes; durable event log (JSONL) is the source of truth for tail.

## 3. Non-Goals

- No multi-tenant auth, no remote network listener, no TLS.
- No new event-protocol features. The protocol shipped in PR #389 stays as-is.
- No Windows support in v1 (UDS uses named pipes there; address in v2).
- No gRPC. No Protobuf toolchain dependency.

## 4. Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  cnk (single binary)                                                │
│                                                                    │
│  ┌──────────────┐     UDS NDJSON-RPC 2.0      ┌────────────────┐  │
│  │  cnk dispatch│ ────────────────────────────▶│                │  │
│  │  cnk cancel  │                              │                │  │
│  │  cnk sub     │                              │                │  │
│  │  cnk rotate  │                              │  cnk daemon    │  │
│  │  cnk tail    │ ─────┐                       │                │  │
│  │  cnk usage   │      │ (no RPC; reads files) │  • SQLite      │  │
│  │  cnk status  │      │                       │  • event broker│  │
│  └──────────────┘      │                       │  • GC tick     │  │
│         ▲              ▼                       │  • signing keys│  │
│         │      ~/.cnk/subagents/<id>.jsonl     │  • adapter pool│  │
│         │      (chokidar watch)                │                │  │
│         │                                      └────────┬───────┘  │
│         │                                               │          │
│         │  MCP tool call → JSON-RPC                     │          │
│  ┌──────┴───────┐                                       │          │
│  │  cnk serve   │ ──────────────────────────────────────┘          │
│  │  (MCP shim)  │                                                  │
│  └──────────────┘                                                  │
└────────────────────────────────────────────────────────────────────┘

State directory (~/.cnk/):
  cnkd.sock       UDS endpoint (created by daemon, mode 0600)
  cnkd.json       {pid, version, sockPath, startedAt}  — version handshake
  cnkd.lock       advisory flock for spawn races
  cnkd.log        daemon stderr (append-mode)
  cnk.db          SQLite (subagents, subscriptions, signing keys)
  subagents/<id>.jsonl   per-run durable event log (unchanged)
```

## 5. Components

Each unit lives in its own subtree. File counts/sizes are estimates for the spec; the implementation plan refines.

### 5.1 `cnk/src/daemon/` — daemon module

Owns: SQLite handle (WAL mode), event broker, pubsub, sequencer, JSONL emit, sub-store, hmac signing, GC tick, adapter pool. Exports:

```ts
export async function startDaemon(opts: { socketPath: string; cwd?: string }): Promise<DaemonHandle>
export interface DaemonHandle { close(): Promise<void>; address: string }
```

`startDaemon` listens on the UDS, registers JSON-RPC handlers, starts the GC tick, and recovers any unfinished subagents (re-attach by PID from SQLite).

**Migration source:** the bulk of this code is *extracted* from `cnk/src/stdio-server.ts` and `cnk/src/event-protocol/*` (the MVP shipped in PR #389 wired event protocol inline into the MCP server). This extraction is the dominant LOC of the migration; the new daemon entry point is small.

### 5.2 `cnk/src/rpc/` — UDS framing + JSON-RPC dispatch

NDJSON framing: one JSON-RPC 2.0 frame per line, `\n` terminated. No Content-Length envelope. UTF-8. Errors use JSON-RPC error objects with cnk-specific data field:

```json
{"jsonrpc":"2.0","id":7,"error":{"code":-32001,"message":"adapter unavailable","data":{"adapter":"gemini","reason":"quota"}}}
```

Method names mirror current MCP tool names 1:1: `dispatch`, `tail` (control-only — no streaming over RPC), `cancel`, `subscribe`, `unsubscribe`, `list_subscriptions`, `sub_ping`, `rotate_signing_key`.

### 5.3 `cnk/src/cli/` — CLI subcommands

Each subcommand is one file. Subcommands fall into two classes:

| Subcommand | Class | Mechanism |
|---|---|---|
| `dispatch` | write | open UDS, send `dispatch`, print `subagentId` |
| `cancel` | write | open UDS, send `cancel` |
| `sub create/delete/list` | write/read | open UDS |
| `sub ping` | write | open UDS |
| `rotate` | write | open UDS |
| `tail <id>` | read | chokidar-watch JSONL, pretty-print events; `--json` for raw |
| `usage --runId` | read | open SQLite read-only, no daemon |
| `status [<id>]` | read | open SQLite read-only, no daemon |
| `daemon [start\|stop\|status]` | admin | spawn / signal / inspect |
| `serve` | admin | run MCP shim |

Read-only commands never start the daemon. Write commands auto-spawn (see §6.1).

### 5.4 `cnk/src/mcp/` — MCP shim (replaces today's `stdio-server.ts`)

Thin translator. Reads MCP frames (Content-Length envelope), translates `tools/list` and `tools/call` to JSON-RPC over UDS, writes MCP frames back. **Tool names and JSON Schemas are preserved byte-for-byte** — this is an invariant for backwards compatibility (see §9).

Estimated size: ~80–120 lines. Contains zero business logic.

### 5.5 `cnk/src/client/` — internal UDS client

Shared by `cli/` subcommands and `mcp/` shim. Handles: connect, auto-spawn, version handshake (read `cnkd.json`, refuse mismatched daemon), reconnect on `ECONNRESET`. Exposes typed methods one per JSON-RPC method.

## 6. Data Flow & Lifecycle

### 6.1 Daemon auto-spawn (write commands only)

```
1. flock(~/.cnk/cnkd.lock, exclusive, timeout=2s)
2. read ~/.cnk/cnkd.json if present
3. if {pid alive AND version matches AND socket connectable}:
     release flock; proceed to send RPC
4. else:
     a. if pid alive but version mismatch: signal graceful shutdown (§6.6), wait up to 30s, SIGKILL on timeout.
     b. fork+detach `cnk daemon`; child writes cnkd.json after listen().
     c. parent polls cnkd.json + socket connectable, max 3s.
5. release flock; proceed to send RPC.
```

Single-flight via flock — two concurrent `cnk dispatch` calls do not race-spawn two daemons.

### 6.2 Subagent supervision across daemon death

Daemon spawns each subagent process with `detached: true` + `setsid` so subagents survive a daemon crash or restart. Subagents continue to write `~/.cnk/subagents/<id>.jsonl` regardless of daemon state. The daemon stores `(subagentId, pid, adapter, startedAt)` in SQLite. On daemon respawn:

- Re-load active subagent rows from SQLite.
- For each, `kill(pid, 0)` to check liveness.
- If alive: re-attach as supervisor (no I/O re-streaming — JSONL is the truth; daemon just owns cancel + final terminal-event sealing).
- If dead but no terminal event in JSONL: emit synthetic `terminal{reason:"daemon-crash-recovery"}` and seal.

### 6.3 Tail (read path)

`cnk tail <id>` opens `~/.cnk/subagents/<id>.jsonl`, replays existing lines, then chokidar-watches for appends. No daemon round-trip. Survives daemon crash. `--follow` (default) streams until terminal event; `--once` exits at EOF.

### 6.4 Subscribe (push notifications, daemon-only)

Already shipped in PR #389. After migration: daemon owns the sub-store + transient-sub GC + HMAC signing keys + driver fan-out (file/exec). CLI `cnk sub create` writes to daemon, daemon executes subscription side-effects. No change to envelope shape (CE 1.0 + traceparent + HMAC remains).

### 6.5 MCP shim (parallel surface)

`cnk serve` connects to the daemon (auto-spawning if needed) and stays connected for the lifetime of the orchestrator session. Each MCP `tools/call` becomes one JSON-RPC call. `tools/list` returns the preserved tool definitions.

### 6.6 Daemon graceful shutdown

On SIGTERM, daemon:
1. Stops accepting new UDS connections.
2. Continues handling in-flight RPCs.
3. Lets active subagents continue running (they survive via setsid + detached, see §6.2).
4. Flushes SQLite WAL, closes the socket, removes `cnkd.sock` and `cnkd.json`, exits 0.
5. If still running after 30s, parent caller escalates to SIGKILL.

A respawning client therefore sees a clean state directory and a fresh daemon. In-flight subagents reconnect on next daemon start via the §6.2 re-attach path.

## 7. Error Handling

| Failure | CLI behavior | Daemon behavior |
|---|---|---|
| Daemon not running, write cmd | auto-spawn (§6.1); on spawn failure, exit 2 with stderr msg | n/a |
| Daemon not running, read cmd | proceed (SQLite/JSONL only) | n/a |
| UDS connect refused after spawn | exit 2 `cnk: daemon failed to start, see ~/.cnk/cnkd.log` | n/a |
| Daemon version mismatch | SIGTERM old, respawn new; log to stderr | log own version + pid |
| Adapter unavailable (quota etc.) | exit 3 with structured JSON error on stderr | return JSON-RPC error code -32001 |
| Subagent crashed mid-run | tail returns synthetic terminal | emit terminal event on respawn re-attach |
| Daemon crash mid-dispatch | subagent survives (setsid); CLI sees `ECONNRESET`, exits 4 | n/a |
| Concurrent first-call spawn race | flock serializes; second caller observes existing daemon | n/a |
| chokidar fs.watch flake on macOS | falls back to polling automatically | n/a |
| Double-fire of transient sub on daemon respawn | dedup via CE-id (event protocol §7) | n/a |

Exit codes: `0` ok, `1` user error (bad args), `2` daemon unavailable, `3` adapter error, `4` connection lost, `5` version mismatch unresolvable.

## 8. Testing

| Test | Mechanism |
|---|---|
| Daemon module unit tests | `startDaemon({ socketPath: tmpdir })`, in-process; existing event-protocol tests carry over once extracted |
| RPC framing (NDJSON) | round-trip JSON-RPC frames over a paired UDS in tmpdir |
| Auto-spawn race | spawn N concurrent `cnk dispatch` mock-adapter calls; assert exactly one daemon, one `cnkd.json` |
| Version-skew handling | start v1 daemon, run v2 client; assert SIGTERM + respawn + `cnkd.json` updated |
| Subagent survival across daemon kill | dispatch mock, SIGKILL daemon, restart daemon, assert re-attach + terminal sealed |
| Tail without daemon | start daemon, dispatch, kill daemon, `cnk tail` continues from JSONL |
| MCP shim parity | drive shim with recorded MCP frames from current `cnk serve`; assert byte-for-byte responses match (frozen golden file) |
| Read-only commands daemonless | `cnk usage` and `cnk status` succeed with daemon down |

The MCP-shim parity test is the load-bearing backcompat check: it freezes the current tool list/schemas as a golden file and fails any divergence.

## 9. Backwards Compatibility — Invariant

> The MCP shim must expose `mcp__cnk__dispatch`, `mcp__cnk__tail`, `mcp__cnk__cancel`, `mcp__cnk__subscribe`, `mcp__cnk__unsubscribe`, `mcp__cnk__list_subscriptions`, `mcp__cnk__sub_ping`, and `mcp__cnk__rotate_signing_key` with **identical names and identical JSON Schemas** to the pre-migration server. Tested by golden-file parity (§8).

Existing skills, saved memories, and external orchestrators that reference these tool names continue to work unchanged.

## 10. Migration Phasing (single PR, two commits)

**Commit (a) — extract daemon module, dual-mode `stdio-server`:**
- Move `event-protocol/`, `tools/`, `mcp-tools/`, adapter pool out of `stdio-server.ts` into `daemon/` module exposing `startDaemon()`.
- `stdio-server.ts` keeps working: instead of holding state inline, it imports `daemon/` and runs it in-process, calling handlers directly (no UDS yet).
- All 366 existing tests must pass unmodified.

**Commit (b) — UDS surface + thin MCP shim + new CLI subcommands:**
- Add UDS listener in `daemon/`. Add `cnk/src/rpc/`, `cnk/src/cli/`, `cnk/src/client/`.
- Replace `stdio-server.ts` with a thin shim in `cnk/src/mcp/` that translates MCP → UDS-JSON-RPC.
- Add new CLI subcommands (`dispatch`, `cancel`, `sub`, `tail`, `status`, `daemon`).
- Add new tests (§8).

This is one PR. Two commits inside the PR keep the diff reviewable.

## 11. Risks

- **Version skew between binary and running daemon.** Mitigated by `cnkd.json` handshake + auto-respawn (§6.1, §7). Risk if daemon is mid-dispatch when version-skew is detected; mitigation = graceful shutdown drain (§6.6) with 30s timeout, then SIGKILL. Subagents survive the daemon transition via setsid + detached and re-attach on respawn.
- **macOS APFS `fs.watch` flakiness on the JSONL path.** Mitigated by chokidar's automatic polling fallback.
- **Windows incompatibility.** UDS uses named pipes on Windows — flag as v1 = POSIX only; revisit in v2.
- **Daemon crash mid-dispatch double-firing transient subs.** Already addressed by event-protocol §7 CE-id dedup; reaffirm in spec.
- **Tool-schema drift during migration.** Mitigated by the MCP-shim golden-file parity test (§8). Any change to a tool's `inputSchema` requires updating the golden file as a deliberate, reviewable diff.
- **Adapter pool ownership.** Today adapters are stateless functions per call. Daemon caches no adapter state; this stays unchanged. Risk is zero today but flag in the plan to keep this property.
- **Stale `cnkd.sock` left after crash.** On startup, daemon `unlink`s any existing socket if no live PID matches `cnkd.json`.

## 12. Out of Scope (post-migration follow-ups)

- HTTP-over-UDS (curl-friendly debugging surface). Tracked separately.
- Remote / multi-host cnk. Tracked in event-protocol post-MVP roadmap.
- Windows support. v2.
- Auth / multi-tenant. Out of single-host scope by user decision.

## 13. Open Questions

None. All AskUserQuestion gates closed; remaining nuances decided in §6 / §7 / §10.
