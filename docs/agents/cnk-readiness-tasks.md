# CNK Readiness Tasks

This task list comes from the 2026-05-24 readiness audit plus a CNK-delegated
Gemini review. Antigravity delegation was attempted through CNK, but the local
adapter returned `Antigravity sidecar not discovered`; treat that as an
environment blocker to resolve before AG can participate in the loop.

## Delegation Record

- Gemini: `cnk run --agent gemini --model gemini-2.5-flash --format summary ...`
  succeeded and returned a prioritized implementation list.
- Antigravity: `cnk run --agent antigravity --effort medium --format summary ...`
  failed before model work because no sidecar was discovered.

## Adapter Smoke Matrix — 2026-05-25

| Adapter route | Result | Notes |
|---|---:|---|
| `mock` | OK | Returned terminal summary. |
| `gemini --model gemini-2.5-flash` | OK | Returned `GEMINI_OK`. |
| `gemini --model gemini-2.5-pro` | OK | Returned `GEMINI_PRO_OK`. |
| `gemini --effort medium` | FAIL | Returned `Requested entity was not found` before catalog correction. |
| `codex --model gpt-5.5` | OK | Returned `CODEX_OK` with read-only sandbox. |
| `opencode --model opencode/nemotron-3-super-free` | OK | Returned `OPENCODE_NEMOTRON_OK`. |
| `opencode --model opencode/minimax-m2.5-free` | FAIL | Provider returned `Model not found`. |
| `opencode --model opencode/gpt-5.4` | BLOCKED | Local account has no OpenCode payment method. |
| `opencode --model opencode/deepseek-v4-flash-free` | FAIL | Timed out after 180 seconds. |
| `claude-code` | BLOCKED | Local Claude Code auth failed. |
| `antigravity` | BLOCKED | Local Antigravity sidecar was not discovered. |

## P0 — Restore Single-Writer Control-Plane Discipline

Owner area: `packages/daemon`, `packages/event`, `packages/storage`.

Problem: out-of-process workers boot stores and write event-protocol state
directly. That violates the daemon-first contract: the daemon should own
control-plane mutation and singleton-lock protection.

Acceptance criteria:

- Workers no longer mutate control-plane stores directly.
- Terminal envelope emission, sequence advancement, transient subscription
  deletion, and pid cleanup are routed through the daemon or a daemon-owned
  write channel.
- Parallel dispatch tests cover at least two workers finishing concurrently.

Verification:

```bash
npm run build
npm test
CNK_HOME="$(mktemp -d)" cnk run --agent mock --format summary --timeout 10000 'single writer smoke'
```

## P0 — Fix Fresh-State File Modes

Owner area: `packages/runtime`, `packages/storage`, `packages/event`.

Problem: a fresh `CNK_HOME` creates `subagents/` and `events/` as `0755`, and
adapter/CE JSONL files as `0644`, while repo docs require private dirs/files.

Acceptance criteria:

- `CNK_HOME`, `subagents/`, `events/`, and `worker-gates/` are `0700`.
- Top-level control-plane files and all JSONL logs are `0600`.
- Tests assert modes from a real fresh-home dispatch, not only fixture-created
  directories.

Verification:

```bash
TMP_HOME="$(mktemp -d)"
CNK_HOME="$TMP_HOME" cnk run --agent mock --format summary --timeout 10000 'mode smoke'
stat -f '%Lp %N' "$TMP_HOME" "$TMP_HOME/subagents" "$TMP_HOME/events" "$TMP_HOME"/subagents/*.jsonl "$TMP_HOME"/events/*.jsonl
```

## P1 — Make Model Routing Health-Aware

Owner area: `packages/adapters`, `packages/daemon`.

Problem: `gemini` effort routing previously auto-selected `gemini-3.5-flash`,
which failed locally with `Requested entity was not found`; pinned
`gemini-2.5-flash` and `gemini-2.5-pro` succeeded. OpenCode also had a stale
free default: `opencode/minimax-m2.5-free` is now model-not-found, while
`opencode/nemotron-3-super-free` succeeded.

Acceptance criteria:

- Effort-based routing selects only locally healthy/catalog-valid models, or
  falls back with a clear terminal reason.
- Gemini defaults are covered by a smoke test or explicit live-gated check.
- OpenCode defaults are covered by a smoke test or explicit live-gated check.
- Error classification distinguishes model-not-found from generic unknown.

Verification:

```bash
cnk run --agent gemini --effort medium --format summary --timeout 240000 'return ok'
cnk run --agent gemini --model gemini-2.5-flash --format summary --timeout 240000 'return ok'
```

## P1 — Make Daemon Status Truthful And Tests Isolated

Owner area: `packages/daemon`, `packages/runtime`, tests.

Problem: `cnk daemon status` reads `cnkd.json` without checking process/socket
liveness. Some daemon bootstrap tests can write registry state into real
`~/.cnk`.

Acceptance criteria:

- `cnk daemon status` reports stale/dead/unconnectable states accurately.
- Runtime and daemon tests isolate `CNK_HOME` when they write `cnkd.json`.
- Running `npm test` does not change the user's real `~/.cnk/cnkd.json`.

Verification:

```bash
npm test
cnk daemon status
ps -p "$(jq -r .pid ~/.cnk/cnkd.json 2>/dev/null)" -o pid,command 2>/dev/null || true
```

## P1 — Normalize Adapter Permission Semantics

Owner area: `packages/adapters`, dispatch validation, docs.

Problem: research/read-only intent is not consistently enforced across
adapters. Gemini currently uses `--yolo` and allows write/shell tools, while
other adapters map permission/sandbox options differently.

Acceptance criteria:

- A normalized research/read-only mode maps to each adapter's safest available
  non-editing posture.
- Write-capable modes remain explicit and visible in terminal metadata.
- Adapter tests prove the mapped flags/options for Gemini, Codex, Claude,
  OpenCode, and Antigravity.

Verification:

```bash
npm test --workspace @sanchaymittal/cnk-adapters
```

## P2 — Stabilize Verification And Live Readiness Smokes

Owner area: workspace scripts, CI docs.

Problem: the root suite passed on rerun, but initially hit one daemon CLI
timeout. Live provider checks are manual and environment-sensitive.

Acceptance criteria:

- Flaky test order is isolated or fixed.
- `smoke:autonomous` has documented prerequisites and clear skip/fail reasons.
- A readiness command can report mock, Gemini, and Antigravity health without
  leaving stale daemon state.

Verification:

```bash
npm test
npm run smoke:autonomous --workspace @sanchaymittal/cnk-daemon
```
