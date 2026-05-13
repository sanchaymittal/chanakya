# cnkcli Chat mode — Active + History panels

**Date:** 2026-05-13
**Status:** Spec — awaiting advisor review
**Branch:** `feat/cnkcli-chat-active-history` (off main `11132a9`)
**Builds on:** `2026-05-13-cnkcli-modal-redesign-design.md` (P1 merged)
**Related:** `project_chanakya_cnkcli_p4_polish_gap_2026_05_13` (separate polish work — color/banner/streaming)

## 1. Intent

Chat mode currently shows a single subagent's live tail (or empty state). Extend it: below the chat scrollback and above the Statusline+Composer, render two small panels:

- **Active**: running subagents (same data as Cockpit's table, condensed)
- **History**: last 20 finished JSONL files on disk (done/error/cancelled)

User selects an item via Ctrl-N/Ctrl-P (unified across both panels). Selected item drives the inline LiveTail content above the panels — for active subagents, real-time events; for history, the tail of the already-finished JSONL.

Per user verbatim 2026-05-13: *"below the chat, there should be active and then history as well. considering json can be observed and all. you can toggle through the old agent activity and the active ones as well if selected."*

User picks captured via AskUserQuestion:
- Layout: **Extend Chat mode** (not new mode, not replace Cockpit)
- Navigation: **Ctrl-N/P unified** across both panels (active first, then history)
- History scope: **Last 20 finished**

## 2. Why Chat-mode extension (not Cockpit, not Fleet)

Cockpit mode already has a full table of active subagents. Adding History to Cockpit duplicates effort with low marginal value. Fleet mode would have been the natural home but user wants this *visible by default* in Chat — the most-used mode — so users notice activity without switching modes.

Trade-off: Chat mode bottom area gets denser. Mitigated by capping each panel to a few rows.

## 3. Components

### New

| Path | Role |
|---|---|
| `src/render/history.ts` | Pure-module helper: `listHistorySubagents(limit)` reads `~/.cnk/subagents/*.jsonl` filesystem, sorts by mtime DESC, returns metadata for finished entries |
| `src/hooks/useHistory.ts` | React hook: `fs.watch(jsonlDir())` + 5s polling tick → returns `HistoryRow[]` |
| `src/ui/ActiveHistoryPanel.tsx` | Renders Active section + History section, unified selection cursor (Ctrl-N/P) |

### Modified

| Path | Change |
|---|---|
| `src/ui/ChatView.tsx` | Render order: ScrollbackEmitter (existing) → LiveTail (existing, scoped to selected subagent) → ActiveHistoryPanel (new). Selection state lifted from App. |
| `src/ui/App.tsx` | Track unified `selectedIdx` across active + history (currently only active). History items have `subagentId` set; useTail handles them the same way. Ctrl-N/Ctrl-P bounds become `[0, active.length + history.length - 1]`. |
| `src/render/types.ts` | Add `HistoryRow` type (`subagentId`, `adapter`, `phase`, `startedAt`, `lastEventTs`, `wallSec`) |

### Carry over unchanged

- `useSubagents` — keeps providing live rows
- `useTail` — keeps tailing whichever subagent is selected (works for both active and history; history just won't emit new events)
- ScrollbackEmitter — unchanged
- Cockpit mode + CockpitTable — unchanged

## 4. Data flow

```
~/.cnk/cnk.db ─────► listLiveSubagents (PID alive filter) ──► useSubagents ──► active rows
                                                                                    │
                                                                                    ├──► ActiveHistoryPanel
                                                                                    │
~/.cnk/subagents/  ─► listHistorySubagents (mtime sort, top 20) ──► useHistory ─────┘
  *.jsonl

selectedIdx → maps to row (active or history) → row.subagentId → useTail(subagentId) → LiveTail content
```

## 5. `listHistorySubagents` algorithm

```ts
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { jsonlDir, isValidSubagentId } from './paths.js'
import { tailEvents, classifyPhase, lastEventTs } from './phase.js'

export interface HistoryRow {
  subagentId: string
  adapter: string         // from subagent_started event in tail
  phase: 'done' | 'error' | 'cancelled' | 'running' | 'unknown'
  startedAt: number       // unix ms from subagent_started.ts, fallback to file ctime
  lastEventTs: string | null
  wallSec: number         // (lastEventTs - startedAt) / 1000, or current wall if no last
}

export function listHistorySubagents(limit = 20): HistoryRow[] {
  const dir = jsonlDir()
  let entries: { id: string; mtimeMs: number }[]
  try {
    entries = readdirSync(dir)
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => n.slice(0, -'.jsonl'.length))
      .filter(isValidSubagentId)
      .map((id) => ({ id, mtimeMs: statSync(join(dir, `${id}.jsonl`)).mtimeMs }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
  } catch {
    return []
  }

  const rows: HistoryRow[] = []
  for (const { id, mtimeMs } of entries) {
    const events = tailEvents(id)
    const phase = derivePhaseFromEvents(events)
    if (phase === 'running') continue  // exclude active (those come from useSubagents)
    const startedEvt = events.find((e) => e.type === 'subagent_started') as { adapter?: string; ts?: string } | undefined
    const adapter = startedEvt?.adapter ?? 'unknown'
    const startedAt = startedEvt?.ts ? Date.parse(startedEvt.ts) : mtimeMs
    const last = lastEventTs(id)
    const wallSec = last
      ? Math.max(0, Math.floor((Date.parse(last) - startedAt) / 1000))
      : 0
    rows.push({ subagentId: id, adapter, phase, startedAt, lastEventTs: last, wallSec })
    if (rows.length >= limit) break
  }
  return rows
}

function derivePhaseFromEvents(events: AgentEvent[]): 'done' | 'error' | 'cancelled' | 'running' | 'unknown' {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e.type === 'done') return 'done'
    if (e.type === 'error') return 'error'
    // optional: 'cancelled' event if cnk daemon emits one
  }
  // If no terminal event, fall back to classifyPhase + check whether PID was active
  // For history listing we don't have PID context — treat unknown.
  return 'unknown'
}
```

`isValidSubagentId` already exists in `paths.ts`.

## 6. `useHistory` hook

```ts
import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { listHistorySubagents, type HistoryRow } from '../render/history.js'
import { jsonlDir } from '../render/paths.js'

export function useHistory(limit = 20): HistoryRow[] {
  const [rows, setRows] = useState<HistoryRow[]>(() => listHistorySubagents(limit))
  useEffect(() => {
    const refresh = (): void => setRows(listHistorySubagents(limit))
    const tick = setInterval(refresh, 5000)
    let watcher: ReturnType<typeof watch> | null = null
    try {
      watcher = watch(jsonlDir(), { persistent: false }, refresh)
    } catch {
      /* dir absent */
    }
    return () => {
      clearInterval(tick)
      try { watcher?.close() } catch { /* ignore */ }
    }
  }, [limit])
  return rows
}
```

Same fs.watch + interval pattern as `useSubagents`. 5s tick is slower than useSubagents's 1s because history changes less frequently. fs.watch fires immediately on file changes — interval is fallback for missed events on some filesystems.

## 7. `ActiveHistoryPanel` render

```tsx
import React from 'react'
import type { SubRow } from '../hooks/useSubagents.js'
import type { HistoryRow } from '../render/history.js'

export interface ActiveHistoryPanelProps {
  active: SubRow[]
  history: HistoryRow[]
  selectedIdx: number  // unified: 0..active.length-1 = active, active.length..total-1 = history
}

function fmtAge(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86400)}d`
}

export function ActiveHistoryPanel({ active, history, selectedIdx }: ActiveHistoryPanelProps): React.ReactNode {
  const total = active.length + history.length
  if (total === 0) {
    return (
      <box flexDirection="column">
        <text>── no subagents — dispatch one to begin ──</text>
      </box>
    )
  }
  return (
    <box flexDirection="column">
      <text>── ACTIVE ({active.length}) ──────────────────</text>
      {active.length === 0 ? (
        <text>  (none running)</text>
      ) : (
        active.map((r, i) => {
          const marker = i === selectedIdx ? '▸' : ' '
          return (
            <text key={r.subagentId}>
              {`${marker} ${r.adapter.padEnd(14)}  ${r.phase.padEnd(8)}  ${r.wallSec}s`}
            </text>
          )
        })
      )}
      <text>── HISTORY ({history.length}) ──────────────────</text>
      {history.length === 0 ? (
        <text>  (no finished subagents)</text>
      ) : (
        history.map((r, i) => {
          const globalIdx = active.length + i
          const marker = globalIdx === selectedIdx ? '▸' : ' '
          const ageMs = Date.now() - (r.lastEventTs ? Date.parse(r.lastEventTs) : r.startedAt)
          const age = fmtAge(Math.floor(ageMs / 1000))
          return (
            <text key={r.subagentId}>
              {`${marker} ${r.adapter.padEnd(14)}  ${r.phase.padEnd(8)}  ${age} ago`}
            </text>
          )
        })
      )}
    </box>
  )
}
```

Row height bound: max ~25 rows (ACTIVE header + 10 active rows + HISTORY header + 20 history rows + (none/empty) lines + 4 spacing). In practice typical = `2 + active_n + history_n` rows where active is usually 0-5 and history is 0-20. Capped via `slice(0, MAX_HISTORY=20)`.

Per advisor's I1 from Task 8 review: when ChatView's `VIEWPORT_HEIGHT` was bumped to `MAX_TAIL_ROWS + 2`, the scroll region above was sized for inline content. Now adding ActiveHistoryPanel means `VIEWPORT_HEIGHT = LIVE_TAIL + ACTIVE_HISTORY_MAX + 2 (statusline + composer)`. New constant in ChatView:

```ts
const MAX_PANEL_ROWS = 25  // ACTIVE header + 5 active + HISTORY header + 20 history (worst-case)
const VIEWPORT_HEIGHT = MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2
```

If terminal height is small (e.g. 30 rows), the scroll region for native scrollback shrinks to `[1, 30 - 37] = [1, 2]` (clamped to minimum 2). This is acceptable degradation; on smaller terminals the user gets less scrollback emission, but cnkcli remains usable.

## 8. App.tsx selection wiring

```tsx
const rows = useSubagents()                              // active
const history = useHistory(20)                            // new
const [selectedIdx, setSelectedIdx] = useState(0)
const totalRows = rows.length + history.length

// Existing Ctrl-N/Ctrl-P handlers — change bounds:
if (key.ctrl && key.sequence === 'n' && totalRows > 0) {
  setSelectedIdx((i) => Math.min(totalRows - 1, i + 1))
  return
}
if (key.ctrl && key.sequence === 'p' && totalRows > 0) {
  setSelectedIdx((i) => Math.max(0, i - 1))
  return
}

// Selected subagentId — works for both active and history:
const selected = selectedIdx < rows.length
  ? rows[selectedIdx]
  : history[selectedIdx - rows.length]
const tail = useTail(selected?.subagentId ?? null)
```

`useTail` doesn't care whether the subagent is alive — it just reads + watches the JSONL. For history items, fs.watch never fires (file is closed), so the events render once and stay static. Perfect.

## 9. ChatView render

```tsx
export function ChatView({ events, subagentId, active, history, selectedIdx }: ChatViewProps): React.ReactNode {
  // ... existing scrollback emission logic (unchanged) ...
  const inlineEvents = events.filter((e) => classifyEvent(e) === 'tail')
  return (
    <box flexDirection="column">
      <LiveTail events={inlineEvents} subagentId={subagentId} />
      <ActiveHistoryPanel active={active} history={history} selectedIdx={selectedIdx} />
    </box>
  )
}
```

LiveTail above panels — when user selects an item, the tail of that subagent's events renders above. Selection moves between active+history, drill-down content changes accordingly.

## 10. Statusline

No structural change. `cnk · N active · ...` already uses `active.length`. Consider adding `· H history` after for visibility:

```
cnk · 2 active · 18 history · Σ 90s wall · daemon✓ · [chat] · active=claude-code
```

Optional — if line gets too long on narrow terminals, drop the `H history` segment.

## 11. Testing

| Layer | Tests |
|---|---|
| `history.test.ts` | `listHistorySubagents` reads fixture dir of mock JSONL files, returns correct phase per file, sorts by mtime, limits to N, excludes running |
| `useHistory.test.ts` | Hook returns initial rows, refreshes on fs.watch, refreshes on tick |
| `ActiveHistoryPanel.test.tsx` | Renders ACTIVE + HISTORY headers, ▸ marker tracks selectedIdx across the boundary, empty states for both |
| `App.test.tsx` (extend) | Ctrl-N/Ctrl-P navigates across active→history boundary, drill-down LiveTail changes per selection |
| `ChatView.test.tsx` (extend) | Renders ActiveHistoryPanel below LiveTail |

Target: +12 tests. Existing suite stays unchanged.

## 12. Error handling + degraded modes

- **`~/.cnk/subagents/` absent** — `listHistorySubagents` returns `[]`, History panel shows empty state. Same path as Cockpit's empty state.
- **JSONL unparseable** — phase falls back to 'unknown'. Row still rendered (user can drill in via LiveTail to inspect).
- **Symlinks / weird filesystem state** — `statSync` on each entry; if it throws, skip that entry.
- **Very large jsonlDir (1000+ files)** — `readdirSync` + sort is O(n log n). For n=1000 this is ~10k operations, sub-millisecond. statSync each is the bottleneck. Tolerable up to ~5000. Beyond that, add directory pagination — deferred.

## 13. Performance budget

`useHistory` recomputes the full history list on every fs.watch event + every 5s tick. Cost = `readdirSync` + `statSync × N` + `tailEvents × N` (each reads up to 32KB). For 20 entries, this is ~20 fd opens + 640KB read — ~5-15ms on SSD. Acceptable.

If history grows large and refresh becomes janky: cache parsed metadata keyed by `(subagentId, mtimeMs)` to skip re-parse of unchanged files. Deferred.

## 14. LOC budget

| Piece | LOC |
|---|---|
| `src/render/history.ts` | ~80 |
| `src/hooks/useHistory.ts` | ~30 |
| `src/ui/ActiveHistoryPanel.tsx` | ~70 |
| `src/ui/ChatView.tsx` changes | ~20 |
| `src/ui/App.tsx` changes | ~20 |
| `src/render/types.ts` HistoryRow | ~10 |
| Tests | ~250 |
| **Total** | **~480** |

Single PR. No phased split needed.

## 15. Decision log

- **Chat-mode extension, not new mode / not Cockpit replacement.** Per user pick.
- **Ctrl-N/P unified across active+history.** Simpler than Tab-toggle two-panel focus. Per user pick.
- **History limit = 20.** Per user pick. Constant `MAX_HISTORY = 20` in `history.ts`.
- **5s refresh tick** (vs useSubagents's 1s). History changes less frequently; reduces unnecessary disk reads.
- **`derivePhaseFromEvents` walks events backward.** Last terminal event wins. Same approach as existing `classifyPhase` but with concrete terminal types (done/error/cancelled).
- **useTail works unchanged for history items.** No new "static tail" code path needed. fs.watch on a closed file is a no-op; tailEvents just reads + returns.
- **Statusline gets optional `H history` segment.** Show by default; drop if line >120 cols. Implementation: compute total length, conditional render.
- **ScrollbackEmitter viewport bumps to accommodate panels.** `VIEWPORT_HEIGHT = MAX_TAIL_ROWS + MAX_PANEL_ROWS + 2 = 37`. Tight on small terminals (<40 rows) — scroll region shrinks. Acceptable.

## 16. Out of scope (separate work)

Per `[[project_chanakya_cnkcli_p4_polish_gap_2026_05_13]]`:
- Color/theme (this spec stays monochrome)
- Banner on startup
- Message identification (user `>` markers + agent reply blocks)
- Slash autocomplete dropdown
- Markdown rendering
- Streaming agent reply in composer area

These are P4 polish — separate spec/PR after this active+history work lands.

## 17. References

- `[[project_chanakya_cnkcli_modal_redesign_landed_2026_05_13]]` — P1 baseline this builds on
- `[[project_chanakya_cnkcli_p4_polish_gap_2026_05_13]]` — adjacent polish work (separate)
- `packages/cnkcli/src/render/pids.ts` — existing `listLiveSubagents` pattern to mirror
- `packages/cnkcli/src/hooks/useSubagents.ts` — existing hook pattern to mirror
- `packages/cnkcli/src/render/phase.ts` — `tailEvents` + `classifyPhase` carry over

## 18. Open questions

Resolved internally (no user input required):
- Phase derivation when no terminal event — `'unknown'`. UI shows `unknown` literal; no visual penalty.
- Statusline overflow on narrow terminals — drop `H history` segment when `width < 120`.

Surfaced for advisor review:
- Should ActiveHistoryPanel show in Cockpit mode too? Spec says no (Cockpit has full table); user may want consistency.
- Should history items be drilled-into via LiveTail (current spec) or via a separate "history viewer" mode? Spec uses LiveTail because it's already wired for fs.watch + read patterns.
- Should `derivePhaseFromEvents` infer 'cancelled' from cnk's cancel event shape? Need to verify cnk emits a `cancelled` event or just `error` with reason='cancelled'.
