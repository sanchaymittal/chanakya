# chanakya Context

This file defines repo vocabulary for architecture work. Keep terms stable so
future agents can reason about the same modules without inventing new names.

## Domain Terms

**cnk**

The cross-provider subagent relay. It owns daemon supervision, adapter dispatch,
event logs, notify delivery, and thin CLI/MCP surfaces.

**Bun runtime**

The first-class runtime for `packages/daemon` and `packages/tui`. Daemon boot,
subagent boot, and cnk-internal child processes should be launched through a
Bun-owned runtime module, not through caller-local `process.execPath` policy.

**Adapter**

A provider-specific implementation that can start a coding agent and translate
its events into cnk's canonical event shape. Examples: `gemini`, `codex`,
`antigravity`, `opencode`, `claude-code`.

**Adapter routing**

The model and effort policy that chooses a provider model when callers provide
`agent` plus `effort` rather than a concrete `model`.

**Harness context**

The parent-agent context carried into a subagent dispatch. It includes parent
agent identity, session/call correlation, working directory, routing reason,
and any compact skill information the child needs to behave like the parent.

**Skill manifest**

A compact list of skills the parent agent is using for the task. It should carry
skill names, stable paths, and a short usage note. It should not blindly inline
large skill files unless the caller explicitly opts into that burn.

**Burn accounting**

The token, cost, wall-time, and routing data reported at the end of a harness
run. It should make subagent burn visible without requiring the parent to tail
or parse raw event logs.

**Native subagent route**

A provider-specific fast path used when the parent coding agent and requested
subagent are the same provider, such as Codex parent to Codex subagent. The goal
is less adapter overhead and lower burn when the provider can run a child
directly without a full cross-provider relay.

**Execution**

The lifecycle of a subagent dispatch: validate input, choose model, append the
started event, create notify targets, start the adapter pump, record pid state,
seal exactly one terminal event, and remove pid state on clean exit.

**Runtime**

The code that resolves Bun entrypoints, starts the daemon, starts internal
subagent workers, waits for readiness, and handles runtime-specific process
policy.

**Transport**

The communication mechanism between callers and the daemon. Today this is UDS
JSON-RPC for CLI/cnkcli and stdio MCP as a shim over the same daemon.

**Runtime state**

The `~/.cnk` file layout: socket, daemon registry, singleton lock, JSONL logs,
snapshots, event files, and daemon diagnostics.

**Storage**

The JSONL append-only logs, in-memory projections, snapshots, replay,
compaction, and durability contracts.
