# cnkcli modal redesign — Chat + Cockpit viewports

**Date:** 2026-05-13
**Status:** Spec — awaiting user review
**Supersedes:** `2026-05-12-cnkcli-opentui-rewrite-design.md` §4 components only. The architectural rationale (§1 codex-rs/tui two-region rendering, §2 OpenTUI choice, §3 alternatives rejected, §6 ScrollbackEmitter primitive, §7 error handling) carries forward unchanged.
**Related:** PR #420 (cnkcli OpenTUI Phase 1, OPEN). This spec is the Phase 1 *redo* — same opentui+Bun substrate, same daemon contract, redesigned viewport.

## 1. Intent

cnkcli is **one CLI with three viewport layouts** over the same daemon state. Not three sub-CLIs. The daemon (`cnk`) owns subagent registry + JSONL event streams; cnkcli is a viewer. Layouts differ in what they emphasize:

| Layout | Emphasis | Closest reference |
|---|---|---|
| **Chat** (default) | Single-thread conversation with active agent. Finalized turns emit to native scrollback. | codex-rs/tui, claude-code |
| **Cockpit** | Multi-agent fan-out table + drill-down tail. Operator view for parallel dispatch. | k9s, lazydocker |
| **Fleet** *(deferred)* | Read-mostly observability across many subagents with filters. | grafana, lazydocker read-only |

Phase 1 of this spec ships **chassis + Chat + Cockpit**. Fleet is a separate later spec.

## 2. Why these layouts (and not just one)

The brainstorming question that produced "three viewports" framed it as the biggest option. The user picked it. The risk: 3-mode TUIs are unusual — codex, claude-code, and k9s are all single-paradigm products. Bundling three layouts in one binary adds complexity (mode router, state preservation across modes, two distinct keybind sets, two test surfaces) that a single-layout CLI avoids.

**Counter-argument for keeping all three:** cnk's differentiator vs codex/claude-code is *multi-agent fan-out*. A pure Chat layout hides that. A pure Cockpit layout loses the codex-grade chat experience that solo-dev users actually want most of the time. Switching binaries is friction. One CLI, two viewports, shared chassis is the cheapest expression of "cnk's killer feature is the fan-out you can dip into from a normal chat".

**Decision:** ship Chat + Cockpit together. Reconsider after dogfooding. If post-ship usage shows >90% of sessions stay in one mode, fold the unused viewport into a separate binary in a future cycle.

## 3. The bug being fixed

Two bugs visible in PR #420 P1 (user screenshot 2026-05-13 08:28):

1. **Layout top-anchored** — `App.tsx:117-167` root `<box flexDirection="column">` has no `justifyContent="flex-end"`, no `height` constraint. opentui packs children at top, leaving empty rows below. Spec §1 + §4 explicitly required bottom-anchored composer.

2. **"Input freeze" after dispatch** — user types "hello", presses Enter, agent dispatches, then subsequent keypresses appear to do nothing. Initially diagnosed as a state machine bug; static analysis of opentui-react `useKeyboard` (`node_modules/@opentui/react/index.js:64-81` — `useEffectEvent` + `useEffect [keyHandler, options.release]`) confirms the keyboard handler is structurally correct (no race, no stale closure).

**Bug 1 and Bug 2 are the same root cause.** After dispatch:
- `useSubagents` updates `rows` → LiveTail switches from 1-row empty state to N-row events stream
- LiveTail content height grows → Composer **shifts down** the screen
- User's eyes stay at row 3 (last seen Composer position), but Composer now renders at row 7+
- Keypresses reach Composer correctly; user can't see them because their gaze is at row 3 where LiveTail event text now lives
- Perceived as frozen input

Bottom-anchoring the viewport fixes both bugs by structure: Composer pins to the bottom row regardless of how much LiveTail content grows above it. LiveTail expands upward into available space, Statusline + Composer never move.

This bug is **architecturally relevant** — it justifies the spec's bottom-anchored invariant, not just a 5-LOC patch on App.tsx.

## 4. Carry-over from PR #420

These pieces of PR #420 are correct and carry forward unchanged:

