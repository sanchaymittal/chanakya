# cnk Claude Code statusline integration

**Date:** 2026-05-10
**Status:** Draft (awaiting review)
**Scope:** Claude Code only. Codex / Gemini / OpenCode tracked upstream (no
shipped command-backed statusline primitive yet — see issues
[openai/codex#20043](https://github.com/openai/codex/issues/20043),
[google-gemini/gemini-cli#8191](https://github.com/google-gemini/gemini-cli/issues/8191),
[anomalyco/opencode#8619](https://github.com/anomalyco/opencode/issues/8619)).

## Goal

Surface live cnk subagent activity in the Claude Code statusline so that an
orchestrator running `cnk dispatch` / `cnk run` can see — at a glance — which
subagents are alive, in which agent, how long they've been running, and what
they're currently doing, without having to issue a tool call or read JSONL
manually.

**Target output (single line):**

```
⏺ 3 cnk · claude-code 12s ⚙ · codex 8s 💭 · gemini 4s ⏳
```

## Non-goals

- **MCP tool surface.** Statusline is a Claude-Code-only inbound primitive
  (script reads stdin JSON, prints stdout). It's not something an
  orchestrator-side MCP tool would consume. The AGENTS.md daemon-parity rule
  (`docs/superpowers/...` is not the contract — `AGENTS.md` line 31-33 is)
  applies to behaviour the daemon exposes; this feature is a downstream
  read-only consumer of files the daemon already writes. No MCP twin.
- **Cross-agent statusline support.** Codex / Gemini / OpenCode have no
  command-backed statusline shipped. When they do, the same binary can be
  reused — the data layer is provider-agnostic.
- **Antigravity status-bar extension.** Antigravity is a VS Code fork; its
  status bar is a `vscode.StatusBarItem` API surface, not a shell-cmd
  primitive. Out of scope here; would be a separate VS Code extension.
- **Mutating cnk state from the statusline.** Read-only. Statusline scripts
  must complete in well under 300 ms; no daemon RPC, no spawning subagents.

## Package boundary

New workspace package: `packages/daemon-statusline/`.

- Standalone npm bin: `cnk-statusline` (script entrypoint at
  `packages/daemon-statusline/dist/cli.js`).
- Imports zero source from `@sanchaymittal/cnk`. Couples to cnk only via
  two **stable filesystem contracts**, documented in this spec and the
  package README:
  - `<CNK_HOME>/cnk.db` (SQLite, opened read-only) — table
    `subagent_pids(subagent_id TEXT, pid INTEGER, adapter TEXT, started_at INTEGER)`.
  - `<CNK_HOME>/subagents/<subagent_id>.jsonl` (append-only event JSONL).
    Line format: `{ id: number, ts: ISO8601, event: AgentEvent | { type: 'subagent_started', agent, cwd } }`.
- `CNK_HOME` defaults to `~/.cnk`. Honour the same override variable cnk
  uses (`packages/daemon/src/client/paths.ts`).
- Single runtime dependency: `better-sqlite3` (already in cnk's tree, well
  understood). No transitive cnk imports.

This boundary keeps the statusline package installable and runnable on a
machine that has cnk's data dir but no cnk source — useful for users who
install cnk as a binary but want the statusline as a separate npm install.

## High-level architecture

```
Claude Code         packages/daemon-statusline           cnk daemon (separate proc)
  │                          │                                   │
  │  spawn statusline cmd    │                                   │
  │   pipe stdin JSON        │                                   │
  ├────────────────────────► │                                   │
  │                          │ open ~/.cnk/cnk.db RO             │ writes
  │                          │ list subagent_pids                │ subagent_pids
  │                          │ liveness check (process.kill,0)   │◄──────────
  │                          │ for each live row:                │
  │                          │   read first JSONL line for cwd   │ writes
  │                          │   tail last N lines for phase     │◄── subagents/
  │                          │ filter by stdin cwd               │    <id>.jsonl
  │                          │ render single line                │
  │  stdout text             │                                   │
  │◄──────────────────────── │                                   │
```

Render budget: SQLite open ~1 ms, kill-check ~0.1 ms × N agents, JSONL
seek+read ~3-5 ms × N agents. With 5 live agents: ~25-30 ms. Well under
the 300 ms CC debounce / cancellation threshold.

## Data flow

1. **Read stdin.** Parse JSON. Extract `workspace.current_dir` (preferred)
   with fallback to top-level `cwd`. Store as `orchCwd`.
2. **Open `<CNK_HOME>/cnk.db` read-only.** If file missing, exit 0 with
   empty output (no cnk state on this machine — render nothing rather than
   erroring the statusline).
3. **Query `SELECT subagent_id, pid, adapter, started_at FROM subagent_pids`.**
   No `LIMIT` here (we filter further); typical row count is small (< 50
   even on heavily-used machines, since terminal subagents are cleaned up
   by the daemon's GC path).
4. **Liveness filter.** For each row, `process.kill(pid, 0)` — throws
   `ESRCH` if the PID is gone. Drop dead rows.
5. **Cwd filter.** For each surviving row, open
   `<CNK_HOME>/subagents/<subagent_id>.jsonl`, read just the first line
   (~200 bytes), parse JSON, extract `event.cwd`. If it doesn't match
   `orchCwd` exactly, drop. Treat read errors as "drop" (don't crash).
6. **Phase extraction.** For each remaining row, tail the JSONL — read the
   last 8 KB, split lines, scan most-recent → oldest, apply phase
   algorithm (below).
7. **Sort by `started_at` ASC** so the longest-running agents appear first.
8. **Render.** See "Render rules" below.

## Phase algorithm

A subagent's last JSONL event is not enough on its own — a `tool_call`
followed by a matching `tool_result` is no longer "tool running"; it's the
agent thinking about what to do with the result. We need a small backwards
scan over the JSONL tail.

```
function classifyPhase(events: AgentEvent[]): Phase {
  // events are most-recent first

  // 1. unmatched tool_call wins
  const openCalls = new Set<string>()
  const seenResults = new Set<string>()
  for (const e of events.slice().reverse()) {
    if (e.type === 'tool_result') seenResults.add(e.callId)
    else if (e.type === 'tool_call' && !seenResults.has(e.callId)) {
      openCalls.add(e.callId)
    }
  }
  if (openCalls.size > 0) return 'tool'  // ⚙

  // 2. fall back to most recent meaningful event
  for (const e of events) {
    if (e.type === 'thought') return 'thinking'      // 💭
    if (e.type === 'message') return 'thinking'      // ⚙ writing — same icon family as thinking
    if (e.type === 'tool_result') return 'thinking'  // 💭 processing result
    if (e.type === 'agent_init_started') return 'init'  // ⏳
  }

  // 3. default
  return 'thinking'  // 💭
}
```

Phase → emoji mapping:

| Phase    | Emoji | Meaning                                   |
| -------- | ----- | ----------------------------------------- |
| init     | ⏳    | adapter starting up, no model output yet  |
| tool     | ⚙     | unmatched `tool_call` outstanding         |
| thinking | 💭    | model is generating / processing          |

## Render rules

### Wall time + silent suffix

To address the CC re-render cadence limitation (see "Known limitations"),
display **both** wall time since dispatch AND age of last JSONL event,
where the age is shown only when it exceeds 5 s:

```
claude-code 12s ⚙              # active in last 5s
codex 8s 💭                    # active
gemini 1m23s ⏳ (silent 30s)   # alive but no events for 30s
```

Implementation: subtract `started_at` from now for wall, subtract last
event `ts` from now for age. Both sourced cheaply (DB row + last JSONL
line ts).

### Width budget

Default to 80 columns (CC doesn't pass terminal width in stdin). Build the
line greedily. If full content overflows:

```
⏺ 5 cnk · claude-code 12s ⚙ · codex 8s 💭 · +3 more
```

The "+N more" suffix replaces dropped agents. Always show count + at
least the first 1-2 agents. Truncate agent names to 16 chars max.

### Empty state

If no subagents match the cwd filter, print nothing (empty stdout, exit 0).
The statusline row simply doesn't include cnk content — other statusline
scripts in the chain are unaffected.

### Error state

Any internal error (DB lock, malformed JSONL, etc.): print a one-char
hint and exit 0 — never throw to CC. Recommended hint: `⏺ cnk?`. No
side-channel log file in v1 (statusline must remain a zero-dependency,
zero-side-effect read path); diagnose by running the binary manually
with `echo '<json>' | cnk-statusline` and reading stderr.

### Color / ANSI

Wrap the count and phase emojis in ANSI dim by default. Honour `NO_COLOR`
env var (skip all escapes). No OSC 8 hyperlinks in v1.

## Install / configuration recipe

Document in package README:

```bash
# One-time install
cd packages/daemon-statusline && npm link
which cnk-statusline   # ~/.nvm/versions/node/.../bin/cnk-statusline

# Wire into Claude Code
cat >> ~/.claude/settings.json <<'JSON'
{
  "statusLine": {
    "type": "command",
    "command": "cnk-statusline",
    "refreshInterval": 2
  }
}
JSON
```

`refreshInterval: 2` (seconds) is critical — it forces CC to re-run the
script every 2 s in addition to event-driven updates, so wall time
advances visually while the orchestrator is idle waiting on subagents.
Without it, the line freezes at the moment of the last assistant message.

If the user already has a statusline script, document a bash composition
recipe: their existing script's stdout, then a tab, then `cnk-statusline`'s
stdout.

## Known limitations

1. **Re-render cadence.** CC runs the statusline script on assistant
   message updates, `/compact`, and the `refreshInterval` timer (min 1 s).
   While the orchestrator is idle (e.g. user reading prior output) and no
   `refreshInterval` is set, the line freezes. **Mitigation:** install
   recipe sets `refreshInterval: 2`. **Trade-off:** at 2 s cadence the
   script runs ~1800 times per hour of active session — at ~25 ms each,
   that's ~45 s of CPU per hour, all-in. Acceptable.
2. **Cwd-scoped only.** Two CC sessions in the same repo will see each
   other's cnk subagents. Out-of-scope to disambiguate (would require
   stamping orchestrator PID at dispatch — separate spec). The "one CC
   per repo" mental model holds for ~95 % of users.
3. **Stale `subagent_pids` rows.** Daemon GC path eventually removes
   terminal rows, but liveness check via `process.kill(pid, 0)` covers the
   gap — dead PIDs filter out at render time.
4. **JSONL truncation.** If a subagent has emitted > 8 KB of events
   recently, the tail-read may miss earlier `tool_call`s that have no
   matching `tool_result` in the tail window. The agent will be classified
   `thinking` rather than `tool`. Cosmetic, not functional. Bumping the
   tail window to 32 KB removes most cases at small cost.
5. **No phase signal during pure-LLM streaming.** SDKs that don't emit
   per-token `thought` events (e.g. codex) will sit at `thinking` for the
   full LLM call. Acceptable — matches the user's mental model ("model is
   thinking").

## Testing

### Unit tests (`packages/daemon-statusline/tests/`)

- `phase.test.ts` — `classifyPhase` against fixtures: empty events,
  tool_call without result, tool_call with matching result, thought
  stream, init only, mixed.
- `render.test.ts` — line builder against fixtures: 0/1/3/10 agents,
  wall/age formatting, silent suffix threshold, width truncation,
  NO_COLOR.
- `cwd-filter.test.ts` — first-line JSONL parser against fixtures
  (well-formed `subagent_started`, malformed JSON, missing `cwd`).
- `liveness.test.ts` — mock `process.kill` and verify dead-row filter.

### Integration (manual, documented in README)

1. Start `cnk daemon`.
2. Dispatch 3 mock subagents with different `started_at` and one terminal.
3. Run `echo '{"workspace":{"current_dir":"/repo"}}' | cnk-statusline` and
   eyeball the output line.
4. Wire into actual CC settings, dispatch a real `claude-code` subagent,
   confirm the line appears + advances every 2 s.

### Performance smoke

Bench `cnk-statusline` cold-start time. Target: < 50 ms p50, < 100 ms p99
on a machine with 20 live subagents. Use `node --prof` if budget breaks.

## Out of scope (for follow-up specs)

- Orchestrator-PID-scoped filtering (requires schema add to
  `subagent_pids`).
- Multi-line statusline mode (CC supports it; first version is single-line
  only).
- Codex / Gemini / OpenCode adapters (gate on upstream shipping
  command-backed statusline primitives).
- Antigravity VS Code extension (separate primitive).

## Open questions for review

1. Package name: `cnk-statusline` matches existing `cnk-notify` pattern.
   Alternative: nest under `packages/daemon/` as `cnk statusline` subcommand
   — would couple the two and trip the AGENTS.md parity rule. Spec
   commits to standalone package; flag if you'd prefer the subcommand
   path.
2. Should v1 ship to `cnk-statusline` AND a parallel inline jq-only
   recipe in the README (for users who don't want the dep)? Adds a
   maintenance copy but lets people preview the feature without
   installing. Default: no, ship the binary only.
