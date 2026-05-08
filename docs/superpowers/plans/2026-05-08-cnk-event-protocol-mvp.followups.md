# cnk Event Protocol — Post-MVP follow-ups

After the MVP plan (`2026-05-08-cnk-event-protocol-mvp.md`) lands, write the following plans in this order:

1. **`...-phase-d-http.md`** — `kind=http` driver, structured + binary modes, mandatory HMAC for cross-host, redirect handling, status-code map. Spec §5.5 + §6.2.
2. **`...-phase-e-progress.md`** — `subagent.progress.v1` events, tool-boundary instrumentation in adapters, heartbeat scheduler, `progressMode` per-dispatch knob. Spec §3.3 + §3.5.
3. **`...-phase-f-fifo.md`** — `kind=fifo` driver, PIPE_BUF compliance, EPIPE handling, summary truncation + resultRef substitution. Spec §5.3 + §5.7.
4. **`...-phase-g-replay.md`** — `subagent.dropped.v1` synthetic events, pubsub overflow handling, `startFromSeq` + `includeReplay` in subscribe, JSONL truncation handling. Spec §3.4 + §4.8 + §7.6 + §7.7.
5. **`...-phase-h-conformance.md`** — `@chanakya/event-watcher` TS SDK, `@chanakya/event-protocol-tests` conformance runner, JSON Schemas published. Spec §8.
6. **`...-phase-i-tail-deprecation.md`** — Mark `mcp__cnk__tail` deprecated in MCP tool description, document migration path to subscribe + watcher SDK, remove in v2 cycle. Spec §10.1.

Each phase is separable + shippable per spec §10.1.
