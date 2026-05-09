# cnk Notify-Required Zero-Token-Burn Design

Date: 2026-05-09
Status: DESIGN
Branch: `feat/cnk-notify-required` (off `main` HEAD `3b10079`)
Related rules: `feedback_orchestrator_zero_token_burn_during_subagent_2026_05_09`, `feedback_use_notify_not_wakeup_2026_05_09`
Prior failed spec: `494cb05` (force-pushed off; rejected as "not good enough" with no specific objection — re-derives from research base only)

## §1 Problem

`packages/cnk/src/mcp/tool-defs.ts:54-119` dispatch description states:

> CANONICAL TERMINAL DELIVERY = `notify[]` (push) … Caller burns ZERO model tokens between dispatch and terminal … Use `tail` ONLY for human/CLI debugging — orchestrators MUST NOT poll.

But the schema enforces no such thing:

- `inputSchema.required = ['intent', 'agent']` (line 118) — `notify` absent from required[]
- `validateDispatchInput` (line 9) does no notify check
- CLI `cli/dispatch.ts:43-46` accepts dispatch without `--notify-file`/`--notify-exec`
- Result: orchestrator descriptions are advisory prose; runtime accepts polling-shaped dispatches

Additionally, `NotifyTarget` type (`event-protocol/types.ts:21-25`) and tool-def schema oneOf (`tool-defs.ts:101-108`) advertise four kinds (`file|fifo|exec|http`), but only **two** are wired:

- `event-protocol/drivers/` ships `file.ts` + `exec.ts` only — no fifo or http drivers
- `mcp-tools/subscribe.ts:25` `VALID_KINDS = {file, exec}` — fifo + http rejected at validator
- `validateTarget` lines 33+36 contain branches for fifo + http that are **unreachable** (gated by `VALID_KINDS` set check above)
- MCP tool schema lies about http support: callers passing `{kind:'http', url}` hit `invalid target.kind; expected one of file|exec`

## §2 Goal

Make zero-token-burn architecturally enforced — not advisory. Drop dead schema branches that mislead callers.

Non-goal: removing `tail` (kept as diagnostic tool). Non-goal: implementing fifo/http drivers (out of scope).

## §3 Current state (verified 2026-05-09 on `main` HEAD `3b10079`)

Wired delivery surfaces:
- `{kind:'file', path}` — atomic write CE JSON to file → driver `event-protocol/drivers/file.ts`
- `{kind:'exec', cmd, args?, env?}` — spawn cmd w/ CE on stdin → driver `event-protocol/drivers/exec.ts`

Validation boundaries:
- `mcp/tool-defs.ts:9` `validateDispatchInput` — strips `_*` keys, no notify check
- `mcp-tools/subscribe.ts:27-49` `validateTarget` — accepts file+exec; fifo+http branches unreachable

Transports invoking validation:
- MCP shim (`mcp/shim.ts:22`)
- daemon RPC (`daemon/handlers.ts:20`)
- CLI dispatch (`cli/dispatch.ts:25-46`)

All three reach `validateDispatchInput` — single canonical boundary. Tightening it covers all transports.

## §4 Design

### §4.1 Required `notify[]` on dispatch

**Schema change** (`mcp/tool-defs.ts:118`):
```ts
required: ['intent', 'agent', 'notify']
```

Plus `notify.minItems: 1` to reject empty array at JSON-schema layer.

**Validator change** (`mcp/tool-defs.ts:9` `validateDispatchInput`):
```ts
const cleaned: Record<string, unknown> = {}
for (const k of Object.keys(args)) {
  if (!k.startsWith('_')) cleaned[k] = args[k]
}
if (!Array.isArray(cleaned.notify) || cleaned.notify.length === 0) {
  throw new Error('notify[] required: pass at least one NotifyTarget — orchestrators MUST use push delivery (file or exec); see docs/superpowers/specs/2026-05-09-cnk-notify-required-zero-token-burn-design.md')
}
return cleaned as unknown as DispatchInput
```

JSON-schema `minItems` covers MCP clients that pre-validate; runtime check covers UDS/CLI callers that bypass schema.

### §4.2 CLI hard-error

`cli/dispatch.ts:25-36` — augment usage message + early exit when neither `--notify-file` nor `--notify-exec` nor `--input-json` supplies notify[]:

```ts
if (!args['notify-file'] && !args['notify-exec'] && !args['input-json']) {
  process.stderr.write(
    '--notify-file <path> or --notify-exec <cmd> required.\n' +
    'cnk dispatches MUST commit to a push-delivery target (zero-token-burn architecture).\n' +
    'For ad-hoc shell use: --notify-file /tmp/cnk-out-$$.json then `cat` the file post-done.\n',
  )
  return 1
}
```

