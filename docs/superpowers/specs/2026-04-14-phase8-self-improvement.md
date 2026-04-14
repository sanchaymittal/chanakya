# Phase 8: Chanakya Self-Improvement Run

**Date:** 2026-04-14
**Status:** Approved for implementation

## Goal

Add a `spawn_improvement_run` MCP tool that spawns 5 specialized Gemini Pro sub-agents in parallel. Each agent analyzes the Chanakya codebase from a distinct domain, implements fixes, and creates a PR. Chanakya uses Chanakya to improve Chanakya.

## Non-Goals

- Task dependency at MCP level (YAGNI — orchestrator sequences naturally)
- New coordinator class or abstraction
- Integration tests (too expensive; manual verification after merge)

## Architecture

Thin wrapper over existing `spawn_agents_parallel` infrastructure. One file changes: `src/runtime/chanakaya-stdio-server.ts`.

```
spawn_improvement_run (MCP tool)
  └─ Promise.allSettled([
       RunCoordinator.execute(security-intent, gemini, pro),
       RunCoordinator.execute(architecture-intent, gemini, pro),
       RunCoordinator.execute(resilience-intent, gemini, pro),
       RunCoordinator.execute(test-coverage-intent, gemini, pro),
       RunCoordinator.execute(open-ended-intent, gemini, pro),
     ])
  └─ returns [{ specialty, status, prUrl, summary, error? }]
```

Bootstrap (already implemented, Phase 7) injects superpowers + mempalace into each agent's worktree via GEMINI.md. Agents self-select superpowers skills appropriate to their domain. Graphify knowledge graph at `graphify-out/` is available in the repo root.

## Tool Specification

### Input

```typescript
{
  model?: string  // default: "gemini-2.5-pro"
}
```

### Output

```typescript
{
  runId: string,
  agents: Array<{
    specialty: string,
    status: 'completed' | 'failed' | 'partial',
    prUrl?: string,
    summary: string,
    error?: string
  }>
}
```

Partial/failed agents do not block others. `Promise.allSettled` ensures all 5 run to completion regardless of individual failures.

## 5 Agent Specialties

### Intent Strings

All intents follow a minimal 3-line template. Superpowers skills drive the methodology — no role definition or task scaffolding in the intent.

**security**
```
You are the security specialist for Chanakya. Scope: injection, sandbox escape, input validation. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).
```

**architecture**
```
You are the architecture specialist for Chanakya. Scope: coupling, dead code, boundary violations. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).
```

**resilience**
```
You are the resilience specialist for Chanakya. Scope: error handling gaps, crash paths, missing timeouts. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).
```

**test-coverage**
```
You are the test-coverage specialist for Chanakya. Scope: missing tests, weak assertions. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).
```

**open-ended**
```
You are the open-ended improvement specialist for Chanakya. Scope: highest-impact issue you find. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).
```

## Branch and PR Naming

**Branch:** `chanakya/phase8/improve-<specialty>-<runId-short>` where `runId-short` = first 6 chars of the run's UUID.

Examples:
- `chanakya/phase8/improve-security-a1b2c3`
- `chanakya/phase8/improve-architecture-a1b2c3`

**PR title:** `improve(<specialty>): <what agent found and fixed>`

Examples:
- `improve(security): sanitize prUrl injection in spawn_reviewer`
- `improve(test-coverage): add harness timeout edge case tests`

## Implementation

### File: `src/runtime/chanakaya-stdio-server.ts`

Register new tool alongside `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`:

```typescript
server.tool(
  'spawn_improvement_run',
  'Spawn 5 parallel specialized Gemini Pro agents to analyze and improve the Chanakya codebase. Each agent covers a distinct domain: security, architecture, resilience, test-coverage, open-ended.',
  {
    model: z.string().optional().describe('Gemini model to use (default: gemini-2.5-pro)'),
  },
  async ({ model = 'gemini-2.5-pro' }) => {
    // ... Promise.allSettled over 5 RunCoordinator.execute() calls
    // same pattern as spawn_agents_parallel
  }
)
```

## Testing

**Unit test** added to `tests/unit/chanakaya-stdio-server.test.ts`:
- Tool registered and callable
- All 5 specialties dispatched (mock `RunCoordinator.execute`)
- Return shape matches schema
- Partial failure in one agent does not fail the overall response
- `isError: false` on success, `isError: true` only on total failure

**Integration:** Manual. Run `chanakya serve --stdio` after merge, call `spawn_improvement_run` via MCP client, verify 5 PRs created.

## Token Budget

Harness session token cost for this tool: near-zero. Intent strings are 3 lines each. No template expansion, no codebase reading, no diff application in harness. All reasoning delegated to Gemini Pro sub-agents via existing chanakya run infrastructure.