- **Runtime:** Bun ≥1.3.0 for cnkcli; daemon stays Node ≥20. Shebang `#!/usr/bin/env bun`.
- **Substrate:** `@opentui/core` + `@opentui/react`, React 19.
- **Daemon contract:** UDS RPC with `dispatch`/`cancel`/`tail`/`subscribe`. cnkcli is pure consumer.
- **State files:** `~/.cnk/cnk.db` (RO), `~/.cnk/subagents/<uuid>.jsonl` (RO), `cnkcli-state.json` (RW agent + history + new: mode).
- **Hooks:** `useSubagents` (fs.watch + 1s tick), `useTail` (fs.watch on single jsonl).
- **Daemon client:** `src/daemon/client.ts` UDS implementation.
- **Slash router:** `src/slash/parser.ts` + `src/slash/handlers.ts`.
- **Tests harness:** `@opentui/react/test-utils` (`testRender`/`mockInput`/`captureCharFrame`/`renderOnce`).

These pieces are **replaced**:

- `src/ui/App.tsx` — new mode router, bottom-anchored layout, mode persistence
- `src/ui/LiveTail.tsx` — Chat-mode rendering only (Cockpit uses different inline view)
- `src/ui/Composer.tsx` — unchanged structurally; gains explicit cursor character + width awareness
- `src/ui/Statusline.tsx` — gains mode indicator `[chat]` or `[cockpit]`
- `src/ui/AgentPicker.tsx` — carries over; invoked the same way

These pieces are **added**:

- `src/ui/CockpitTable.tsx` — Cockpit-mode subagent table
- `src/ui/ScrollbackEmitter.ts` *(P2 of original spec, pulled into Phase 1)* — codex-style native scrollback emission for finalized Chat events
- `src/state/mode.ts` — read/write current mode from `cnkcli-state.json`

## 5. Bottom-anchored layout (fixes both bugs)

Root container:

```tsx
const { width, height } = useTerminalDimensions()

return (
  <box flexDirection="column" justifyContent="flex-end" width={width} height={height}>
    {modeView}
    <Statusline ... />
    <Composer ... />
    {modal ? <ModalOverlay /> : null}
  </box>
)
```

`useTerminalDimensions` (already exported by `@opentui/react`, verified in `node_modules/@opentui/react/index.js:120-132`) tracks `process.stdout.rows` via `renderer.on("resize")`. The root box fills the terminal; `justifyContent="flex-end"` packs all children at the bottom. As `modeView` content grows (LiveTail events, Cockpit table rows), it expands **upward** from above the Statusline. Statusline and Composer remain pinned to the bottom two rows.

This is the same model codex-rs/tui uses, expressed in opentui-react's flex API.

## 6. Mode router

```ts
// src/state/mode.ts
export type Mode = 'chat' | 'cockpit'
export function readMode(): Mode  // from cnkcli-state.json, default 'chat'
export function writeMode(m: Mode): void

// src/ui/App.tsx
const [mode, setMode] = useState<Mode>(readMode)

useKeyboard((key) => {
  if (key.ctrl && key.sequence === '1') {
    setMode('chat'); writeMode('chat'); return
  }
  if (key.ctrl && key.sequence === '2') {
    setMode('cockpit'); writeMode('cockpit'); return
  }
  // ... other App-level keys
})

const modeView = mode === 'chat'
  ? <ChatView ... />
  : <CockpitView ... />
```

**Mode-switch state preservation:**

