# cnkcli UX Polish — Claude Code-Style Conversation Rendering

**Status:** Draft, autonomous-execution scope. Branch: `feat/cnkcli-ux-polish-claude-code-style`.
**Supersedes (UX portion only):** P4 polish gap documented in `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnkcli_p4_polish_gap_2026_05_13.md`.

## §1 Goal + scope

Bring cnkcli's chat view closer to Claude Code CLI's look-and-feel per user-shared 2026-05-14 screenshots. **First PR scope** (highest leverage, per advisor scope-honesty rule from autonomous-execution state):

1. **User-message identification block** — render user prompts in a distinct visual block (background-highlighted, padded) so they're scannable in scrollback.
2. **Color theme application** — apply existing `theme.ts` palette broadly to LiveTail event rows; replace monochrome with role-coded colors (user/assistant/tool/error).
3. **Markdown render in assistant turns** — basic markdown: bold (`**`), italic (`*`), inline code (`` ` ``), fenced code blocks (` ``` `), and bullet lists (`-`/`*`). Heading rendering deferred.

### Out of scope (deferred follow-up PRs)
- Collapsed tool-call rendering
- Token counts + context% in statusline
- Slash command autocomplete dropdown w/ timing
- Live agent reply streaming chunks in composer area
- ASCII banner at startup
- OSC8 hyperlinks
- Per-theme switching (Tokyo Night stays the only theme)

## §2 Existing surface

- `packages/cnkcli/src/ui/theme.ts` — Tokyo Night palette (accent/dim/ok/err/warn/info/fg/muted), honors `NO_COLOR` env var. **Reuse as-is.**
- `packages/cnkcli/src/ui/LiveTail.tsx` — renders `AgentEvent[]` via `summarize(e)` returning a plain string. **REWRITE** to render React nodes (per-event type with colors + markdown).
- `packages/cnkcli/src/ui/ChatView.tsx` — orchestrator, owns viewport height + emitter. No changes for this PR.
- `packages/cnkcli/src/ui/Composer.tsx` — input. No changes.

## §3 User-message identification block

User prompts arrive as `AgentEvent` of type `message` w/ `role: 'user'` (or equivalent — verify field shape). Render them as:

```
┌──────────────────────────────────────────────────────────┐
│  > <user prompt text>                                    │  ← bg=theme.muted, fg=theme.fg
└──────────────────────────────────────────────────────────┘
```

OpenTUI implementation: wrap user message in a `<box bg={theme.muted} padding={1}>` w/ `<text fg={theme.fg}>{prompt}</text>`. Distinct from assistant messages (no bg, default fg).

If `AgentEvent.message` doesn't carry a role field, infer from emission source — user input goes through Composer.submit which appends to history with a tagged event type. Implementation note: may require a new event type `user_prompt` in `render/types.ts` OR a sentinel field on `message` events.

## §4 Color theme application

Apply theme colors per event type in LiveTail:

| Event type | fg color | bg | Notes |
|---|---|---|---|
| `user_prompt` (or message w/ role=user) | `theme.fg` | `theme.muted` | User block (§3) |
| `message` (assistant) | `theme.fg` | none | Default rendering + markdown |
| `thought` | `theme.dim` | none | Italic-ish via ANSI if supported |
| `tool_call` | `theme.info` | none | Distinguish from response |
| `tool_result` | `theme.info` | none | Same color as call for visual pairing |
| `subagent_started` | `theme.accent` | none | Highlight start |
| `agent_init_started/ok` | `theme.dim` | none | De-emphasize boot phases |
| `agent_init_failed` | `theme.err` | none | Error highlight |
| `usage` | `theme.dim` | none | De-emphasize |

`NO_COLOR=1` → all `fg`/`bg` undefined, falls through to terminal defaults (existing theme.ts behavior).

## §5 Markdown render (lightweight)

In-process parser, no dependency. Handles:

```
**bold**          → <text bold>bold</text>
*italic*          → <text italic>italic</text>  (or _italic_)
`inline code`     → <text bg={theme.muted}>inline code</text>
```code fence```  → <box border bg={theme.muted}><text fg={theme.info}>...</text></box>
- bullet item     → "  • bullet item" with theme.accent bullet
* bullet item     → same
```

NOT supported in this PR:
- Headings (`#`, `##`)
- Links
- Tables
- Numbered lists
- Blockquotes

Parser shape:
```typescript
// packages/cnkcli/src/render/markdown.ts (NEW)
export interface MdNode {
  type: 'text' | 'bold' | 'italic' | 'code' | 'codeblock' | 'bullet'
  content: string
}
export function parseMarkdown(input: string): MdNode[]
```

LiveTail's assistant message branch passes `e.text` through `parseMarkdown`, renders each `MdNode` as a styled `<text>` or `<box>`.

## §6 Files changed

### NEW
- `packages/cnkcli/src/render/markdown.ts` (lightweight parser, ~80 LOC)
- `packages/cnkcli/tests/render/markdown.test.ts` (unit tests for parser, ~120 LOC)
- `packages/cnkcli/tests/ui/LiveTail-colors.test.ts` (visual snapshot of LiveTail w/ colors enabled, ~80 LOC)

### MODIFIED
- `packages/cnkcli/src/ui/LiveTail.tsx` — rewrite `summarize` to return React nodes per event-type w/ colors + markdown
- `packages/cnkcli/src/render/types.ts` — add `user_prompt` event type OR `role` field on `message` (pick the path of least churn in existing tests)
- `packages/cnkcli/src/ui/theme.ts` — possibly add `userBlock` colors if differentiation needed (optional)

## §7 Test matrix

- `markdown.test.ts`:
  - Plain text → single text node
  - `**bold**` → bold node
  - `*italic*` → italic node
  - `` `code` `` → inline code node
  - ` ```code``` ` → codeblock node
  - Bullets `-` and `*`
  - Combined: paragraph with mixed inline styles
  - Edge: nested (`**bold *italic***` → parser is non-greedy, accepts simple cases only — document limits)
- `LiveTail-colors.test.ts`:
  - Render with `NO_COLOR=1` → no color codes in output
  - Render with theme on → user_prompt rows have bg block
  - Render with theme on → assistant messages have markdown styling applied
- Existing cnkcli tests must stay green (180/180 baseline).

## §8 Migration

This PR adds rendering features; no data migration. `NO_COLOR=1` flag respected throughout. Falls back gracefully if `parseMarkdown` encounters unparseable input (returns single text node with raw content).

## §9 Acceptance criteria

- Demo flow: launch cnkcli → type "hello" → see prompt rendered as gray-block; assistant response (mock) renders with markdown styling and theme colors.
- All 180 existing cnkcli tests still pass.
- New tests: ~10 markdown + 3 LiveTail snapshot/visual = ~13 new tests.
- Mode-bit / TS error count unchanged (0 errors).

## §10 References

- Memory: `project_chanakya_cnkcli_p4_polish_gap_2026_05_13.md` — user 2026-05-13 verbatim "color and padding, identification of user's messages..."
- Memory: `reference_opentui_react_test_utils_recipe_2026_05_12.md` — opentui-react test patterns (`testRender`, `captureCharFrame`, `pressKeys`)
- State doc: `docs/AUTONOMOUS-EXECUTION-STATE-2026-05-14.md`
- Screenshots referenced by user 2026-05-14: 5 Claude Code CLI screenshots demonstrating target visual style
