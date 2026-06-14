# Audit 02 — Architecture & the Path to "Perfect"

**Date:** 2026-06-14
**Method:** Read-only architecture map (mechanical extraction by a subagent) with every load-bearing claim re-verified against source this session — dependency direction, trust boundary, socket permissions, dispatch flow. Nothing is asserted from prior memory or commit messages. Build + full suite green this session (build exit 0; **1017 passed / 11 skipped / exit 0**).

This PR also *implements* two of its own headline recommendations: the MCP shim is removed (product surface = daemon + CLI + TUI) and the model catalog becomes runtime-overridable. See §5.

---

## Verdict

The core is a **well-architected daemon-first system** — a genuine strength, not marketing. One source of truth (the daemon), thin clients over a Unix-domain-socket RPC, durable-first events, and a clean adapter abstraction. It is held back from "perfect" by **two structural layering violations** that the single-package distribution story will keep tripping over until they are fixed.

| Dimension | State |
|---|---|
| Runtime model (daemon + thin clients) | ✅ Strong |
| Trust boundary & socket security | ✅ Strong (verified) |
| Event durability & crash recovery | ✅ Strong |
| Adapter abstraction | ✅ Strong |
| **Package layering** | ⚠️ **Inverted in two places (P1)** |
| Package/dir naming | ⚠️ Minor friction (P2) |

---

## 1. What the architecture is (verified)

```
adapters ─┐
event ────┼─► (lower layers, no upward deps)
storage ──┘
runtime ──► transport (UDS server/client), boot, state paths
daemon ───► RPC handlers, dispatch engine, CLI, TUI   ◄── depends on all of the above
clients ──► client SDK + TUI talk to the daemon over UDS
```

- **Daemon-first.** The CLI, TUI, and external callers are thin clients over one UDS-RPC daemon. RPC methods are registered in one table: `dispatch`, `tail`, `cancel`, `subscribe`, `unsubscribe`, `list_subscriptions`, `sub_ping`, `rotate_signing_key` ([handlers.ts:21-30](packages/daemon/src/daemon/handlers.ts:21)).
- **Trust boundary is real.** The dispatch contract strips *all* underscore-prefixed internal fields before they reach the engine ([dispatch-contract.ts:105](packages/daemon/src/execution/dispatch-contract.ts:105)) and validates `intent`, `agent ∈ SUPPORTED_ADAPTERS`, canonical absolute `cwd` (no `..`/symlink escape), `permissionMode`, `sandboxMode`, `effort`, and a **required push `notify[]`** ([dispatch-contract.ts:16-121](packages/daemon/src/execution/dispatch-contract.ts:16)).
- **Socket security is real.** The UDS server sets `umask(0o077)` *before* `listen()` so the socket is born `0600` — no chmod-after-listen TOCTOU window ([uds-server.ts:59-70](packages/runtime/src/transport/uds-server.ts:59)).
- **Durable-first events.** The broker appends the CloudEvents envelope to JSONL *before* fan-out to subscribers; terminal type `dev.cnk.subagent.terminal.v1` ([envelope.ts:90](packages/event/src/event-protocol/envelope.ts:90), [broker.ts](packages/event/src/event-protocol/broker.ts)).
- **Crash recovery.** On boot, `re-attach` walks the PID store, and for any dead pid with no terminal event it writes a synthetic terminal and prunes the entry ([re-attach.ts:42-73](packages/daemon/src/daemon/re-attach.ts:42)).
- **Out-of-process workers** with a start-gate handshake: the daemon records the child pid, then opens a gate file the child waits on before pumping ([dispatch.ts:564-638](packages/daemon/src/execution/dispatch.ts:564), [worker-entrypoint.ts](packages/daemon/src/execution/worker-entrypoint.ts)).
- **Adapter abstraction.** `AgentAdapter = { name; supportedModels(); start(): AsyncIterable<AgentEvent>; cancel() }` ([adapter.ts:99-104](packages/adapters/src/adapter.ts:99)); 13 provider adapters + `mock` share `HeadlessCliAgentAdapter` for CLI-backed agents ([headless-cli.ts](packages/adapters/src/adapters/headless-cli.ts)).

## 2. Gaps — the path to "perfect" (prioritized, code-anchored)

