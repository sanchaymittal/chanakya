# Wave 2 T4 — Opencode MCP integration smoke test

**Parent spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (§P1c)
**Parent plan:** `docs/superpowers/plans/2026-04-23-chanakya-production-ready.md` (§Task 4)
**Branch:** cut from `main` as `test/p1c-opencode-mcp-integration`

## Baseline before your change (do NOT fix these)

`npm test -- tests/unit/` on current main: **4 failed / 225 passed**. All 4 reds are in T2/T5 scope — leave them alone.

Your delta must be: 4 → 4 red (zero change to existing reds; your new test green).

## Problem

`src/agents/opencode-agent.ts` writes `opencode.json` with a remote MCP config (HTTP transport) into the sandbox workdir before spawning `opencode run`. Unit tests mock `spawn` and verify arguments, but nothing verifies that opencode actually reads `opencode.json` and invokes chanakya MCP tools via it. A silent upstream change (opencode CLI config format, MCP transport support) would pass unit tests and still break end-to-end.

## Goal

Add an integration test that spins up a stub HTTP MCP server, spawns opencode through the adapter with a prompt that MUST invoke a registered tool, and asserts the stub server recorded the tool invocation.

## Constraints

- **Test location:** `tests/integration/opencode-mcp.test.ts` (new file).
- **Scope:** only this new test file — no src changes.
- **Availability gate:** test must skip (not fail) if opencode CLI is not installed locally. Use `describe.skipIf(...)` or a wrapper that runs `execSync('opencode --version')` before the test body. Document that this test is not CI-required until opencode becomes a CI dependency.
- **Test stubs:** re-use `ChanakayMCPServer` (the existing class in `src/runtime/mcp-server.ts` or similar) in minimal mode if possible. Otherwise spin up a tiny `http.createServer` that speaks MCP's JSON-RPC over HTTP and records tool calls to an in-memory array.

## Steps

1. Read `src/agents/opencode-agent.ts` in full.
2. Read existing integration tests (`tests/integration/multi-agent-dag.test.ts`) for patterns — especially how they spin up test servers and how they mock or set up the chanakya MCP layer.
3. Design the stub HTTP MCP server:
   - Register one tool named `echo` that takes `{input: string}` and returns `{output: "echoed: " + input}`. Record every call to an in-memory array (`recorded: Array<{toolName: string; input: any}>`).
4. Write the test:
   - `describe.skipIf(!opencodeAvailable())('opencode MCP integration', () => { ... })` — helper that runs `execSync('opencode --version', {stdio: 'pipe'})` and returns true on success.
   - Test body:
     - Start stub server on an ephemeral port.
     - Call the adapter's `start(sessionId, `http://localhost:${port}`, prompt, workdir)`.
     - Prompt: `"Use the MCP tool named 'echo' to call it with input 'ping'. Then call task_complete with summary 'done'."`
     - Wait for process exit with a generous timeout (60s — opencode spawn + LLM call + tool round trip can be slow).
     - Assert the stub's `recorded` array contains at least one entry with `toolName === 'echo'` and `input.input === 'ping'`.
     - Clean up: kill server, rm workdir.
5. TDD: first run with your test asserting failure (before you wire the MCP correctly, the stub should record zero calls). Confirm test fails as expected, then make it pass.
6. Run `npm test -- tests/integration/opencode-mcp.test.ts` locally. Must pass when opencode is installed; must skip when not.
7. Commit, push, open PR.

## Commit message

```
test(opencode): add MCP invocation integration smoke test

Opencode adapter writes opencode.json with remote MCP config but nothing
has verified opencode actually invokes MCP tools via it. A silent
upstream change (config format, transport support) would pass unit tests
and break end-to-end.

New tests/integration/opencode-mcp.test.ts spins up a stub HTTP MCP
server with an 'echo' tool, spawns opencode through the adapter with a
prompt that requires invoking 'echo', and asserts the stub recorded the
tool call.

Gated behind `opencode --version` probe — skips (not fails) if opencode
is not installed locally. Not CI-required until opencode is a CI dep.

Per 2026-04-23 production-ready plan (dc32c92 spec, d0f5c92 plan) §P1c.
```

## PR title

`test(opencode): add MCP invocation integration smoke test`

## Verification contract (mandatory — per advisor)

After pushing, verify your work landed via:

```
gh pr list --head test/p1c-opencode-mcp-integration
git log origin/test/p1c-opencode-mcp-integration --oneline -5
```

Both must show your commit + open PR. Do not trust `chanakya run` status alone.

## Output

Report in ≤300 words:
- Git SHA + PR URL
- Red test count: before (4) / after (still 4)
- New test: passing locally or skipped (note which)
- Files touched (`git diff --name-only main HEAD`) — should be exactly 1 new file
- If any behavior surprised you (e.g. opencode version, JSON config format, MCP transport detail), note it
