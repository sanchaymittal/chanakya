# Autonomous cnk-via-cnk state — 2026-05-16

This note records the first explicit "build cnk via cnk" verification pass.

## Goal

Use `cnk` itself to launch subagents, switch adapters and models by task
complexity, and record the issues that block full autonomy.

## Routing policy

Current default routing used by the new smoke script in `packages/daemon`:

- `low` → `gemini`
- `medium` → `gemini`
- `high` → `antigravity`, fallback `codex`, fallback `gemini`
- `xhigh` → `antigravity`, fallback `codex`, fallback `gemini`
- `max` → `antigravity`, fallback `codex`

Reasoning:

- `gemini` is the preferred low/medium-effort worker and is already first in
  `PREFERRED_SUBAGENT_ADAPTERS`.
- `antigravity` is the preferred heavy-reasoning route when the sidecar is
  actually available.
- `codex` is the best current heavy-task fallback when `antigravity` is not
  runnable on the machine.

## Verification results

Live runs completed during this pass:

1. `gemini` via `cnk run --agent gemini --effort low ...` succeeded.
2. `antigravity` via the autonomous smoke script at `high` effort succeeded.
3. `codex` via `cnk run --agent codex --model gpt-5.4 ...` succeeded.

## Observed issues on this machine

1. `antigravity` showed an intermittent startup problem before succeeding.
   One direct run failed with:

   `Antigravity sidecar not discovered. Start the Antigravity app/sidecar, then retry cnk.`

   A later `high`-effort smoke succeeded through the same adapter. Treat this
   as a sidecar-discovery reliability issue, not a hard auth failure.

2. `codex` also showed an intermittent environment/runtime problem before a
   later successful run. One direct run failed during reconnect with:

   `no native root CA certificates found`

   A later explicit file-write smoke with `gpt-5.4` succeeded. Treat this as a
   trust-store/runtime issue, not a catalog-routing problem.

3. `gemini` succeeded consistently enough to be the current low/medium default,
   but startup latency is still material. The adapter's documented CLI/system-
   prompt overhead remains an operational cost for autonomous loops.

## Result

The repo now has a live smoke entrypoint:

```bash
cd packages/daemon
npm run smoke:autonomous
```

This is the baseline check to run before depending on cnk-managed autonomy on
any machine. It proves actual launch behavior instead of assuming that auth
files on disk imply the adapter is usable. On this machine, the low and high
routes are operational, and Codex is also usable as an explicit fallback or
adapter-specific probe.
