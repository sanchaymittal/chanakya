# cnk — cross-provider subagent relay (MVP)

A stdio MCP server that lets any parent coding-agent spawn a subagent in any other
coding-agent's SDK using that agent's own subscription auth, with cursor-streamed
events back to the parent.

> Placeholder name. Lives alongside the existing chanakya tree at the repo root.
> Will replace `src/` once validated.

## Tools exposed via stdio MCP

- `dispatch({ intent, agent, model?, cwd? }) → { subagentId }`
  Spawns the subagent. Returns immediately. Events stream into
  `~/.cnk/subagents/<subagentId>.jsonl`.

- `tail({ subagentId, since?, limit? }) → { events, nextCursor, terminalReached }`
  Cursor-poll the JSONL. `terminalReached` flips true once a `done` or `error`
  event lands.

- `cancel({ subagentId, reason? }) → { ok, alreadyTerminal? }`
  Aborts the adapter; writes a terminal `error` event.

## Try it

```bash
cd cnk
npm install
npm run build
npm test
```

Wire into Claude Code (after a successful build):

```jsonc
// ~/.claude.json
{
  "mcpServers": {
    "cnk": {
      "command": "node",
      "args": ["/absolute/path/to/cnk/dist/cli.js", "serve"],
      "env": {}
    }
  }
}
```

Then in any Claude Code session:

```
Use mcp__cnk__dispatch to run "write hello to /tmp/cnk-smoke.txt" via claude-code,
then mcp__cnk__tail until terminalReached, then report.
```

## Scope

MVP supports `claude-code` and `codex` adapters. Add `gemini`, `opencode`, etc.
by dropping new files into `src/adapters/` and registering in
`src/adapters/index.ts`.

Auth: each adapter reads its provider's home dir.
- `claude-code` → OAuth subscription via `~/.claude/`
- `codex` → ChatGPT-tier subscription via `~/.codex/config.toml` OR
  `OPENAI_API_KEY` env.

cnk itself never holds an API key.

## What's intentionally NOT here

No state machine, no DAG, no per-task git worktree, no decision cache, no scoring,
no PR creation, no SQLite, no observability adapters, no retry loop. Caller pins
agent + model. Caller decides retry policy. Caller commits + opens PRs themselves.

## Adapter notes

### Gemini adapter — known limitation

The gemini adapter wraps the `gemini` CLI binary (`--output-format stream-json`),
which is Google's documented programmatic interface. The CLI applies a default
system prompt and autoloads `~/.gemini/gemini.md` on every run, costing ~20K
input tokens before the user prompt. The adapter cannot suppress this overhead
without leaving the documented public surface.

User workaround: write an empty `~/.gemini/gemini.md` to drop ~4-5K of the
overhead. The CLI default sysprompt remains.

Structural fix: pending publication of `@google/gemini-cli-sdk` (currently
source-only at github.com/google-gemini/gemini-cli `packages/sdk/`), which
exposes a custom `instructions:` field that replaces the default sysprompt.
See `docs/superpowers/specs/2026-05-08-gemini-adapter-sdk-migration-design.md`
§12 for the future migration path.