`--input-json` escape hatch retained: caller serializes own payload + must include `notify` (validator catches empty/missing at the daemon side).

### §4.3 Drop dead schema kinds

**Type union** (`event-protocol/types.ts:21-25`):
```ts
export type NotifyTarget =
  | { kind: 'file'; path: string }
  | { kind: 'exec'; cmd: string; args?: string[]; env?: Record<string, string> }
```

**Tool-def oneOf** (`tool-defs.ts:101-108`) — drop fifo + http entries:
```ts
items: {
  type: 'object',
  oneOf: [
    { properties: { kind: { const: 'file' }, path: { type: 'string' } }, required: ['kind', 'path'] },
    { properties: { kind: { const: 'exec' }, cmd: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, env: { type: 'object' } }, required: ['kind', 'cmd'] },
  ],
}
```

**validateTarget** (`mcp-tools/subscribe.ts:33-46`) — remove unreachable branches:
```ts
if (obj.kind === 'file') {
  const tp = t as { kind: string; path?: unknown }
  if (typeof tp.path !== 'string') throw new Error('target.path must be a string')
} else if (obj.kind === 'exec') {
  const te = t as { kind: string; cmd?: unknown }
  if (typeof te.cmd !== 'string' || te.cmd.length === 0) throw new Error('exec target.cmd required')
  if (te.cmd.startsWith('./') || te.cmd.includes('..') || (te.cmd.includes('/') && !isAbsolute(te.cmd))) {
    throw new Error('exec cmd must be absolute path or PATH-resolvable name')
  }
}
```

(VALID_KINDS already `{file, exec}` — unchanged.)

### §4.4 Description rewrite (`tool-defs.ts:54-59` + 90-100)

Update dispatch tool-def description from "CANONICAL TERMINAL DELIVERY = notify[]" prose to reflect the required-not-recommended schema:

```text
Spawn a subagent in the named coding-agent. Non-blocking: returns {subagentId} immediately; the daemon runs the worker in a detached pump.
TERMINAL DELIVERY: caller MUST pass at least one NotifyTarget in `notify[]` (push). The daemon writes a CloudEvents terminal envelope to each on `done`/`error`. Caller burns ZERO model tokens between dispatch and terminal — the inbound channel is owned by the harness/OS (file write or exec spawn).
Echo `parentContext` ({harness,sessionId,callId,...}) so the terminal envelope can be correlated by the harness wake-hook.
Use `tail` ONLY for human/CLI debugging or when streaming progress to a TTY — orchestrators MUST NOT poll.
```

Update notify[] property description to remove "Recommended for ALL non-debug callers — replaces tail-polling" (now redundant — required) and reflect 2-kind reality:

```text
Per-dispatch transient subscriptions (oneShot, filtered to terminal events of this subagent). Required: at least one entry.
Each entry is a NotifyTarget:
- {kind:"file", path:"/abs/inbox.ndjson"} (append CE envelope)
- {kind:"exec", cmd:"/abs/hook", args?:string[], env?:Record<string,string>} (spawn cmd with envelope on stdin)
cmd must be absolute or PATH-resolvable; relative paths and `..` are rejected.
```

### §4.5 Tail (diagnostic) — unchanged

`tail` MCP tool, daemon RPC, and CLI binary all retained. Description already says "DEBUG / CLI-streaming use only" — keep as-is. No code changes.

## §5 Tests

### §5.1 New unit tests

`tests/unit/event-protocol/dispatch-validate-notify.test.ts` (extend or new file):
- `validateDispatchInput` rejects missing `notify` → error msg matches `/notify\[\] required/`
- `validateDispatchInput` rejects empty `notify: []`
- `validateDispatchInput` accepts `notify: [{kind:'file', path:'/tmp/x.json'}]`
- `validateDispatchInput` accepts `notify: [{kind:'exec', cmd:'/abs/hook'}]`
- `validateTarget` rejects `{kind:'fifo', path:'/x'}` w/ existing error msg `/expected one of file\|exec/`
- `validateTarget` rejects `{kind:'http', url:'http://x'}` w/ existing error msg

`tests/cli-dispatch-fields.test.ts` (extend):
- CLI exits 1 + stderr contains `--notify-file or --notify-exec required` when neither passed
- CLI accepts `--notify-file /tmp/x.json`
- CLI accepts `--notify-exec /usr/bin/true`

### §5.2 Existing test migration

Helper at `tests/helpers/notify.ts`:
```ts
import { join } from 'node:path'
import type { NotifyTarget } from '../../src/event-protocol/types.js'
export function makeNotifyForTest(tmpdir: string, suffix = ''): NotifyTarget[] {
  return [{ kind: 'file', path: join(tmpdir, `cnk-test${suffix}.json`) }]
}
```

Files to update (each currently dispatches without notify or via shape that no longer validates):

