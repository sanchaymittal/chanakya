# cnkcli focus state machine + detail modal + intent + formatting

**Date:** 2026-05-13
**Status:** Spec — awaiting advisor approval
**Branch:** `feat/cnkcli-focus-detail-modal` (off PR #422 head `fe818b2`)
**Stacked on:** PR #422 (cnkcli Chat ACTIVE+HISTORY panels — OPEN)
**Related:** `2026-05-13-cnkcli-chat-active-history-design.md`, `project_chanakya_cnkcli_p4_polish_gap_2026_05_13`

## 1. Intent

PR #422 ships ACTIVE+HISTORY panels with unified Ctrl-N/P navigation. User feedback 2026-05-13 22:24: panels are great but want richer interaction:

User verbatim: *"i can toggle at the agents view which is great here ... so i'm thinking of this same format where chat lives up and have good formating and then, we have the status line below where you can toggle between active and history using the side arrow keys. and once on active you can toggle up and down. and is there a way that the intent can be surface as well? and once on the list and then enter this will open up history we are perceiving now and then esc to close it. and we need formating to be shown and perceived."*

Translates to four bundled changes:

1. **Focus state machine**: Composer ↔ Panel ↔ Modal. Esc cycles. Arrow keys reinterpreted per focus.
2. **Intent column**: surface dispatched intent on each row, derived from first JSONL line.
3. **Full-screen detail modal**: Enter on row opens JSONL drill-down. Esc closes.
4. **Color / formatting**: distinguish phase (running/done/error/cancelled) via color, padding, visual hierarchy.

Plus **2 PR #422 review fixes** folded in:

5. **`history.ts:52` dead `running` skip** — replace logic so running subagents truly don't render in HISTORY.
6. **`history.ts:58-59` `wallSec ≈ 0`** — derive `startedAt` from first JSONL event ts, not file mtime.

## 2. User-confirmed decisions via AskUserQuestion

- **Focus entry:** Esc from Composer → Panel (state machine). Esc from Panel → Composer. Enter on row → Modal. Esc from Modal → Panel.
- **Intent source:** read first JSONL line per subagentId (cache by subagentId+mtimeMs). Fallback '?' if event not yet emitted.
- **Detail modal:** full-screen JSONL drill-down (not inline, not split-pane). Scrollable. Esc closes.

## 3. Focus state machine

```
┌──────────────┐  Esc   ┌──────────────┐  Enter   ┌──────────────┐
│   Composer   │ ─────► │    Panel     │ ───────► │  DetailModal │
│              │ ◄───── │              │ ◄─────── │              │
└──────────────┘  Esc   └──────────────┘   Esc    └──────────────┘
   ↑           Type chars           ↑                    ↑
   │           Up/Down: prompt hist │ Left/Right: A↔H    │ Up/Down: scroll
   │                                │ Up/Down: row nav   │ Esc: close
   │                                │ Enter: open modal  │
   └─ default on launch             └─ which panel focused tracked as
                                       `panelFocus: 'active' | 'history'`
```

State variables in App.tsx:

```ts
type Focus = 'composer' | 'panel' | 'modal'
type PanelFocus = 'active' | 'history'

const [focus, setFocus] = useState<Focus>('composer')
const [panelFocus, setPanelFocus] = useState<PanelFocus>('active')
const [modalSubagentId, setModalSubagentId] = useState<string | null>(null)
```

**Key routing:**

```ts
useKeyboard((key) => {
  // Modal mode
  if (focus === 'modal') {
    if (key.name === 'escape') { setFocus('panel'); setModalSubagentId(null); return }
    if (key.sequence === 'j' || key.name === 'down') { /* scroll modal */ return }
    if (key.sequence === 'k' || key.name === 'up') { /* scroll modal up */ return }
    return  // Modal swallows keys
  }
  // Panel mode
  if (focus === 'panel') {
    if (key.name === 'escape') { setFocus('composer'); return }
    if (key.name === 'left') { setPanelFocus('active'); return }
    if (key.name === 'right') { setPanelFocus('history'); return }
    if (key.name === 'up') { navigateInFocusedPanel(-1); return }
    if (key.name === 'down') { navigateInFocusedPanel(+1); return }
    if (key.name === 'return') {
      setFocus('modal')
      setModalSubagentId(selectedId)
      return
    }
    return  // Panel swallows other keys
  }
  // Composer mode (default) — existing handlers (Alt-1/2, Ctrl-C, Tab, etc.)
  // Esc → enter Panel mode
  if (key.name === 'escape' && modal === null) {
    if (combined.length > 0) setFocus('panel')
    return
  }
  // ... existing keybinds ...
})
```

**Auto-select within panel:** when Left/Right toggles panelFocus, if no item in that panel is currently selected, auto-select index 0 of the new panel. selectedId persists across toggles when possible.

**Composer ↑/↓ for prompt history**: only fires when `focus === 'composer'`. Composer's existing `useKeyboard` already returns early if `disabled` — extend by checking parent focus too, OR add gating prop. Cleanest: pass `disabled={focus !== 'composer'}` so existing Composer code handles it (no Composer changes).

**Composer Ctrl-N/Ctrl-P (deprecated)**: PR #422 used Ctrl-N/Ctrl-P for unified navigation. Keep as backup keybinds (don't remove) so existing muscle memory + scripts work. Tab and Alt-1/2 unchanged.

## 4. Intent column

### 4.1 Where intent lives in JSONL

Per `packages/cnk/src/`, the daemon writes a `request` or first-line entry containing the user's intent. Need to verify exact shape.

```bash
head -5 ~/.cnk/subagents/<uuid>.jsonl
```

Expected first line (per JSONL contract): `{ "ts": "...", "event": { "type": "subagent_started", "agent": "claude-code", "cwd": "/path" } }` followed by a second line with intent OR intent embedded somewhere.

**Spec implementation note:** during Task 1 of plan, verify the exact field. Likely options:
- `intent` field on `subagent_started` event
- `request` event with `intent`
- separate `{event: {type: 'request', intent: '...'}}` line

Add helper:

```ts
// src/render/intent.ts (new)
export function readIntent(subagentId: string): string | null {
  // Read first 4KB of JSONL, parse lines, find intent field on
  // subagent_started or request event. Return null if not found.
}
```

### 4.2 Cache

```ts
// src/render/intent.ts
interface IntentCacheEntry { mtimeMs: number; intent: string | null }
const cache = new Map<string, IntentCacheEntry>()

export function getIntent(subagentId: string, mtimeMs: number): string | null {
  const hit = cache.get(subagentId)
  if (hit && hit.mtimeMs === mtimeMs) return hit.intent
  const intent = readIntent(subagentId)
  cache.set(subagentId, { mtimeMs, intent })
  return intent
}
```

Module-level Map. ~100 entries × ~120 bytes per intent = small. No LRU needed at this scale.

### 4.3 Row rendering

ActiveHistoryPanel rows gain an intent column. Format:

```
▸ claude-code  thinking   "review pr 422"           12s
  codex        running    "review pr 422"            8s
```

Intent truncated to (panel_width - other_columns - padding). On narrow terminals, drop intent column entirely (similar to Statusline `· N history` width-conditional).

## 5. Detail modal

### 5.1 Trigger

Enter on selected row when `focus === 'panel'` → `setFocus('modal')`, `setModalSubagentId(selectedId)`.

### 5.2 Render

New component `src/ui/DetailModal.tsx`:

```tsx
export interface DetailModalProps {
  subagentId: string
  scrollOffset: number  // managed by App, advanced via j/k
}

// Reads full JSONL via tailEvents() but with maxBytes = unlimited (or large, e.g., 1 MB).
// Renders header (intent, cwd, started) + scrollable event log.
// Format event types with light formatting (color, padding) — see §6.
```

Modal overlays the entire box area BETWEEN top of terminal and Statusline. Statusline + Composer remain visible (Composer is `disabled={focus !== 'composer'}`).

### 5.3 Scrolling

`j` / `down` arrow advances offset by 1; `k` / `up` arrow retreats. Bounded `[0, eventCount - viewportHeight]`. `g` jumps to top, `G` to bottom (codex-precedent).

### 5.4 Close

`Esc` returns focus to Panel. Modal subagentId cleared.

## 6a. Keybind hint footer

Below the focused panel (and above Statusline), render a thin hint line tailored to current focus state:

```
focus='composer': (no hint — composer hint is the prompt itself + █ cursor)

focus='panel' on ACTIVE:
  ↑↓ nav · ←→ panel · Enter detail · Esc back to composer

focus='panel' on HISTORY:
  ↑↓ nav · ←→ panel · Enter detail · Esc back to composer

focus='modal':
  ↑↓ / j k scroll · g/G top/bottom · Esc close
```

Component: `src/ui/HintLine.tsx`. Receives `focus` + `panelFocus` props, renders single `<text color={theme.dim}>` line. Always one row tall. Position: directly above Statusline (so user sees it whenever non-composer focus is active).

When `focus === 'composer'`, hint line collapses to empty (`return null`) — keeps composer area clean.

## 6b. Window-opened visual for DetailModal

Modal renders with explicit border to convey "window opened" affordance:

```
┌── subagent uuid-abc · claude-code ─────────────────────────┐
│ intent: review pr 422                                       │
│ cwd: ~/proj                                                 │
│ started: 2026-05-13 14:23 (12s ago)                         │
├─────────────────────────────────────────────────────────────┤
│ subagent_started agent=claude-code cwd=~/proj               │
│ tool_call ls (c1)                                           │
│ tool_result (c1)                                            │
│ thought: scanning README...                                 │
│ message: "Found 3 files matching the pattern..."            │
│ done: ok                                                    │
│                                                             │
│                                                             │
└── ↑↓/jk scroll · g/G top/bottom · Esc close ────────────────┘
```

opentui-react `<box>` supports `border` style via `borderStyle="single"` (verified in earlier PR work — used in PR #411 era + present in opentui ANSI library). The border itself provides the "window opened" cue.

Composer + Statusline remain visible BELOW the modal (modal occupies the rows above Statusline). User retains visual context of where they came from.

**Inside the bottom border**, embed the Esc hint inline (codex-precedent: hint baked into border).

## 6. Color + formatting

opentui-react `<text color={...}>` accepts color tokens. Use a small palette:

```ts
// src/ui/theme.ts (new)
export const theme = {
  accent: '#7aa2f7',       // selected row marker, links
  dim: '#565f89',          // dividers, secondary text
  ok: '#9ece6a',           // done phase
  err: '#f7768e',           // error phase
  warn: '#e0af68',         // cancelled phase
  info: '#7dcfff',         // running, thinking
  fg: '#c0caf5',           // primary text
  muted: '#414868',        // borders
}
```

(Tokyo Night-ish palette as default. Single-source-of-truth — Statusline + ActiveHistoryPanel + DetailModal all read from `theme`.)

Apply:
- Phase column gets color per phase value (`ok`/`err`/`warn`/`info`)
- `▸` selection marker = `accent`
- Section dividers (`── ACTIVE ──...`) = `dim`
- Statusline label `[chat]` = `accent`
- Intent string = `fg`
- Age + wall numerics = `dim`
- Detail modal header = `accent` for title; events same scheme as panel

Padding: insert blank line between ACTIVE section and HISTORY section. Insert blank line above ACTIVE section (between LiveTail and panels). Improves visual breathing.

**No-color fallback:** detect `process.env.NO_COLOR` and skip color attributes. Render falls back to monochrome.

## 7. PR #422 review fixes folded in

### 7.1 Issue 1: dead `running` skip (history.ts:52)

Current:
```ts
const phase = derivePhaseFromEvents(events)
if (phase === 'running') continue  // dead — never returns 'running'
```

Replacement — actually filter active subagents from HISTORY:

```ts
// Cross-reference with live subagents from DB. Any subagentId that appears
// in listLiveSubagents() is filtered out of HISTORY (lives in ACTIVE only).
const activeIds = new Set(listLiveSubagents(defaultIsAlive).map((r) => r.subagentId))

for (const { id, mtimeMs } of entries) {
  if (activeIds.has(id)) continue  // skip — this subagent is currently active
  // ... existing logic ...
}
```

This makes the filter ACTUAL: any subagent currently in cnk.db with alive PID won't appear in HISTORY.

### 7.2 Issue 2: wallSec ≈ 0 (history.ts:58-59)

Current:
```ts
const startedAt = mtimeMs
const wallSec = last
  ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
  : 0
```

Replacement — derive startedAt from first JSONL event's wrapper ts:

```ts
// src/render/phase.ts (new helper)
export function firstEventTs(subagentId: string, maxBytes = 4096): string | null {
  // Read FIRST N bytes of JSONL, parse first line, return wrapper.ts.
}

// In history.ts:
const firstTs = firstEventTs(id)
const startedAt = firstTs ? Date.parse(firstTs) : mtimeMs  // fallback if file truncated
const wallSec = last
  ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
  : 0
```

Now wallSec reflects actual run duration.

## 8. Components

### New

| Path | Role |
|---|---|
| `src/ui/DetailModal.tsx` | Full-screen JSONL drill-down w/ border (single-line box) + inline Esc hint. Scrollable. j/k/g/G + Esc keys. |
| `src/ui/HintLine.tsx` | Single-row hint above Statusline. Renders focus-aware keybind hints. Returns null when focus='composer'. |
| `src/render/intent.ts` | `readIntent` + cached `getIntent`. Reads first JSONL line. |
| `src/ui/theme.ts` | Color tokens. NO_COLOR fallback. |
| `src/render/phase.ts` adds `firstEventTs` | Reads first JSONL line wrapper ts. |

### Modified

| Path | Change |
|---|---|
| `src/ui/App.tsx` | Focus state machine (`focus`, `panelFocus`), arrow-key routing, modal trigger/close, pass `focus`+`panelFocus` to ChatView, pass `disabled={focus !== 'composer'}` to Composer |
| `src/ui/ChatView.tsx` | Receive `focus`+`panelFocus` props, hide ActiveHistoryPanel when modal open (render `DetailModal` instead) |
| `src/ui/ActiveHistoryPanel.tsx` | Take `focus: 'active' | 'history' | null` prop, render focused panel with border/highlight, add intent column, apply color tokens |
| `src/ui/Statusline.tsx` | Apply theme colors (accent for `[chat]`, dim for separators) |
| `src/render/history.ts` | Fix `running` skip via `listLiveSubagents` cross-reference + fix `startedAt` via `firstEventTs` |
| `src/render/types.ts` | Add `intent?: string` to `HistoryRow` |
| `src/hooks/useSubagents.ts` | Adapt `loadSubagents` to attach `intent` via `getIntent` |

### Carry over

- `useTail`, `useSubagents`, `useHistory` data-flow logic — unchanged interface; intent populated downstream
- Slash router, daemon client, mode persistence — untouched
- Cockpit mode — untouched (focus state machine for Cockpit deferred — see §13)

## 9. Data flow

```
~/.cnk/cnk.db        useSubagents ─► rows + getIntent ─► rows w/ intent ┐
                                                                         ├─► ActiveHistoryPanel
~/.cnk/subagents/*   useHistory   ─► history + getIntent ────────────────┤   (focus-aware render)
                                                                         │
                     User key event ─► App focus state ─► routing ───────┼─► Composer (disabled if !composer)
                                                                         │
                     Enter on row  ─► setModalSubagentId, setFocus('modal')─► DetailModal
                                                                         │
                                                                         └─► Statusline (always visible)
```

## 10. Testing

| Layer | Tests |
|---|---|
| `intent.test.ts` | `readIntent` extracts from various JSONL shapes (subagent_started w/ intent / request event / missing). `getIntent` returns cached on second call. |
| `firstEventTs.test.ts` | Reads first line's `ts` correctly. Handles empty file / truncated JSON. |
| `history.test.ts` (extend) | `wallSec` now computed correctly from firstEventTs. Active subagents filtered via `listLiveSubagents` mock. |
| `theme.test.ts` | `NO_COLOR=1` env disables colors. Palette tokens stable. |
| `DetailModal.test.tsx` | Renders header (intent/cwd/started) + first N events. j/k scrolls. Esc closes (testable via callback prop). |
| `ActiveHistoryPanel.test.tsx` (extend) | Intent column renders. Focused panel has border. `focus={'active'\|'history'\|null}` prop branches. |
| `App.test.tsx` (extend) | Focus transitions: Composer → Esc → Panel → Enter → Modal → Esc → Panel → Esc → Composer. Composer disabled while panel/modal focused. |

Target: ≥160 tests (PR #422 had 147/148 baseline; ~15 new tests).

## 11. LOC budget

| Piece | LOC |
|---|---|
| `DetailModal.tsx` | ~120 |
| `intent.ts` | ~60 |
| `theme.ts` | ~30 |
| `firstEventTs` in `phase.ts` | ~25 |
| `App.tsx` focus state + routing | ~80 |
| `ChatView.tsx` modal swap + props | ~30 |
| `ActiveHistoryPanel.tsx` intent + colors + focus border | ~60 |
| `Statusline.tsx` theme apply | ~15 |
| `history.ts` running-filter + wallSec fix | ~25 |
| `useSubagents.ts` intent attach | ~15 |
| `types.ts` HistoryRow.intent | ~3 |
| Tests | ~400 |
| Docs (README + CHANGELOG) | ~60 |
| **Total** | **~923** |

Single PR. No phased split.

## 12. Error handling

- **JSONL missing / empty** — `readIntent` returns `null`; row shows `'?'` for intent
- **JSONL corrupted first line** — `firstEventTs` returns `null`; `startedAt` falls back to file mtime (current behavior)
- **NO_COLOR set** — all color tokens collapse to no-op; layout preserved
- **Modal opened on subagent whose JSONL gets deleted** — `tailEvents` returns `[]`; modal shows header only + empty body
- **Composer focused while panel has 0 rows** — Esc still works (Esc from Composer is a no-op when `combined.length === 0`; user gets no visible feedback but no crash)

## 13. Out of scope (defer to future spec)

- Cockpit-mode focus state machine (this spec covers Chat-mode only)
- Streaming agent reply chunks in composer area
- Slash autocomplete dropdown
- Markdown rendering for assistant text
- Startup ASCII banner
- Message identification (user `>` markers + agent reply blocks)
- Mouse support
- Resize-driven re-layout

## 14. Decision log

- **Focus state machine over modifier-disambiguation.** User picked Esc-from-Composer flow. Cleaner ergonomics; standard TUI pattern (vim, less, htop all use modal focus).
- **Intent cached by subagentId+mtimeMs.** mtimeMs is stable for finished JSONLs (no further writes), so cache hits are perfect. Active subagents' mtime ticks per write — cache miss per render but still bounded read.
- **NO_COLOR honored.** Standard convention (no-color.org). Statusline color isn't load-bearing; mono fallback fine.
- **Cross-reference `listLiveSubagents` for HISTORY filter.** Cleaner than trying to derive "running" from JSONL alone. Adds 1 DB query per `listHistorySubagents()` call but that's already 5s tick — bounded.
- **firstEventTs reads first 4KB.** Sufficient for any reasonable first line; bounded.
- **DetailModal scrolls via j/k/g/G.** Codex / vim precedent. Up/Down arrows also work (user-friendly fallback).
- **PR #422 review fixes folded.** Not a separate PR — `running` skip + wallSec are small adjacent edits in the same file that this PR modifies anyway. Keeps git history coherent.

## 15. Open questions for advisor

1. **Should this stack on PR #422 OR replace it?** Currently stacked off `fe818b2`. If user merges #422 first, this rebases onto main cleanly. If reviewer wants this all in one PR, can squash #422's commits into this branch and close #422.
2. **Focus state on initial launch.** Spec says `'composer'` default. Should we instead start with `'panel'` focus when active subagents exist? (Codex-precedent: composer focused by default; switching to active list is opt-in.)
3. **Tab key.** Currently opens AgentPicker modal. Should it also serve as panelFocus toggle when `focus === 'panel'` (Tab between active/history)? Spec uses Left/Right for that; Tab keeps current behavior. Verify acceptable.

## 16. References

- `[[project_chanakya_cnkcli_chat_active_history_2026_05_13]]` — PR #422 (parent)
- `[[project_chanakya_cnkcli_p4_polish_gap_2026_05_13]]` — polish gap incl. color/format
- `[[feedback_keybind_disambiguation_strategies_2026_05_12]]` — Pattern B (focus-state machine) used here
- codex-rs/tui detail view + j/k scrolling precedent
- opentui-react `<text color={...}>` API
