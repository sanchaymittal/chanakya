# opencode as sub-agent — design

**Date:** 2026-04-20
**Status:** approved for implementation
**Branch:** `feat/opencode-agent`

## Problem

Chanakya supports 3 sub-agents (gemini, claude-code, antigravity). Add opencode as a fourth peer agent. The harness (or a spawned planner) decides when to route to opencode — no hardcoded use case.

## Non-goals

- Quota detection for opencode (provider-dependent, deferred)
- opencode-specific orchestration logic in tool impls (violates architecture principle: orchestration lives in harness prompt)
- Replacing any existing adapter

## Architecture

Mirror the existing 3-agent pattern:

1. **New file `src/agents/opencode-agent.ts`** — implements `CodingAgent` interface. ~80 lines, parity with `gemini-agent.ts`.
2. **Catalog entry in `src/agents/catalog.ts`** — adds `'opencode'` to `AgentName` union + one `AgentEntry` object.
3. **Factory dispatch in `selectAgent()`** — adds `case 'opencode'` to `_makeAgent()`.
4. **Tests in `tests/unit/agents/opencode-agent.test.ts`** — mirror structure of existing adapter tests.
5. **Skill update** — `skills/spawn-agent.md` adds opencode to canonical model catalog.

## Catalog entry (starting point, Gemini may refine)

```ts
{
  name: 'opencode',
  cli: 'opencode',
  defaultModel: 'anthropic/claude-sonnet-4-5',
  models: [
    { id: 'anthropic/claude-sonnet-4-5', description: 'Balanced default' },
    { id: 'anthropic/claude-haiku-4-5',  description: 'Fast, cheap — use for review' },
    { id: 'anthropic/claude-opus-4-1',   description: 'Most capable — planning/reasoning' },
    { id: 'openai/gpt-5',                description: 'OpenAI alt provider' },
    { id: 'google/gemini-3-pro',         description: 'Google alt provider' },
  ],
  checkAvailable: 'which opencode',
  checkQuota:     null,
  listModels:     'opencode models',
}
```

## Adapter behavior

**`available()`** — `which opencode`, mirror existing pattern.

**`bootstrap(sandboxRoot)`** — write opencode project config (`opencode.json` or `.opencode/opencode.json` — whichever opencode supports) with MCP server `chanakya` pointing to the dynamic MCP URL. Also write an AGENTS-style rules file if opencode has an equivalent to `GEMINI.md`/`CLAUDE.md`. Gemini researches exact format via `opencode mcp add --help` and opencode docs during impl.

**`start(sessionId, mcpUrl, intent, workdir?)`** — spawn:
```
opencode run \
  --model <model> \
  --dir <workdir> \
  --format json \
  --dangerously-skip-permissions \
  "<prompt>"
```
Prompt format: same rules text as Gemini adapter (MCP tools for files, `task_complete` on done).

**`isOneShot()`** — Gemini determines during impl. If opencode calls MCP `task_complete` reliably: `false`. If it only prints + exits: `true`.

## Worktree sandboxing

No new code needed. `chanakya run` already creates worktrees via `src/runtime/sandbox.ts` (Phase 14). The opencode adapter receives `workdir` like every other adapter and runs inside that worktree.

## Testing

Unit tests mirror `tests/unit/agents/gemini-agent.test.ts`:
- `available()` returns true when `which opencode` succeeds
- `bootstrap()` writes expected config file(s) to sandbox root
- `start()` spawns with correct args
- Catalog registration: `selectAgent('opencode')` returns `OpencodeAgent` instance

## Out of scope for this spec

- Quota detection (file follow-up if needed)
- Model list curation beyond initial 5 (user can extend catalog later)
- opencode-specific features (sessions, plugins) — we only use `opencode run` one-shot

## Acceptance

- `chanakya run --agent opencode "hello"` works end-to-end against a real opencode install
- `chanakya agents list` shows opencode in the available list when installed
- All existing tests still pass; new adapter tests pass
- PR opened as `feat/opencode-agent` with conventional-commit title