| file | edit type |
|------|-----------|
| `tests/cli-dispatch.test.ts` | inject `--notify-file` arg |
| `tests/cli-dispatch-fields.test.ts` | + cases for missing notify error |
| `tests/daemon-dispatch-validate.test.ts` | every passing-case payload gains `notify` |
| `tests/dispatch.audit.test.ts` | dispatch payload gains `notify` |
| `tests/protocol-smoke.test.ts` | dispatch payload gains `notify` |
| `tests/tier3-mcp-transport.test.ts` | dispatch payload gains `notify` |
| `tests/stdio-validate.test.ts` | dispatch payload gains `notify` |
| `tests/c1-out-of-process-spawn.test.ts` | dispatch payload gains `notify` |
| `tests/subagent-survival.test.ts` | dispatch payload gains `notify` |
| `tests/re-attach.test.ts` | dispatch payload gains `notify` |
| `tests/unit/dispatch-cancel.test.ts` | dispatch payload gains `notify` |
| `tests/unit/event-protocol/dispatch-notify.test.ts` | should already pass; verify |
| `tests/integration/event-protocol-mvp.test.ts` | verify already-notify-aware |
| `tests/integration/phase-b-e2e.test.ts` | verify already-notify-aware |
| `tests/live-claude-code.test.ts` | dispatch gains notify-file → assert CE delivery |
| `tests/live-opencode.test.ts` | as above |
| `tests/live-codex.test.ts` | as above |
| `tests/live-antigravity.test.ts` | as above |
| `tests/live-gemini.test.ts` (if exists) | as above |

Live smoke tests gain a meaningful side benefit — they now assert notify-file delivery end-to-end instead of relying on tail polling.

### §5.3 Acceptance criteria

- `npm run typecheck` clean
- `npx vitest run` green (excluding live + race-28 baseline flake)
- `CNK_LIVE_SMOKE=1 npx vitest run tests/live-claude-code.test.ts` green w/ notify-file CE delivered
- `node packages/cnk/dist/cli.js dispatch --intent x --agent claude-code` (no --notify-*) → exit 1 + stderr `--notify-file or --notify-exec required`
- `node packages/cnk/dist/cli.js dispatch --intent x --agent claude-code --notify-file /tmp/cnk-smoke.json` → returns `{subagentId}` + file populated on done
- MCP `mcp__cnk__dispatch` w/o notify → returns `isError:true` w/ `notify[] required` text

## §6 Migration

cnk is private workspace v0.0.0; not on npm (per memory `project_chanakya_legacy_decom_shipped_2026_05_09`). No external callers — breaking change tolerable. No version bump beyond what `Unreleased` CHANGELOG already implies.

In-tree call-sites surveyed via `grep -rn "client.call('dispatch'" + "validateDispatchInput"`: only test files dispatch; production code has no internal cnk-dispatch loop. All migration cost is test-side mechanical edits.

## §7 Out of scope

- Implementing fifo + http drivers (drop dead types instead; future PR if needed)
- Removing `tail` MCP tool / daemon RPC / CLI binary (kept as diagnostic per user direction)
- Changing default exec/file path conventions (caller decides target)
- Hardening shim CallToolRequestSchema whitelist (orthogonal; future PR if drift becomes risk)
- CC Channels / native client push optimization (separate spec; not blocking)

## §8 Risks

| risk | likelihood | mitigation |
|------|-----------|------------|
| Test migration miss → live smoke breaks silently | medium | run full vitest + CNK_LIVE_SMOKE for at least one adapter before merge |
| Type union shrink breaks downstream import sites | low | grep `'fifo'\|'http'` against `event-protocol/types.ts` consumers; type checker catches at compile |
| CLI hard-error breaks ad-hoc shell dogfood scripts | low | doc workaround in stderr msg (`--notify-file /tmp/...`) |
| Schema `minItems:1` not honored by older MCP clients | low | runtime validator catches at daemon — defense in depth |
| Shim still routes unknown tool names | known | out of scope per §7 |

## §9 Acceptance criteria (consolidated)

1. `notify` is required + min 1 entry at MCP tool-def schema, daemon validator, CLI surface
2. `NotifyTarget` union has only `file|exec` variants
3. Tool-def oneOf advertises only `file|exec` kinds
4. `validateTarget` has only file+exec branches (fifo/http branches gone)
5. `tail` (MCP tool + daemon RPC + CLI binary) unchanged
6. Tests green: typecheck + vitest + live smoke (≥1 adapter)
7. CHANGELOG `Unreleased` gains entry: `cnk dispatch now requires non-empty notify[] — zero-token-burn architecturally enforced; dropped dead fifo/http NotifyTarget kinds`
8. Memory `feedback_orchestrator_zero_token_burn_during_subagent_2026_05_09` updated to note rule is now code-enforced not advisory