- **Preserved across mode switch:** active agent, composer buffer, history, mode persistence.
- **Reset on mode switch:** chat-mode scroll position (it's already in native scrollback), cockpit-mode drill-down selection (re-derive from `rows[0]`), cockpit-mode column sort.

The principle: mode is a *lens* on the same daemon state. Switching lens should not lose user-typed input or selection of which agent to talk to. It should reset only view-local state.

**Keybind choice:** Alt-1 / Alt-2. Tab is already AgentPicker; not viable. Ctrl-N / Ctrl-P are already cockpit-mode subagent selection. Alt-1/2 is unambiguous; Ctrl+digit has no ASCII encoding (default macOS terminals send the bare digit, no modifier signal), making Ctrl-1/2 unreliable.

## 7. Chat layout

The default mode. Codex-style. Finalized events emit to terminal's native scrollback above the inline viewport; in-flight events render in the LiveTail above the Statusline.

```
[scrollback - terminal owns this]
$ cd ~/proj
$ cnkcli
claude-code: subagent_started cwd=~/proj
claude-code: tool_call ls
claude-code: tool_result (ok)
claude-code: message: "Found 3 files matching the pattern…"
claude-code: done (12s, $0.04, 2.3k tokens)
══════════════════════════════════════════ ← scroll region boundary (DECSTBM)
claude-code: thought: "Now I should check the test runner…"  ← LiveTail (in-flight)
claude-code: tool_call grep
cnk · 1 active · Σ 12s · daemon✓ · [chat] · active=claude-code
[claude-code] > █
```

### Components

- **`ChatView` (`src/ui/ChatView.tsx`)** — wraps LiveTail. Pure container, no state.
- **`LiveTail` (existing, refined)** — renders in-flight events. Bounded by available height (terminal rows - statusline - composer). Updates via `useTail`.
- **`ScrollbackEmitter` (new, `src/render/scrollback.ts`)** — port of codex-rs `insert_history.rs`:
  - On startup: set DECSTBM `\x1b[<top>;<bottom>r` carving out a scroll region above the bottom 3 rows (LiveTail + Statusline + Composer)
  - `commitRow(text)`: cursor to top of scroll region, write `\x1bM` (Reverse Index), then write text. Inline viewport untouched.
  - On `SIGWINCH`: re-emit DECSTBM with new bounds, force re-render.
  - On exit: reset DECSTBM `\x1b[r`, restore cursor.
- **`StreamingController` (new, `src/render/streaming.ts`)** — minimal version of codex-rs `streaming/controller.rs`. Classifies events:
  - **Commit to scrollback:** `subagent_started`, `tool_call`, `tool_result`, `message`, `done`, `error`
  - **Stay in LiveTail (transient):** `thought`, `usage`, `agent_init_started`
  - Once an event is committed, it disappears from LiveTail.

### Multiplexer fallback

Per existing spec §7: detect `ZELLIJ` / `TMUX` / `TERM_PROGRAM` env vars. If a known-broken multiplexer config, skip DECSTBM/RI emission, render LiveTail-only (no scrollback push). cnkcli still works; user just doesn't get the native-scrollback experience.

## 8. Cockpit layout

Multi-agent fan-out table + drill-down tail. Like k9s for cnk.

```
┌──────────────────────────────────────────────────────────────────────┐
│ AGENT          INTENT                          WALL   COST   STATUS  │
│ ▸ claude-code  review PR #420                    18s  $0.03  running │
│   codex        review PR #420                    16s  $0.02  running │
│   gemini       review PR #420                    13s  -      starting│
│   opencode     review PR #420                    10s  $0.01  running │
│   antigravity  review PR #420                     8s  -      starting│
├──────────────────────────────────────────────────────────────────────┤
│ Drill: claude-code (selected)                                        │
│   tool_call ls                                                       │
│   tool_result (ok)                                                   │
│   thought: scanning README...                                        │
├──────────────────────────────────────────────────────────────────────┤
│ cnk · 5 active · Σ 65s · daemon✓ · [cockpit] · active=claude-code   │
│ [claude-code] > /cancel codex_                                       │
└──────────────────────────────────────────────────────────────────────┘
```

### Components

- **`CockpitView`** — wraps CockpitTable + drill-down LiveTail.
- **`CockpitTable` (new, `src/ui/CockpitTable.tsx`)** — sortable column table over `useSubagents()`:
  - Columns: agent, intent (truncated), wall time, $cost (when usage rolled up), status (running / done / error / cancelled)
  - Selection: Ctrl-N / Ctrl-P next / prev (existing keybinds carry over)
  - `>` marker shows current drill-down row
- **`LiveTail` (reused from Chat mode)** — renders below the table, scoped to selected subagent. No scrollback emission in Cockpit mode (would clobber the table).
- **Composer** — same component, same dispatch behavior. In Cockpit mode it still dispatches new subagents; that's the workflow.

### Cockpit-specific keybinds

| Key | Action |
|---|---|
| Ctrl-N / Ctrl-P | next / prev subagent in table |
| Enter (on composer) | dispatch new subagent (same as Chat) |
| `/cancel <id>` (slash) | cancel subagent (existing handler) |
| `/cancel.` (slash, new) | cancel currently selected subagent (sugar) |

No new modal. AgentPicker (Tab) still works to change active agent for the next dispatch.

## 9. Statusline mode indicator

Existing format: `cnk · N active · Σ Xs wall · daemon✓ · active=<agent>`

New format: `cnk · N active · Σ Xs wall · daemon✓ · [<mode>] · active=<agent>`

Mode rendered in brackets between daemon health and active agent. Total length unchanged in normal cases (under 80 columns).

## 10. Error handling + degraded modes

Inherits §7 of the prior spec. Additions specific to this redesign:

- **Mode switch during in-flight dispatch:** allowed. Dispatch completes regardless of mode. The completed subagent appears in the cockpit table next time the user opens that view.
- **Cockpit table empty (no active subagents):** show "no subagents — dispatch one to begin (Tab to pick agent, type intent, Enter)". Same empty-state pattern as current LiveTail.
- **Scrollback emission fails mid-session:** detected by checking response to a query escape; if `\x1b[r` was rejected by the host, fall back to LiveTail-only Chat (still functional, no native scrollback).

## 11. Testing

Three layers, mirroring the prior spec:

1. **Pure-module tests** for `ScrollbackEmitter` + `StreamingController` — exact byte sequence assertions. ~25 tests.
2. **Component tests** via opentui-react test-utils:
   - `App.test.tsx` (refined) — bottom-anchored layout assertion (composer in last row, statusline in second-to-last), mode switch via Alt-1/2, state preservation across mode switch.
   - `ChatView.test.tsx` (new) — LiveTail bounded, scrollback emit calls.
   - `CockpitTable.test.tsx` (new) — row render, selection, drill-down, /cancel.
   - Existing `Composer.test.tsx` + `Statusline.test.tsx` + `LiveTail.test.tsx` + `AgentPicker.test.tsx` carry forward with minor updates.
3. **Integration test** — `app-dispatch-e2e.test.tsx` extended:
   - Repro Bug 2 in a test: mock useSubagents to update rows mid-dispatch and verify the bottom-anchored layout keeps Composer in the same row after dispatch (would have caught the original bug; existing test mocked useSubagents to `() => []` which skipped the trigger).

Target: ≥80 tests (current PR #420 passes 80/81). Race-28 baseline flake acceptable per `[[project_chanakya_cnk_test_debt_post_pr410_2026_05_10]]`.

## 12. LOC ceiling

**1800 LOC** total for this spec's implementation. Beyond that, surface to user at the spec-review gate, don't silently grow.

Breakdown estimate:
- Bottom-anchor refactor + bug fix: ~50 LOC
- Mode router + state persistence: ~80 LOC
- ChatView wrapper: ~30 LOC
- ScrollbackEmitter: ~200 LOC (port of insert_history.rs)
- StreamingController: ~150 LOC (minimal classifier, full version deferred)
- CockpitView + CockpitTable: ~250 LOC
- Statusline mode indicator + small refinements: ~30 LOC
- Tests: ~600 LOC (new + refinements)
- Docs (README, AGENTS.md): ~80 LOC

Total: ~1470 LOC. Buffer of 330 LOC for unknowns. If a piece blows the budget, escalate before continuing.

## 13. Phasing

Single PR. Both modes ship together as one feature. Rationale per advisor: shipping only one mode then adding the other later means the chassis (mode router, state preservation, statusline indicator) is built twice — first for the single mode, then refactored to support two.

If during implementation the PR feels too large to land safely, split as:
- **P1a:** Bottom-anchor fix + mode router + Chat mode (the bug fix + chat experience). Cockpit mode lands as a feature-flagged stub (Alt-2 shows "Cockpit — coming soon").
- **P1b:** Cockpit mode implementation.

Decide during implementation, not now.

## 14. Decision log

- **Chat + Cockpit bundled vs single-mode-only.** User picked "all three, modal toggle" + "M1+M2 together" in brainstorming. Risk flagged (§2). Single-mode Chat-only would be ~half the LOC and is the codex/claude-code-precedent shape. Bundled wins on: cnk's differentiator (fan-out) requires Cockpit; switching binaries is friction; chassis is built once. Reconsider post-dogfooding.

- **Bottom-anchor via `justifyContent="flex-end"` + `useTerminalDimensions`.** Verified `useTerminalDimensions` exists in `@opentui/react` exports (`node_modules/@opentui/react/index.js:120-132`). Alternative — manual `process.stdout.rows` tracking + `renderer.on("resize")` — is what `useTerminalDimensions` already does internally. Use the hook.

- **Alt-1/Alt-2 for mode switch.** Tab is AgentPicker. Ctrl-N/Ctrl-P are subagent selection. Alt-1/2 is unambiguous; Ctrl+digit was the original choice but Ctrl+digit has no ASCII encoding — default macOS terminals cannot differentiate Ctrl-1 from plain 1, making it unreliable. Function keys (F1/F2) were also considered but mac terminal apps remap them inconsistently.

- **Default mode = Chat.** Most familiar to codex/claude-code users coming to cnkcli. Cockpit users invoke explicitly.

- **Mode persisted in `cnkcli-state.json`.** Existing file already holds active-agent. Add `mode` field.

- **State on mode switch: preserve user-meaningful, reset view-local.** Active agent + composer buffer + history are user-meaningful. Scroll position + drill-down selection are view-local.

- **Composer same in both modes.** Cockpit-mode composer still dispatches (the workflow is to fan out from a cockpit). Special `/cancel.` slash adds sugar for cancelling the selected row.

- **Bug 1 + Bug 2 are one root cause.** Static analysis ruled out opentui-react useKeyboard race. Layout shift on dispatch explains the perceived freeze. Bottom-anchoring fixes both — no separate state machine change needed.

- **Fleet mode (Mode 3) deferred to separate spec.** Read-only filters, multi-user observability, $cost roll-ups are nontrivial. Land Chat + Cockpit first; design Fleet against the chassis they prove out.

- **Mode-switch keybind changed from Ctrl-1/Ctrl-2 to Alt-1/Alt-2 at Task 4 spec-review time.** Ctrl+digit has no standard ASCII/VT encoding: default macOS terminal.app sends the bare digit byte (0x31, 0x32) with no modifier flag — the terminal cannot distinguish Ctrl-1 from plain "1". Alt (Meta) sends ESC + digit (`\x1B1`, `\x1B2`), which is reliably decoded by opentui/react's keyboard parser. All references in this spec and the plan doc were updated to Alt-1/Alt-2 during the pre-push review pass (2026-05-13).

## 15. Open questions

Resolved internally per advisor's direction (no user input required for these):

- **Mode-switch hotkey:** Alt-1 / Alt-2.
- **Mode persistence:** yes, in `cnkcli-state.json`.
- **Default mode:** Chat.
- **Cockpit composer behavior:** same — dispatches; cockpit is "fan out from chat".

Surfaced for user review:

- **Chat + Cockpit bundling vs Chat-only.** Spec §2 argues for bundled. If user disagrees post-spec-review, drop Cockpit to a follow-up spec; this spec becomes Chat-only + chassis.
- **LOC ceiling 1800.** Acceptable, or tighter?
- **/cancel. sugar in Cockpit.** Acceptable, or strict on existing slash surface?

## 16. References

- [openai/codex `codex-rs/tui/src/insert_history.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/insert_history.rs) — DECSTBM + RI source
- [openai/codex `codex-rs/tui/src/streaming/controller.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/streaming/controller.rs) — two-region streaming
- [sst/opentui `packages/core/src/ansi.ts`](https://github.com/sst/opentui/blob/main/packages/core/src/ansi.ts) — escape exports
- [k9s](https://github.com/derailed/k9s) — Cockpit-table inspiration
- [`@opentui/react` useKeyboard / useTerminalDimensions source](file:./node_modules/@opentui/react/index.js#L64-L132) — verified in worktree
- Prior spec: `2026-05-12-cnkcli-opentui-rewrite-design.md` — architecture rationale that carries forward
- PR #420 (cnkcli OpenTUI Phase 1) — chassis to build on
