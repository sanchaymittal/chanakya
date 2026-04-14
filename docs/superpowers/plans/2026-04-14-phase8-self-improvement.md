# Phase 8: Self-Improvement Run Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `spawn_improvement_run` MCP tool to `chanakaya-stdio-server.ts` that spawns 5 specialized Gemini Pro sub-agents in parallel, each analyzing and fixing a distinct domain of the Chanakya codebase.

**Architecture:** Thin wrapper over the existing `Promise.allSettled` pattern used by `spawn_agents_parallel`. New tool registers alongside existing tools in `ChanakayaStdioServer`. Five pre-defined intent strings enforce agent specialties; bootstrap() (Phase 7) injects superpowers + mempalace into each agent's worktree automatically.

**Tech Stack:** TypeScript, `@modelcontextprotocol/sdk`, `zod`, existing `RunCoordinator`, vitest

---

## File Structure

| File | Action | Responsibility |
|------|--------|----------------|
| `src/runtime/chanakaya-stdio-server.ts` | Modify | Register `spawn_improvement_run` tool |
| `tests/unit/chanakaya-stdio-server.test.ts` | Modify | Unit tests for new tool |

---

## Task 1: Write failing unit tests for `spawn_improvement_run`

**Files:**
- Modify: `tests/unit/chanakaya-stdio-server.test.ts`

- [ ] **Step 1: Open the test file and locate the existing `spawn_agents_parallel` test block**

Read `tests/unit/chanakaya-stdio-server.test.ts` to understand:
- How `RunCoordinator` is mocked (look for `vi.mock` or `vi.spyOn` on `execute`)
- How tools are called in tests (look for `server.callTool(...)` or direct handler invocation)
- The existing result shape assertions

- [ ] **Step 2: Add test suite for `spawn_improvement_run`**

Add after the existing `spawn_agents_parallel` describe block:

```typescript
describe('spawn_improvement_run', () => {
  it('dispatches all 5 specialties and returns aggregated results', async () => {
    const mockExecute = vi.mocked(RunCoordinator.prototype.execute)
    mockExecute.mockImplementation(async ({ intent }: { intent: string }) => ({
      taskId: 'task-' + Math.random().toString(36).slice(2, 8),
      status: 'completed' as const,
      prUrl: 'https://github.com/sanchaymittal/chanakya/pull/99',
      diff: '',
      summary: `Fixed issues in scope: ${intent.slice(0, 40)}`,
      artifacts: [],
    }))

    const result = await server.callTool('spawn_improvement_run', {})

    expect(mockExecute).toHaveBeenCalledTimes(5)

    // Verify each specialty was dispatched
    const intents = mockExecute.mock.calls.map(([args]: [{ intent: string }]) => args.intent)
    expect(intents.some((i: string) => i.includes('security'))).toBe(true)
    expect(intents.some((i: string) => i.includes('architecture'))).toBe(true)
    expect(intents.some((i: string) => i.includes('resilience'))).toBe(true)
    expect(intents.some((i: string) => i.includes('test-coverage'))).toBe(true)
    expect(intents.some((i: string) => i.includes('open-ended'))).toBe(true)

    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.agents).toHaveLength(5)
    expect(parsed.agents[0]).toMatchObject({
      specialty: expect.any(String),
      status: 'completed',
      prUrl: expect.any(String),
      summary: expect.any(String),
    })
  })

  it('handles partial failure — failed agents do not block others', async () => {
    const mockExecute = vi.mocked(RunCoordinator.prototype.execute)
    mockExecute
      .mockResolvedValueOnce({
        taskId: 'task-sec',
        status: 'completed' as const,
        prUrl: 'https://github.com/sanchaymittal/chanakya/pull/100',
        diff: '',
        summary: 'Security fixes applied',
        artifacts: [],
      })
      .mockRejectedValueOnce(new Error('architecture agent crashed'))
      .mockResolvedValueOnce({
        taskId: 'task-res',
        status: 'completed' as const,
        prUrl: 'https://github.com/sanchaymittal/chanakya/pull/101',
        diff: '',
        summary: 'Resilience fixes applied',
        artifacts: [],
      })
      .mockResolvedValueOnce({
        taskId: 'task-test',
        status: 'completed' as const,
        prUrl: 'https://github.com/sanchaymittal/chanakya/pull/102',
        diff: '',
        summary: 'Test coverage improved',
        artifacts: [],
      })
      .mockResolvedValueOnce({
        taskId: 'task-open',
        status: 'completed' as const,
        prUrl: 'https://github.com/sanchaymittal/chanakya/pull/103',
        diff: '',
        summary: 'Open-ended improvements',
        artifacts: [],
      })

    const result = await server.callTool('spawn_improvement_run', {})

    expect(result.isError).toBe(false)
    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.agents).toHaveLength(5)

    const failed = parsed.agents.find((a: { status: string }) => a.status === 'failed')
    expect(failed).toBeDefined()
    expect(failed.specialty).toBe('architecture')
    expect(failed.error).toContain('architecture agent crashed')

    const completed = parsed.agents.filter((a: { status: string }) => a.status === 'completed')
    expect(completed).toHaveLength(4)
  })

  it('passes model param to all agents', async () => {
    const mockExecute = vi.mocked(RunCoordinator.prototype.execute)
    mockExecute.mockResolvedValue({
      taskId: 'task-x',
      status: 'completed' as const,
      prUrl: 'https://github.com/sanchaymittal/chanakya/pull/104',
      diff: '',
      summary: 'done',
      artifacts: [],
    })

    await server.callTool('spawn_improvement_run', { model: 'gemini-2.5-pro' })

    const calls = mockExecute.mock.calls
    expect(calls.every(([args]: [{ model: string }]) => args.model === 'gemini-2.5-pro')).toBe(true)
  })
})
```

