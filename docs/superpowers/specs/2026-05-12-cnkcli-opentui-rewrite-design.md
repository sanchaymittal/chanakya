# cnkcli rewrite on opentui (codex-architecture port)

**Date:** 2026-05-12
**Status:** Spec — awaiting user review
**Supersedes:** `docs/superpowers/specs/2026-05-10-cnkcli-tui-design.md` (Ink/React Phase 1)
**Related:** PR #411 (cnkcli Phase 1), PR #413 (notify+useRef fixes), PR #416 (alt-screen-buffer fix)

## Goal

Rebuild `packages/cnkcli` on **OpenTUI** (`@opentui/core` + `@opentui/react`), porting the rendering architecture proven in `openai/codex` (`codex-rs/tui/`). The current Ink/React implementation paints stretched bordered boxes when content is sparse (visible in user screenshot 2026-05-12: ghost `| |` stacks above the sidebar + tail pane). The class of bug is structural to Ink's full-screen alt-buffer + `flexGrow` model when used with bordered Boxes whose content varies.

The literal user directive — *"clone the work of codex... use that as base to build upon"* — is interpreted as **port codex's rendering insights into TS**, not fork the Rust binary (rationale in §11).

## Non-goals

- No change to the cnk daemon, UDS-RPC protocol, JSONL paths, or `~/.cnk/cnk.db` schema. cnkcli stays a pure consumer.
- No change to the slash-command surface or daemon RPC handlers (`dispatch`/`cancel`/`tail`/`subscribe`/`rotate_signing_key`). Existing handler tests carry over.
- No new adapter, no new MCP tool, no Phase-2/3 feature scope from the prior cnkcli spec (modals, theming, mouse, fanout). Those remain deferred.

## The bug the rewrite addresses

`packages/cnkcli/src/ui/App.tsx:131-136`:

```tsx
<Box flexDirection="column">
  <Box flexDirection="row" flexGrow={1}>
    <Sidebar rows={rows} ... />       // borderStyle="single", width=32
    <TailPane events={tail} ... />    // borderStyle="single", flexGrow={1}
  </Box>
  <Statusline ... />
  <Prompt ... />
</Box>
```

Sidebar (`Sidebar.tsx:13-37`) and TailPane (`TailPane.tsx:27-36`) are both bordered Boxes inside a `flexGrow={1}` row. Ink stretches both children to the parent's full height. With 1 active subagent + 4 events, content occupies <10 lines but borders paint across all stretched rows, leaving rows of empty `| |` pairs above the actual content. Alt-screen-buffer (PR #416) prevents scrollback stains, but does nothing about the same-frame layout problem.

A 5-15 LOC patch (drop `flexGrow={1}`, or drop borders, or compute explicit `height`) would suppress this specific instance. The user has chosen the strategic path — rebuild on a renderer designed for terminal correctness — over the tactical fix.

## §1 Architecture — codex's two-region rendering

