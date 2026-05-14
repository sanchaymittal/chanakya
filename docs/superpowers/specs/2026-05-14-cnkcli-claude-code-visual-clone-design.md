---
name: cnkcli — Claude Code-style visual clone (UX/UI parity, NOT architectural clone)
description: Re-skin the existing cnkcli OpenTUI chassis (PR #420-#427) so a screenshot of cnkcli reads as the same UX family as Claude Code. NOT a chat-client clone — cnkcli has no main reasoning agent layer.
date: 2026-05-14
status: DRAFT — awaiting advisor #2 review then user sign-off
supersedes: 2026-05-14-cnkcli-ux-polish-design.md (extends, does not replace; that spec shipped as PR #426)
originSessionId: (autonomous run — user authorization "use the advisor and get the spec and review it again. i want this to be completed automomous until we receive the expected result and clone of above screenshots")
---

## §0 — Falsifiable Success

Stop condition is **not** "looks like Claude Code". Stop condition is **the per-element checklist in §1 has every row reach `[✓ shipped]` `[⊕ implemented]` `[⊜ substituted]` or `[✗ out-of-scope (justified)]`**. Open rows are NOT permitted at PR-ready.

LOC budget: **target 1500, ceiling 2500** for cnkcli/src changes (tests excluded). Trending over → drop in order: (1) ThinkingTicker, (2) ToolCallGroup collapsing, (3) BannerHeader animation polish.

Diff side: chassis evolution only. No new package, no new runtime, no new daemon contract change beyond enriching the existing `usage` event TYPE shape in cnkcli render/types.ts (the daemon already emits `inputTokens/outputTokens` — verified `packages/cnk/src/adapters/{claude,codex,opencode,gemini,antigravity,mock}.ts`).

## §1 — Per-element parity checklist

Cross-referenced to the 5 user-provided screenshots `Screenshot 2026-05-14 at 1.21.07–1.24.02 AM.png`.

| # | Element                                                                 | Status              | Notes / substitution |
|---|-------------------------------------------------------------------------|---------------------|----------------------|
| 1 | ASCII mascot top-left (anteater)                                        | ⊜ substitute        | Chanakya ASCII (cube/rook/lotus). Anteater = Anthropic brand. |
| 2 | App name header `Claude Code`                                           | ⊜ substitute        | `cnkcli` |
| 3 | Version line `v2.1.140`                                                 | ⊕ add               | Read from `packages/cnkcli/package.json` at bundle time. |
| 4 | Model + tier line `Opus 4.7 (1M context) with xhigh effort · Claude Max`| ⊜ substitute        | `bun X.Y · adapters: claude codex opencode gemini antigravity mock` |
| 5 | Path line `~/github/chanakya`                                           | ⊕ add               | `process.cwd()` with `~` collapse. |
| 6 | Promo line `[*] [*] [*] · Share Claude Code and earn $10 · /passes`     | ✗ out-of-scope      | Anthropic-account promo. Drop. |
| 7 | User-message highlighted/bordered block                                 | ✓ shipped (PR #426) | LiveTail.tsx:96-101 `user_prompt` → `<box backgroundColor={theme.muted} padding={1}>`. Verified by reading. |
| 8 | Tool call `●` bullet + name + `└` indented result                       | ⊕ add               | New `ToolCallGroup` collates `tool_call` + matching `tool_result` (by `callId`) into one indented row. Replaces flat text rendering at LiveTail.tsx:113-125. |
| 9 | `Skill(name) Successfully loaded skill` pattern                         | ⊕ add               | New event subtype mapping: `tool_call.name === 'Skill'` → `Skill(args.skill_name)` render with `└ Successfully loaded skill` when matching `tool_result` arrives. |
|10 | Thinking indicator `<Verb>… (Xs · ↓Yk tokens · thinking)`               | ⊕ add               | New `ThinkingTicker` for the SELECTED subagent: renders when `phase ∈ {thinking, tool, init}` and no terminal event yet. Verb word rotates from a small list of cnkcli-original verbs (NOT "Tomfoolering"/"Bunning" — those are Anthropic brand, owned-substitution per §2). `Xs` = wallSec. `↓Yk` = accumulated `usage.inputTokens + outputTokens`. |
|11 | Task list `□ ■ ✓` under thinking                                        | ⊜ substitute        | cnk daemon does NOT emit task-create/task-update events. v1: static 4-phase tracker `init → tool → message → done` from existing `phase` field; current = `■`, past = `✓`, future = `□`. Future PR could ingest claude-code's `tool_result.result_type=task_create` if/when exposed. |
|12 | Background-agents tree `├ name: description` with arrow-key nav        | ✓ partial (PR #422) | `ActiveHistoryPanel` already renders ACTIVE + HISTORY w/ selection + ↑↓ nav (PR #422+#423). Extension here = restyle to tree-glyph `├ ┬ └` when count ≤ 5 + tokens column + `● / ○` markers. |
|13 | Markdown render in assistant message (numbered lists, bold sections)    | ✓ shipped (PR #426) | LiveTail.tsx:53-89 + render/markdown.ts. **Numbered lists (`1. text`, `5. text`) NOT currently parsed** → ⊕ add: extend parseLines() to detect `/^\d+\. /` as a numbered-bullet node. |
|14 | Per-event color coding                                                  | ✓ shipped (PR #426) | LiveTail event-switch + theme.ts. |
|15 | Codeblock with border + bg                                              | ✓ shipped (PR #426) | LiveTail.tsx:33-38. |
|16 | Statusline `→ <path> git:(branch) \| <model> \| <task> \| Context: NN%`| ⊜ substitute        | `→ <cwd> git:(branch) | bun X.Y · <activeAgent or '∅'> | <selected.intent or '∅'> | daemon✓ · uptime <Ts>`. cnkcli has no context-token budget; "Context: NN%" has no source. Substitute uptime + daemon health. |
|17 | Permissions line `bypass permissions on · N local agents`               | ⊜ substitute        | `daemon ✓ · N active · M history` (already in Statusline; restyle to standalone row matching screenshot's two-line footer block). |
|18 | Agent picker rows: `name \| description \| elapsed \| ↓N.Nk tokens`     | ⊕ add (extend)      | ActiveHistoryPanel rows: add `tokens` column (drives from new `tokensIn+Out` field on SubRow). Reorder columns to match screenshot. |
|19 | Selection bullet `● selected / ○ others`                                | ⊕ add               | Replace current `▸ / ' '` markers in ActiveHistoryPanel with `● / ○` (matches screenshot). |
|20 | Bottom hint `↑/↓ to select · Enter to view · x to stop · ctrl+x ctrl+k to stop all` | ⊕ add (extend) | HintLine already exists. Extend keymap text + add `x` (cancel selected) + `ctrl+x ctrl+k` (cancel all). |
|21 | `@agent-name` cyan chip floating above composer                         | ⊕ add               | New `AgentChip` rendered ABOVE composer line (not inside `[brackets]`). `<box borderColor={theme.accent} border={true}><text>@{agent}</text></box>`. Composer line drops the `[agentLabel]` prefix. |
|22 | Composer prompt line `> █`                                              | ✓ shipped (PR #420) | Composer.tsx:91. |
|23 | Session limit warning yellow line                                       | ✗ out-of-scope      | Anthropic-account-specific quota system. cnkcli has no equivalent. Drop. |
|24 | `<Verb>…` thinking verb rotation                                        | ⊕ add (lite)        | Small static cnkcli-original list: `["Chanakyaing","Computing","Pondering","Reasoning","Cogitating"]`. Rotated by `hash(subagentId) % list.length`. v1: NO animation, just rotated label. "Tomfoolering"/"Bunning" excluded as Anthropic-brand whimsy (per §2). |
|25 | Multi-line `5. Disk Usage & Scaling` rendered as bold header            | ⊕ add               | markdown.ts: extend parseLines() to detect `/^(\d+)\. (.+)$/` and `/^#+ (.+)$/` as bold-prefix nodes. |

**Drop count**: 2 (rows 6 + 23) — both Anthropic-brand.
**Substitute count**: 4 (rows 1 + 2 + 4 + 16 + 17 — explicit text replacement).
**Shipped count**: 6 (rows 7 + 12 + 13 + 14 + 15 + 22).
**Add count**: 13 (rows 3 + 5 + 8 + 9 + 10 + 11 + 18 + 19 + 20 + 21 + 24 + 25 + parts of 16, 17).

## §2 — Scope Honesty (the lie we will NOT tell)

The screenshots show **Claude Code**, which is a chat client architecturally. The user types into a main agent; the main agent reasons, calls tools, and optionally dispatches subagents. cnkcli has **no main agent**. The Composer dispatches directly to a selected subagent adapter; there is no main-loop reasoning step between user submit and adapter invocation.

So "clone it exactly" is structurally impossible without **adding a main-agent reasoning layer** (different architecture, weeks of work, **out of this PR's scope**).

What we CAN clone honestly:
- The **visual chassis**: banner, footer, status line, hint line, agent picker styling, color theme.
- The **per-event rendering patterns**: tool-call bullets, skill invocation, markdown, thinking indicator, task list — applied to the EXISTING subagent JSONL event stream.

What we will NOT pretend to clone:
- Main reasoning agent loop (no source events for it).
- Anthropic brand (mascot, "Claude Code"/"Claude Max", promo, session warnings).
- "Context NN% remaining" — no source data (no token budget tracked).

This spec OWNS the substitution / drop list (§1). Future me, future PR reviewer, future user reading this spec: this is the contract. "Looks Claude-Code-ish, NOT pixel-identical".

## §3 — Architecture (chassis evolution, NOT rebuild)

```
                                   ┌─────────────────────────────┐
                                   │  BannerHeader (new)          │  ← top, fixed height ~6 rows
                                   │   mascot · cnkcli vX.Y.Z     │     hidden when terminal <80 cols
                                   │   bun X.Y · adapters: …      │
                                   │   ~/path                     │
                                   └─────────────────────────────┘
                                   ┌─────────────────────────────┐
                                   │  ChatView                    │  ← existing, evolve
                                   │   LiveTail (rewrites)        │
                                   │    user_prompt blocks (✓)    │
                                   │    tool_call+result groups   │
                                   │     (⊕ NEW ToolCallGroup)    │
                                   │    Skill() invocations (⊕)   │
                                   │    message markdown (✓ ext.) │
                                   │   ThinkingTicker (⊕ new)     │
                                   │   TaskList (⊕ new lite)      │
                                   │   ActiveHistoryPanel (ext.)  │
                                   │   HintLine (extend)          │
                                   └─────────────────────────────┘
                                   ┌─────────────────────────────┐
                                   │  Statusline (rewrite 3-row)  │  ← existing, restyle
                                   │   → cwd git:(branch) | …     │
                                   │   daemon ✓ · N active · …    │
                                   └─────────────────────────────┘
                                   ┌─────────────────────────────┐
                                   │  AgentChip (⊕ new)           │  ← above Composer
                                   │   @claude-code  (theme.accent border)│
                                   │  Composer (existing)         │
                                   │   > buf█                     │
                                   └─────────────────────────────┘
```

**No new chassis layer.** `<App>` already top-level boxes vertical column. New components slot in.

## §4 — New + modified components

### 4.1 `BannerHeader.tsx` (NEW, ~80 LOC)
- Props: `version, bunVersion, adapters[], cwd`
- Renders 5-6 rows when `width >= 80`, collapses to 1 row `cnkcli vX.Y.Z` otherwise.
- ASCII mascot left-column (3-4 row glyph for Chanakya — substitute for anteater). Use a small literal string constant — NO image, NO render-time computation.
- Color: name in `theme.fg`, version/bun in `theme.dim`, adapters in `theme.info`, cwd in `theme.accent`.
- Mounted ONCE at App-top; no re-render except on terminal resize.
- Version source: `import pkg from '../../package.json' with { type: 'json' }` at module-top (Bun bundles into dist statically). bunVersion source: `process.versions.bun ?? 'node'` (cnkcli runs on Bun; daemon may be Node).

### 4.2 `ToolCallGroup.tsx` (NEW, ~60 LOC)
- Replaces LiveTail.tsx:113-125 `tool_call` + `tool_result` flat rendering.
- Input: ordered events list. Walks pairs by `callId`. When a `tool_call` event arrives without yet-seen `tool_result`, renders `● tool_name(brief_args)` in `theme.info`. When matching `tool_result` arrives later, appends `└ result_summary` in `theme.dim` indented 2 spaces.
- Special-case `tool_call.name === 'Skill'` → render `Skill({args})` with greenish `theme.ok` accent.
- Args summary: first 60 chars, ellipsize.
- Result summary: first 60 chars, ellipsize. If `error` field present in result, color `theme.err`.

### 4.3 `ThinkingTicker.tsx` (NEW, ~50 LOC)
- Renders when selected subagent has `phase ∈ {init, tool, thinking}` AND no terminal event in tail.
- Format: `<Verb>… (<wallSec>s · ↓<inputTokens + outputTokens / 1000>k tokens · <phase>)`
- Verb picked via `["Chanakyaing","Computing","Pondering","Reasoning","Cogitating"][hash(subagentId) % 5]`. Stable per subagent across re-renders. cnkcli-original — NOT Anthropic-brand "Tomfoolering"/"Bunning".
- Color: `theme.accent` for verb + ellipsis, `theme.dim` for elapsed/tokens parens.

### 4.4 `TaskList.tsx` (NEW, ~40 LOC, v1 LITE)
- Static 4-phase tracker. Phases: `init`, `tool`, `message`, `done`.
- Maps subagent's last event-type to current phase via shared classifier from `render/phase.ts` (existing) + `classifyEvent` from `render/streaming.ts` (existing).
- Render: 4-line list `□/■/✓ <phase>`. `■` = current, `✓` = past, `□` = future.
- NOT a real task list (cnk daemon does not emit "task" events). Future work could pipe Anthropic Claude Code's tool-result `result_type=task_create` here.

### 4.5 `AgentChip.tsx` (NEW, ~20 LOC)
- Renders `@<agentName>` in a 1-row bordered box, `borderColor={theme.accent}` `border={true}`.
- Sits between LiveTail and Composer.
- When `activeAgent === null`, hidden.

### 4.6 `Statusline.tsx` (REWRITE 2-row, ~80 LOC after = +30 LOC delta)
Current: 1-row `cnk · N active · M history · Σ Ts wall · daemon✓ · [mode] · active=name`.
Target:
- Row 1: `→ <cwd-collapsed> git:(<branch>) | bun <version> · <activeAgent or '∅'> | <selected.intent or '∅'> | <selected.adapter or '∅'> | daemon✓ · uptime <Ts>`
- Row 2: `daemon ✓ · <N> active · <M> history · Σ <wall> · [<mode>]`
- Read git branch via `git rev-parse --abbrev-ref HEAD` once at App-mount; persist in state. NOT polled per render. Fail soft → branch field shows `?`.
- Uptime source: **cnkcli session uptime** — `Date.now() - process.uptime() * 1000` seeded once at App-mount, ticked via 1s setInterval. NOT daemon-process uptime (daemon persists across cnkcli sessions; would diverge and confuse).

### 4.7 `HintLine.tsx` (EXTEND, ~30 LOC after = +10 delta)
Add keymap text for `x` (cancel selected) + `ctrl+x ctrl+k` (cancel all). Wire `x` key in App.tsx's `useKeyboard` focus='panel' branch to invoke `ctx.cancelSelected()`. Wire `ctrl+x ctrl+k` (2-key chord) — implement chord matcher: first key sets `pendingChord='ctrl-x'` with 1s timeout; second key `ctrl-k` while `pendingChord==='ctrl-x'` → cancel all live subagents. Timer cleared on unmount + on chord completion + on other-key press (chord-abort).

### 4.8 `ActiveHistoryPanel.tsx` (EXTEND, ~30 LOC delta)
- Add `tokens` column (right of `wallSec`): renders `↓<N.N>k` where N = (inputTokens + outputTokens) / 1000.
- Replace `▸ / ' '` markers with `● / ○`.
- Tree-glyph mode: when `active.length <= 5 AND history.length <= 5`, render rows with `├ ┬ └` glyphs in left column instead of bare alignment. Width check still applies (skip glyphs <80 cols).

### 4.9 `LiveTail.tsx` (REWRITE event switch, ~50 LOC delta)
- Replace flat `tool_call (callId)` / `tool_result (callId)` with `ToolCallGroup` collation pass.
- Numbered-list markdown extension (see 4.10).
- Wire `ThinkingTicker` + `TaskList` rendering above tail when `subagentId !== null && phase !== 'done' && phase !== 'error'`.

### 4.10 `render/markdown.ts` (EXTEND, ~30 LOC delta)
- Add `header` MdNode type: matches `/^(#+) (.+)$/` → bold + theme.accent. Level = `#` count.
- Add `numbered` MdNode type: matches `/^(\s*)(\d+)\. (.+)$/` (accepts leading indent for nested) → bullet-style with number prefix.
- Renderer in LiveTail.tsx adds cases for `header` and `numbered`.

### 4.11 `render/types.ts` (TYPE EXTEND, ~5 LOC delta)
- Replace `{ type: 'usage' }` (currently fields-free in cnkcli) with `{ type: 'usage'; inputTokens?: number; outputTokens?: number; cachedTokens?: number }` to match what daemon already writes to JSONL.

### 4.12 `hooks/useSubagents.ts` + `render/phase.ts` (EXTEND, ~30 LOC delta)
- Augment `SubRow` with `tokensIn: number; tokensOut: number; tokensCached: number`.
- Add NEW exported `readAllUsageEvents(subagentId): UsageEvent[]` in `render/phase.ts` — reads FULL JSONL (no 32KB window). Justification: per memory rule [[project_chanakya_cnkcli_chat_active_history_2026_05_13]], `tailEvents()` uses 32KB tail window which misses early events on long-running JSONLs >32KB. `usage` events typically <1KB each; full read is cheap. Filter by `e.type === 'usage'` so unrelated event types are not materialized.
- In `loadSubagents`, accumulate via `readAllUsageEvents(subagentId)` not `tailEvents` — correct from day 1, no undercount.

## §5 — Data flow

```
daemon JSONL ── tailEvents() ── useSubagents() ──┬─ ActiveHistoryPanel (token col)
                                                 │
                                                 ├─ ThinkingTicker (wallSec, tokens, phase)
                                                 │
                                                 └─ TaskList (phase)
                                                
              ── tailEvents() ── useTail() ──── LiveTail (rendered per event w/ ToolCallGroup)
                                              
              (selected only)                  ├─ user_prompt blocks (✓ shipped PR #426)
                                              ├─ ToolCallGroup (⊕ new)
                                              ├─ Skill() invocations (⊕ new — special-case in ToolCallGroup)
                                              ├─ message rows w/ markdown (✓ shipped + ⊕ header/numbered extension)
                                              └─ done/error rows (✓ shipped)
```

ThinkingTicker + TaskList sit ABOVE LiveTail inside ChatView (BEFORE the tail rows) when selected subagent active. When subagent terminal (done/error/cancelled), both disappear and tail shows final state.

## §6 — Edge cases

| Case                              | Behavior                                                                 |
|-----------------------------------|--------------------------------------------------------------------------|
| `NO_COLOR=1`                       | All theme tokens undefined. BannerHeader ASCII still renders. ToolCallGroup glyphs `● └` still print. |
| Terminal `<80 cols`                | BannerHeader collapses to 1-row. ActiveHistoryPanel hides intent column (already). Tree glyphs disabled. |
| No active subagent                 | BannerHeader + AgentChip (or hidden) + ActiveHistoryPanel empty-state + Composer. LiveTail says "no subagents active". |
| Daemon offline                     | Statusline `daemon ✗` red. Banner unchanged. Composer accepts input but dispatch error toast. |
| Selected subagent has zero events  | LiveTail empty. ThinkingTicker hidden until first event (phase=init). |
| Usage event missing inputTokens    | Treat as 0. Don't crash. |
| Multiple subagents simultaneous    | Banner shows count. Selected one is the LiveTail/Ticker/TaskList subject. |
| `git rev-parse` fails              | Branch field shows `?`. |
| `process.cwd()` outside `$HOME`    | Path shown verbatim, no `~` collapse. |

## §7 — Testing

### 7.1 Preserved
- All existing cnkcli vitest passes (current main: 206 tests, target: ≥206). NO test deletions.
- All existing cnk vitest passes (current main: 620 tests). cnk source NOT touched in this PR.

### 7.2 New
- `BannerHeader.test.tsx`: snapshot for `120x40`, `80x24`, `NO_COLOR=1`. Asserts mascot ASCII present + name + version + cwd.
- `ToolCallGroup.test.tsx`: pairs `tool_call` + `tool_result` by callId, renders `●` + `└`. Skill special-case renders distinctly.
- `ThinkingTicker.test.tsx`: phase=init/tool/thinking renders w/ verb + tokens + wallSec. phase=done hides.
- `TaskList.test.tsx`: phase=init renders `■ init / □ tool / □ message / □ done`. phase=done renders all `✓` except `■ done`.
- `AgentChip.test.tsx`: renders `@name` when activeAgent set, null otherwise.
- `Statusline.test.tsx`: extend existing — assert 3-row format incl. branch, uptime, daemon glyph.
- `HintLine.test.tsx`: extend — assert `x` + `ctrl+x ctrl+k` keymap text present in panel focus.
- `ActiveHistoryPanel.test.tsx`: extend — assert `● / ○` markers + tokens column rendered.
- `markdown.test.ts`: extend — `# header` → bold header node, `1. text` → numbered node.
- `useSubagents.test.ts`: extend — accumulator sums usage events into tokensIn/Out.
- `App.test.tsx`: integration — `x` key in panel focus invokes cancel; `ctrl+x ctrl+k` chord invokes cancel-all.

### 7.3 PTY visual smoke
- `script -q render.txt /bin/sh -c 'stty rows 40 cols 120; bun packages/cnkcli/dist/main.js'` (memory rule [[project_chanakya_cnkcli_chat_active_history_2026_05_13]]: macOS `script` needs `stty rows/cols`).
- Visual assertion: banner row 1-6 contains "cnkcli", composer row 39 contains `>`, statusline row 37-38, agent panel rows 32-36.

## §8 — Out-of-scope (deferred, justified)

- **Main reasoning agent loop**: architectural, weeks of work. Different product. Not this PR.
- **Anteater mascot + Anthropic brand**: trademark. Use substitution per §1.
- **Live streaming chunks in composer area** (Codex CLI pattern): different paradigm. Compose v1 stays line-buffered.
- **Slash autocomplete dropdown with timing**: ⊕-but-defer. Big surface area. Separate PR.
- **OSC8 hyperlinks in markdown**: opentui support unverified.
- **Anthropic-account session limit warning**: no source data.
- **Per-token cost/dollar display**: no pricing table; per-token cost differs per adapter.
- **"Context: NN% remaining" budget tracker**: no token-budget per subagent. Defer.
- **Animation of thinking verb**: keep static per session.

## §9 — Implementation order (14 phases)

Phases ordered by dependency. Each phase yields runnable code w/ tests green before next.

```
P1.   render/types.ts          — extend usage event w/ token fields                  ~5 LOC
P2.   hooks/useSubagents.ts    — accumulator tokensIn/Out                            ~20 LOC + 1 test
P3.   render/markdown.ts       — header + numbered nodes                             ~30 LOC + 2 tests
P4.   ui/BannerHeader.tsx      — new component                                       ~80 LOC + 1 test
P5.   ui/ToolCallGroup.tsx     — new component                                       ~60 LOC + 1 test
P6.   ui/ThinkingTicker.tsx    — new component                                       ~50 LOC + 1 test
P7.   ui/TaskList.tsx          — new component                                       ~40 LOC + 1 test
P8.   ui/AgentChip.tsx         — new component                                       ~20 LOC + 1 test
P9.   ui/Statusline.tsx        — rewrite 3-row                                       ~30 LOC delta + 1 test extend
P10.  ui/HintLine.tsx          — extend keymap + x/ctrl-x ctrl-k                     ~10 LOC delta + 1 test extend
P11.  ui/ActiveHistoryPanel.tsx — tokens column + tree-glyph + ●/○                   ~30 LOC delta + 1 test extend
P12.  ui/LiveTail.tsx          — wire ToolCallGroup + ThinkingTicker + TaskList +
                                  markdown extension renderer                        ~50 LOC delta + 1 test extend
P13.  ui/App.tsx               — mount BannerHeader top, AgentChip above Composer,
                                  cancel-selected key + chord + update HELP MODAL
                                  text to include new keymap entries                 ~30 LOC delta + 1 integration test
P14.  ui/App.test.tsx          — PTY smoke (optional, manual run before PR)
```

Total: ~455 LOC src + tests, well under 1500 target.

## §10 — Backward compat

- Existing tests PRESERVED, not modified except extensions for new behavior. If a test FAILS, it is a bug.
- CockpitView untouched. Cockpit mode users unaffected.
- Slash commands untouched.
- `cnkcli` binary entry-point untouched.
- Daemon contract untouched.

## §11 — Rollback strategy

Each phase = independent commit. If P12 (LiveTail wiring) breaks rendering, P1-P11 still ship safely. PR-ready gate requires P1-P13 all green; P14 (PTY visual smoke) is manual + optional but should be run before merge for confidence.

## §12 — Verification checklist (PR-ready gate)

- [ ] All 25 rows in §1 reach ✓/⊕/⊜/✗.
- [ ] LOC budget ≤ 1500 src (excl. tests).
- [ ] All cnkcli vitest pass (≥206).
- [ ] All cnk vitest pass (≥620) — should be unchanged, smoke check.
- [ ] PTY smoke render at 120x40 visually resembles screenshot #1 layout block.
- [ ] PTY smoke render at NO_COLOR=1 still readable.
- [ ] No new dependencies in `packages/cnkcli/package.json`.
- [ ] README + CHANGELOG entries added.

## §13 — Risks

| Risk                                                    | Mitigation                                                                 |
|---------------------------------------------------------|----------------------------------------------------------------------------|
| Tree-glyph rendering broken in some terminals            | Width-gated; falls back to bare alignment <80 cols.                        |
| `git rev-parse` slow on first mount                      | Cache result, run once. Fail soft → `?`.                                   |
| Usage event field-name drift between adapters            | Verify in implementation. All 6 adapters (claude/codex/opencode/gemini/antigravity/mock) currently emit `inputTokens, outputTokens, cachedTokens` — confirmed by grep at spec-writing time. |
| ToolCallGroup orphan tool_call (no matching result)      | Render `●` alone with `└ (no result yet)` placeholder; replaced when result arrives. |
| Token accumulator undercounts on long JSONL >32KB        | **MITIGATED**: `readAllUsageEvents` reads full file (NOT 32KB tail window). Per memory rule on `tailEvents` truncation. Costs one full-file read per subagent per refresh — usage events are small, accumulator runs every 1s tick, JSONLs rarely exceed a few MB. Acceptable. |
| Markdown extension regex too greedy                      | Unit tests cover both positive and negative cases (`5.5 inches` should NOT become numbered bullet; `\d+\. ` requires the space). |
| Skill emit-shape drift if daemon adapter renames it      | Verified at spec-write time: `packages/cnk/src/adapters/claude.ts:260-261` emits `{type:'tool_call', name: String(b.name ?? '')}` w/ `b.name` from upstream tool_use block. Claude Code's `Skill` tool emits as `name='Skill'`. If renamed upstream, ToolCallGroup falls back to generic render — no crash. |

## §14 — Stop conditions for autonomous run

1. Spec advisor #2 review applied.
2. writing-plans → 14-phase plan committed.
3. subagent-driven-development executes all 14 phases. Each phase ends w/ test green.
4. /code-review:code-review or /review per diff-size routing.
5. /ship → PR URL.
6. **Inform user with PR URL.**

If any phase fails repeatedly (>3 retries), STOP, write state-doc to `docs/superpowers/specs/2026-05-14-cnkcli-claude-code-visual-clone-IMPL-NOTES.md`, surface to user with what's blocked.

## §15 — One-line summary

Re-skin cnkcli OpenTUI chassis to read as Claude Code's UX family — banner, tool-call bullets, thinking ticker, agent footer with tokens — while OWNING the substitutions (mascot/name/brand) and the architectural drops (no main agent, no Anthropic promo). ~455 LOC. 14 phases. Tests preserved.