- [ ] **Step 3: Run the new tests to confirm they fail**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -20
```

Expected: FAIL — `spawn_improvement_run` tool not found / handler not registered.

---

## Task 2: Implement `spawn_improvement_run` in `chanakaya-stdio-server.ts`

**Files:**
- Modify: `src/runtime/chanakaya-stdio-server.ts`

- [ ] **Step 1: Read the file to locate where `spawn_agents_parallel` is registered**

Read `src/runtime/chanakaya-stdio-server.ts` and note:
- Line where `spawn_agents_parallel` tool is registered (`server.tool(...)`)
- The `Promise.allSettled` loop pattern used there
- The `RunCoordinator` import and instantiation
- How `runId` is generated (likely `crypto.randomUUID()` or similar)

- [ ] **Step 2: Add the SPECIALTIES constant above the class or near the top of the file**

After the imports section, add:

```typescript
const IMPROVEMENT_SPECIALTIES = [
  {
    specialty: 'security',
    scope: 'injection, sandbox escape, input validation',
  },
  {
    specialty: 'architecture',
    scope: 'coupling, dead code, boundary violations',
  },
  {
    specialty: 'resilience',
    scope: 'error handling gaps, crash paths, missing timeouts',
  },
  {
    specialty: 'test-coverage',
    scope: 'missing tests, weak assertions',
  },
  {
    specialty: 'open-ended',
    scope: 'highest-impact issue you find',
  },
] as const
```

- [ ] **Step 3: Register the `spawn_improvement_run` tool**

After the `spawn_agents_parallel` tool registration, add:

```typescript
server.tool(
  'spawn_improvement_run',
  'Spawn 5 parallel specialized Gemini Pro agents to analyze and improve the Chanakya codebase. Each agent covers a distinct domain: security, architecture, resilience, test-coverage, open-ended. Each agent uses superpowers skills + mempalace + graphify and creates a PR with fixes.',
  {
    model: z.string().optional().describe('Gemini model to use (default: gemini-2.5-pro)'),
  },
  async ({ model = 'gemini-2.5-pro' }) => {
    const runId = crypto.randomUUID()

    const results = await Promise.allSettled(
      IMPROVEMENT_SPECIALTIES.map(({ specialty, scope }) => {
        const intent =
          `You are the ${specialty} specialist for Chanakya. ` +
          `Scope: ${scope}. ` +
          `Use your superpowers skills, mempalace, and graphify to analyze, implement fixes, push a PR, and call task_complete(prUrl). ` +
          `Branch name must follow: chanakya/phase8/improve-${specialty}-${runId.slice(0, 6)}.`

        const coordinator = new RunCoordinator()
        return coordinator
          .execute({ intent, agent: 'gemini', model })
          .then((result) => ({ specialty, result }))
      })
    )

    const agents = results.map((settled, i) => {
      const { specialty } = IMPROVEMENT_SPECIALTIES[i]
      if (settled.status === 'fulfilled') {
        const { result } = settled.value
        return {
          specialty,
          status: result.status,
          prUrl: result.prUrl,
          summary: result.summary,
        }
      } else {
        return {
          specialty,
          status: 'failed' as const,
          summary: '',
          error: settled.reason instanceof Error ? settled.reason.message : String(settled.reason),
        }
      }
    })

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ runId, agents }, null, 2),
        },
      ],
      isError: false,
    }
  }
)
```

- [ ] **Step 4: Run the failing tests again to verify they now pass**

```bash
npx vitest run tests/unit/chanakaya-stdio-server.test.ts 2>&1 | tail -20
```

Expected: All `spawn_improvement_run` tests PASS.

- [ ] **Step 5: Run the full test suite to check for regressions**

```bash
npx vitest run 2>&1 | tail -20
```

Expected: All existing tests still pass. Total count increases by 3 (the new tests).

---

## Task 3: Commit and push PR

**Files:** all modified files from Tasks 1–2

- [ ] **Step 1: Stage changed files**

```bash
git add src/runtime/chanakaya-stdio-server.ts tests/unit/chanakaya-stdio-server.test.ts
```

- [ ] **Step 2: Commit**

```bash
git commit -m "feat(mcp): add spawn_improvement_run tool — 5 parallel specialist agents"
```

- [ ] **Step 3: Push branch**

```bash
git checkout -b chanakya/phase8/task-1-spawn-improvement-run
git push origin chanakya/phase8/task-1-spawn-improvement-run
```

- [ ] **Step 4: Create PR**

```bash
gh pr create \
  --title "feat(mcp): add spawn_improvement_run — 5 parallel Gemini Pro specialist agents" \
  --body "$(cat <<'EOF'