The architectural insight in [`codex-rs/tui/`](https://github.com/openai/codex/tree/main/codex-rs/tui) is that **a terminal coding agent is not a full-screen TUI**. It is a small live region (composer + active stream) anchored at the bottom of the terminal, and a stream of **finalized rows** that should live in the terminal's own native scrollback alongside the user's shell history.

Two key files implement this:

| File | What it does |
|---|---|
| [`codex-rs/tui/src/insert_history.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/insert_history.rs) | Emits DECSTBM (`ESC [ t ; b r` — Set Top and Bottom Margins) + Reverse Index (`ESC M`) to push finalized rows above an inline viewport into native scrollback. Includes Zellij-specific fallback. |
| [`codex-rs/tui/src/streaming/controller.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/streaming/controller.rs) | Two-region streaming: a **stable region** committed line-by-line to scrollback, and a **tail region** mutable in the viewport. Handles pipe-table holdback, resize re-renders, animation pacing. |

The cnkcli rewrite ports both concepts to TS. opentui is the rendering substrate, not a translation of the Rust algorithm; the algorithm is general (it's escape-sequence math), and runs against any terminal that respects VT100 + DECSTBM (every modern terminal except some buggy multiplexer configs that codex already documents).

## §2 Why OpenTUI

[`sst/opentui`](https://github.com/sst/opentui) — MIT, **158,581★ on the sst/opencode parent project that ships it**, 11,060★ direct, native Zig core with TypeScript bindings via prebuilt platform binaries (`optionalDependencies` shape: `@opentui/core-{darwin,linux,win32}-{x64,arm64}` × 6 platforms). Reconcilers for **React**, **Solid**, and **three.js**. Used in production by [opencode.ai](https://opencode.ai) and [terminal.shop](https://terminal.shop).

Strongest single signal: **sst/opencode just migrated from Bubbletea (Go) to OpenTUI** in commits `96bdeb3` (2025-10-31) + `f68374a` (2025-11-02). A sibling agent-CLI project at scale picked OpenTUI for the exact problem class.

Specific cnkcli wins:

- **Imperative API + raw escape access.** [`packages/core/src/ansi.ts`](https://github.com/sst/opentui/blob/main/packages/core/src/ansi.ts) exports `ANSI` constants; nothing prevents direct `process.stdout.write` for DECSTBM/RI sequences not in the helper set. Renderer ownership is permissive.
- **React reconciler available.** `@opentui/react` keeps the existing JSX component model and most of the React-shaped tests/skills; reduces porting cost over Solid.
- **Zig native core handles layout + buffer ops.** Off-loads the line-grid math that Ink does in JS (and gets wrong with sparse-bordered-Box).
- **No build-time Zig** for cnkcli consumers — npm pulls the platform binary.

## §3 Why not the alternatives

| Option | Why rejected |
|---|---|
| **Fix Ink in-place** (~10 LOC) | Tactical; same class of bug will resurface as the TUI grows. User chose strategic rewrite. |
| **Path B — fork `codex-rs/tui/` as Rust binary** | Apache-2.0 permits. But: introduces Rust toolchain to a TS workspace (cargo + npm dual build), forces cnk daemon ↔ cnkcli communication over UDS-RPC instead of in-process imports, slows customization. The codex algorithm lives in ~5 files; porting them to TS is a smaller change than maintaining the Rust scaffolding around them. |
| **Bubbletea / `charmbracelet/crush`** | Go-only. sst/opencode just abandoned Bubbletea for OpenTUI after 1+ year in production. FSL-1.1-MIT delays redistribution. |
| **Aider (Python, prompt_toolkit + rich)** | Single-agent design, no native multi-agent fan-out, Python ↔ TS daemon bridge required. Least architectural overlap. |

## §4 Components

| Component | Path | Role |
|---|---|---|
| `Composer` | `src/ui/Composer.tsx` | Bottom-anchored prompt input. Multi-line via Alt+Enter. History via ↑/↓. Replaces current `Prompt.tsx`. |
| `Statusline` | `src/ui/Statusline.tsx` | Single row above composer: `cnk · N active · Σ Ns wall · daemon✓ · active=<agent>`. Existing component carries over with minor opentui adaptation. |
| `LiveTail` | `src/ui/LiveTail.tsx` | The **tail region** — last few in-flight events for the selected subagent, rendered inline above statusline. Bounded height (~10 rows). Updates on `fs.watch`. |
| `ScrollbackEmitter` | `src/render/scrollback.ts` | Pure module. Emits DECSTBM + RI sequences via `process.stdout.write` to commit finalized rows into native scrollback. Direct port of codex `insert_history.rs`. |
| `StreamingController` | `src/render/streaming.ts` | Two-region state machine. Decides which events stay in `LiveTail` vs commit to scrollback. Port of codex `streaming/controller.rs`. |
| `AgentPicker` | `src/ui/AgentPicker.tsx` | Modal overlay invoked by `/codingagent` (parity with codex's bottom-pane popup model). Replaces inline list. |
| `useSubagents`, `useTail` | `src/hooks/` | Carry over from current cnkcli with minor adjustments for opentui's reactivity. |
| Slash parser + handlers | `src/slash/` | Carry over unchanged. |

The current `Sidebar.tsx` is **removed**. A persistent left-column sidebar doesn't fit codex's bottom-anchored model and is the source of the layout bug. Agent selection moves to the modal `AgentPicker`. Status of all in-flight subagents collapses into the statusline summary (`N active`) with detail surfaced only when the user selects one to tail.

## §5 Data flow

```
cnk daemon                     fs.watch                 cnkcli (opentui)
─────────                      ────────                 ────────────────
~/.cnk/cnk.db ────┐                                     ┌─ useSubagents → statusline
                  ├──→ (poll + watch) ──→ React state ──┤
~/.cnk/subagents/ │                                     ├─ useTail ─────→ StreamingController
  <uuid>.jsonl ───┘                                     │                    │
                                                        │                    ├─ LiveTail (inline viewport)
                                                        │                    └─ ScrollbackEmitter (native scrollback)
                                                        └─ Composer (user input → daemon.dispatch)
```

Same input contract as today: read-only sqlite + JSONL files. Push notifications via `fs.watch`. No new RPC.

The new piece is the **split**: `StreamingController` reads events from `useTail`, classifies each as `tail` (transient) or `commit` (finalized — `tool_call`/`tool_result` pairs, `message` events, `done`, `error`). Commit events flow through `ScrollbackEmitter` and disappear from `LiveTail` once written to scrollback. Tail events render in the inline viewport and are replaced as new events arrive.

## §6 Rendering primitives

```ts
// src/render/scrollback.ts — port of insert_history.rs

export interface ScrollbackEmitter {
  /** Commit one finalized row to native scrollback above the inline viewport. */
  commitRow(text: string): void
  /** Adjust the viewport when terminal height changes. */
  resize(newHeight: number): void
}

export function createScrollbackEmitter(opts: {
  viewportHeight: number      // rows reserved at bottom for LiveTail + Statusline + Composer
  isMultiplexer: 'none' | 'zellij' | 'tmux'  // detected at startup
}): ScrollbackEmitter
```

Implementation outline:
1. On startup, query `process.stdout.rows`. Set the DECSTBM scroll region to `[1, rows - viewportHeight]`.
2. `commitRow(text)`: cursor to top of scroll region, write `\x1bM` (Reverse Index — scrolls region down, opening a row at top in scrollback), then write `text`. The inline viewport area below the scroll region is untouched.
3. On terminal `SIGWINCH`, re-emit DECSTBM with new bounds and full-redraw the inline viewport.
4. On exit, reset DECSTBM (`\x1b[r`), restore cursor, leave the user's terminal in the same state codex leaves it.

Zellij/tmux detection — read `ZELLIJ` and `TERM_PROGRAM` / `TMUX` env vars. Codex's `InsertHistoryMode::new(is_zellij)` exists because some multiplexer configs mishandle DECSTBM + RI. Fallback for those: alt-screen mode with `LiveTail` only (no scrollback insertion); finalized rows just stay in the (capped) viewport. This is the same fallback codex ships, ported.

## §7 Error handling + degraded modes

- **Non-TTY stdout** (piped, headless, test): skip ScrollbackEmitter, render LiveTail to stdout once and exit. Mirror today's `isTTY` guard in `cli.ts:38`.
- **Terminal too small** (`process.stdout.rows < 12`): error message + exit. Same line as codex.
- **DECSTBM not supported / multiplexer-mangled**: detected via env (`ZELLIJ`, `TMUX`, `TERM_PROGRAM`) — codex's approach, no probe required. Fall back to alt-screen + viewport-only rendering — no native scrollback insertion. cnkcli still works; user just doesn't get the codex-style scrollback experience.
- **Daemon connection lost mid-session**: statusline shows `daemon✗`. Reconnect attempt every 2s. Existing daemon-client logic carries over.
- **`fs.watch` error** (kqueue exhausted, etc): downgrade to 1s polling on the selected JSONL. Already handled by existing `useTail`.

## §8 Testing

Three layers:

1. **Pure-module tests** for `ScrollbackEmitter` and `StreamingController`. No terminal needed — assert against the exact byte sequences written. ~30 unit tests. Vitest.
2. **Component tests** via opentui's test harness (`@opentui/core/testing.ts`) or a similar opentui-react test helper. Snapshot the rendered grid for `Composer`, `Statusline`, `LiveTail`, `AgentPicker`. ~20 tests.
3. **Integration test** — opentui equivalent of the current `tests/integration/app-dispatch-e2e.test.tsx`. Drive App composition end-to-end through a real daemon. Asserts `dispatched <uuid>` appears, no rendering warnings, scroll region honored on resize. 1 test.

Target: ≥67 tests (parity with current cnkcli). Race-28-class flakes acceptable iff isolated to known pre-existing patterns.

## §9 Phasing

| Phase | Scope | LOC est. |
|---|---|---|
| **P1 — Renderer parity** | Replace Ink with opentui+react. Composer + Statusline + LiveTail + AgentPicker. No scrollback emission yet — render inline at the bottom only, alt-screen for full safety. Feature parity with shipped cnkcli + bug fix (no more ghost borders, by structure not patch). | 600-900 |
| **P2 — Scrollback emission** | Add `ScrollbackEmitter` + DECSTBM + RI. Multiplexer detection + fallback. This is the codex-derived win — finalized output joins shell history. | 200-300 |
| **P3 — StreamingController** | Two-region split with classification rules. `tool_call`/`tool_result` pairing, table holdback (codex pattern), animation pacing. | 250-400 |
| **P4 — Polish (deferred)** | Markdown rendering, OSC8 hyperlinks, theme switch. Out of scope for this spec — separate brainstorm. | — |

P1 ships as a single PR that replaces cnkcli's rendering layer wholesale. P2 + P3 stack on top as separate PRs. Each phase is independently shippable.

## §10 Migration

- Existing `packages/cnkcli/src/{daemon,hooks,slash,state}/` — keep. The bug isn't there.
- Existing `packages/cnkcli/src/ui/` — full rewrite under opentui-react. Old files removed in same PR.
- Existing 67 tests — `ui/*` tests rewritten against opentui test harness; non-ui tests carry over.
- npm dependencies: remove `ink`, `ink-testing-library`, `@types/react` (stays via opentui-react). Add `@opentui/core`, `@opentui/react`. React 19 bump required by opentui peer dep (spec originally said React 18; corrected during Task 1 implementation).
- **Runtime: Bun (cnkcli only).** `@opentui/core` ships native Zig bindings via `bun-ffi-structs` and requires Bun runtime (or Node with `--experimental-ffi` which Node 24 doesn't support). cnkcli's `bin` shebang becomes `#!/usr/bin/env bun`. Tests run via `bun --bun run vitest`. Other workspace packages (cnk daemon, cnk-notify, cnk-statusline) stay on Node — daemon stays in-process callable via Bun's Node compat. Discovered at Task 2 implementer time when vitest+Node failed with `bun-ffi-structs requires Bun or Node.js with node:ffi enabled`; advisor pivoted to Bun rather than fall back to Path B Rust fork because sst/opencode (158k★ production precedent) runs on Bun for the same reason.
- `package.json` `bin` path unchanged; shebang updated to `bun`.
- Install path: `npm link` still works (creates the symlink; `cnkcli` invokes the bin which now uses `bun`). New user-facing prerequisite: Bun installed (`curl -fsSL https://bun.sh/install | bash`).
- Documentation: update root README's "Companion tools" section + `AGENTS.md` "Adding a new agent" with the Bun prerequisite. Both still reference the same `cnkcli` bin name.

## §11 Decision log

- **Path A (opentui port) chosen over Path B (Rust fork).** Decided via advisor consultation 2026-05-12 with diagnosis evidence (ghost borders = sparse-bordered-Box layout bug, not alt-screen bug) and verified repo facts (opencode 158k★, opentui 11k★ MIT, codex 81k★ Apache-2.0). Path A keeps the daemon ↔ TUI integration in-process, avoids dual-toolchain build, ports the load-bearing ~5 files of codex's renderer rather than maintaining 50+ files of Rust scaffolding.
- **opentui-react over opentui-solid.** Lower porting cost — existing components, hooks, and tests are React-shaped. Solid's reactivity wins exist but aren't load-bearing; opentui's Zig core does the heavy lifting either way.
- **Sidebar removed; AgentPicker modal added.** Persistent left-column sidebar is structurally incompatible with bottom-anchored composer + scrollback insertion. Codex demonstrates the modal-on-demand pattern works for agent selection.
- **No scrollback in P1.** P1 ships the new renderer + bug fix only. Scrollback insertion (P2) is the more invasive piece — multiplexer detection, fallback path, resize handling — and benefits from landing on a stable P1 base.
- **Bun runtime for cnkcli, not full Node compat.** Discovered at Task 2 implementer time. `@opentui/core` loads native Zig bindings via `bun-ffi-structs`; Node 24 lacks `node:ffi` support so vitest fails. Advisor pivoted to Bun (rather than Path B Rust fallback) on grounds that opencode runs Bun for the same reason. User-facing cost is one `curl | bash`. Surfaced to user 2026-05-12 with three options (Bun pivot recommended / Path B Rust / fix-in-place Ink rejected); user approved Bun. Lesson promoted to feedback memory: lib eval MUST include runtime compat check, not just API surface.

## §12 Open questions for user review

1. **opentui-react vs opentui-solid?** Spec picks React for lower porting cost. Confirm or override.
2. **P1 ship gate.** Land P1 as a feature-flag (keep Ink path + opentui path, toggle via `CNKCLI_RENDERER=opentui`)? Or hard cutover? Spec recommends hard cutover — cnkcli is a single-binary tool, no external API to preserve.
3. **Multi-line composer.** Codex's composer supports inline shell commands (`!ls`) and image paste. Spec scope is parity — drop these. Add to P4 if desired.

## References

- [openai/codex](https://github.com/openai/codex) — Apache-2.0, Rust, 81,870★
- [openai/codex `codex-rs/tui/src/insert_history.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/insert_history.rs)
- [openai/codex `codex-rs/tui/src/streaming/controller.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/streaming/controller.rs)
- [openai/codex `codex-rs/tui/src/custom_terminal.rs`](https://github.com/openai/codex/blob/main/codex-rs/tui/src/custom_terminal.rs)
- [sst/opentui](https://github.com/sst/opentui) — MIT, TS+Zig, 11,060★
- [sst/opentui `packages/core/src/ansi.ts`](https://github.com/sst/opentui/blob/main/packages/core/src/ansi.ts)
- [sst/opencode](https://github.com/sst/opencode) — MIT, TS, 158,581★ (Bubbletea→OpenTUI migration precedent)
- DECSTBM (Set Top and Bottom Margins): VT100 spec, `ESC [ <top> ; <bottom> r`
- Reverse Index: VT100 spec, `ESC M`