**P1 — Layering inversion: `runtime` reaches up into `daemon`.**
`packages/runtime/src/runtime/entrypoints.ts:14` resolves `../../../daemon/dist/cli.js` by relative path, while the `daemon` package declares a dependency on `@sanchaymittal/cnk-runtime`. That is a cycle: runtime (a lower layer) knows about daemon's *built output*. The code even concedes the relative path "only holds in the workspace layout where the daemon dir is named `daemon`" ([entrypoints.ts:7-14](packages/runtime/src/runtime/entrypoints.ts:7)). *Perfect:* runtime exposes a hook/locator the daemon registers at boot, or entrypoint resolution moves into the daemon. No lower layer should import a higher one.

**P1 — Cross-package deep test imports.**
`event`, `adapters`, and `runtime` test suites reach into `daemon/src/...` and `storage/src/...` by relative path (e.g. [event/.../subscribe.test.ts:3](packages/event/tests/unit/event-protocol/subscribe.test.ts:3) → `daemon/src/rpc-tools/subscribe.js`; live adapter tests import `daemon/src/execution/{dispatch,tail}.js`). This couples packages that are nominally independent and undermines the single-package bundling story (a package can't be built/tested in isolation). *Perfect:* tests import their own package's public entrypoint; logic shared across packages lives in the lowest package that owns it.

**P2 — Package name ≠ directory.**
The published root `@sanchaymittal/cnk` lives in `packages/daemon/`, not `packages/cnk/`. This is real friction (a `cnk run` against `packages/cnk/dist/bin.js` fails — the bin is at `packages/daemon/dist/bin.js`). *Perfect:* either rename the dir to `packages/cnk`, or split the thin published root from the daemon implementation.

**P2 — TUI lives inside the daemon package.**
~36 TUI files (`render/` 15 + `ui/` 21) sit under `packages/daemon/src/tui/`, inflating the daemon. It is internally clean (no cross-package imports), so extraction is low-risk — but weigh it against the single-package bundle goal (fewer packages is also a virtue).

**P3 — "tools" naming residue.** The RPC subscription/signing handlers were MCP-shaped; this PR renames `mcp-tools/` → `rpc-tools/`, but the 8-method surface and `sub_ping`/`rotate_signing_key` framing can be revisited now that MCP is gone.

## 3. The "perfect architecture" in one line

Strict acyclic layering — `adapters | event | storage` → `runtime` → `daemon` → `clients` — with **no upward imports**, every package testable through its public entrypoint, the published root decoupled from the daemon implementation, and the model catalog as a runtime-overridable subsystem (done in §5). The runtime model itself is already right; the work is enforcing the boundaries the design already implies.

## 4. Non-goals / already closed

Retry, managed worktrees, and delta streaming landed in #450 and were verified live in prior sessions; they are not re-litigated here.

## 5. What this PR implements

- **Removes the MCP shim entirely.** Deletes `packages/daemon/src/mcp/{shim,tool-defs}.ts`, the `serve` CLI command ([cli.ts](packages/daemon/src/cli.ts)), the `@modelcontextprotocol/sdk` dependency, and the three MCP test artifacts. Product surface is now **daemon + CLI + TUI**. The subscription/signing handlers (real daemon RPC, not MCP) are kept and the misleading `mcp-tools/` directory is renamed to `rpc-tools/`.
- **Makes the model catalog runtime-overridable.** The built-in TS catalog (`BUILTIN_ADAPTER_MODEL_CATALOG`) is now deep-merged with an optional JSON override at `$CNK_CATALOG` (default `~/.cnk/catalog.json`). Per adapter the override may change `defaultModel` and/or fully replace the `models` list; invalid entries are dropped, malformed files fall back to built-in with a warning. JSON only — **no code is executed**, so an untrusted override cannot run in the daemon. New unit coverage in `catalog-override.test.ts`. This is the freshness escape hatch: operators patch model drift without forking source.

## 6. Deferred to follow-up issues

- P1 layering fixes (runtime→daemon inversion; cross-package test imports).
- P2 `packages/daemon` → `packages/cnk` rename (or root/daemon split).
- Optional TUI extraction (weigh against single-package bundle).