## Task
Phase 8 / Task 1 — spawn_improvement_run MCP tool

## Changes
- Add `IMPROVEMENT_SPECIALTIES` constant (5 entries: security, architecture, resilience, test-coverage, open-ended)
- Register `spawn_improvement_run` tool in `ChanakayaStdioServer`
- Uses `Promise.allSettled` over 5 `RunCoordinator.execute()` calls — same pattern as `spawn_agents_parallel`
- Each agent receives a 3-line specialty-enforced intent; superpowers + mempalace injected via bootstrap()
- Branch naming: `chanakya/phase8/improve-<specialty>-<runId-short>`
- 3 new unit tests: all-5-dispatched, partial-failure, model-passthrough

## Plan reference
docs/superpowers/plans/2026-04-14-phase8-self-improvement.md — Task 1–3
EOF
)"
```

- [ ] **Step 5: Call task_complete with PR URL**

```
task_complete("<PR URL from step 4>")
```

---

## Self-Review Notes

**Spec coverage:**
- ✅ `spawn_improvement_run` tool registered
- ✅ 5 specialties with correct intent strings
- ✅ All Gemini Pro via `model` param
- ✅ `Promise.allSettled` — partial failure handled
- ✅ Return shape: `{ runId, agents: [{ specialty, status, prUrl, summary, error? }] }`
- ✅ Branch naming: `chanakya/phase8/improve-<specialty>-<runId-short>`
- ✅ Unit tests: dispatches all 5, handles failure, passes model param
- ✅ No integration test (by design — too expensive for CI)

**Type consistency:**
- `IMPROVEMENT_SPECIALTIES` used in Task 2 Step 2, indexed in `results.map` in Task 2 Step 3 — consistent
- `RunCoordinator.execute({ intent, agent, model })` — matches existing Phase 5/6 signature
- `result.status / result.prUrl / result.summary` — matches existing `spawn_agents_parallel` shape
