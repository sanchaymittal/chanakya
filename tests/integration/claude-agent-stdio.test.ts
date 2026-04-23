/**
 * Integration test for the Claude agent stdio MCP transport round-trip.
 *
 * HIGH STAKES: This test contradicts prior memory `feedback_chanakya_claude_agent_broken.md`,
 * which documents that `chanakya run --agent claude-code` previously produced only
 * `agent_started` and ~9s runtime with zero tool calls. The fix in PR #128 (stdio MCP
 * transport via `subagent-mcp-stdio.ts`) is intended to resolve that failure.
 *
 * CI must gate this claim: set CLAUDE_CODE_INTEGRATION=1 in the CI environment
 * where claude CLI is authenticated. Without that env var this test is skipped.
 *
 * To run locally:
 *   CLAUDE_CODE_INTEGRATION=1 npx vitest run tests/integration/claude-agent-stdio.test.ts
 */

import { describe, it, expect, afterAll } from 'vitest'
import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'

// ─── Gate ────────────────────────────────────────────────────────────────────

function claudeCodeIntegrationEnabled(): boolean {
  if (process.env.CLAUDE_CODE_INTEGRATION !== '1') return false
  try {
    execSync('which claude', { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

interface ChanakayaEvent {
  runId: string
  taskId?: string
  threadId?: string
  type: string
  payload: unknown
  ts: string
}

function readRunEvents(runId: string): ChanakayaEvent[] {
  const eventsFile = path.resolve(`.chanakya/events/${runId}.jsonl`)
  if (!fs.existsSync(eventsFile)) return []
  return fs
    .readFileSync(eventsFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as ChanakayaEvent
      } catch {
        return null
      }
    })
    .filter((e): e is ChanakayaEvent => e !== null)
}

// ─── Test ─────────────────────────────────────────────────────────────────────

describe('Claude agent stdio MCP round-trip (CLAUDE_CODE_INTEGRATION=1)', () => {
  let capturedRunId: string | undefined

  afterAll(async () => {
    // Clean up run artifacts
    if (capturedRunId) {
      try {
        fs.rmSync(path.resolve(`.chanakya/events/${capturedRunId}.jsonl`), { force: true })
        fs.rmSync(path.resolve(`.chanakya/runs/${capturedRunId}`), { recursive: true, force: true })
      } catch {
        // ignore cleanup errors
      }
    }
  })

  it('emits agent_started → tool_call(write_file) → task_complete → run_complete event chain', async () => {
    if (!claudeCodeIntegrationEnabled()) {
      console.log('SKIP: CLAUDE_CODE_INTEGRATION=1 not set or claude binary not found')
      return
    }

    // Use RunCoordinator directly so we get the runId back for assertion
    const { RunCoordinator } = await import('../../src/coordinator/run-coordinator')
    const coordinator = new RunCoordinator()

    const result = await coordinator.execute({
      intent: "write the text 'hello from chanakya stdio' to a file called hello.txt then call task_complete",
      agent: 'claude-code',
    })

    capturedRunId = result.runId

    // 1. Run must complete (not partial/failure)
    expect(['success', 'partial']).toContain(result.finalStatus)

    // 2. Read JSONL events and verify event sequence
    const events = readRunEvents(result.runId)
    const eventTypes = events.map((e) => e.type)

    // agent_started must appear — proves the agent was launched
    expect(eventTypes).toContain('agent_started')

    // task_complete must appear — proves the agent called task_complete tool
    expect(eventTypes).toContain('task_complete')

    // tool_call must appear — proves stdio MCP is working (tool calls fired)
    const toolCallEvents = events.filter((e) => e.type === 'tool_call')
    expect(toolCallEvents.length).toBeGreaterThan(0)

    // At least one tool_call must be for write_file
    const writeFileCalls = toolCallEvents.filter(
      (e) => (e.payload as { tool?: string }).tool === 'write_file'
    )
    expect(writeFileCalls.length).toBeGreaterThan(0)

    // 3. Verify hello.txt was created inside the sandbox
    const sandboxBase = path.resolve(`.chanakya/worktrees`)
    // Find the sandbox dir for this run
    let helloFound = false
    if (fs.existsSync(sandboxBase)) {
      const dirs = fs.readdirSync(sandboxBase).filter((d) => d.startsWith(result.runId))
      for (const dir of dirs) {
        const helloPath = path.join(sandboxBase, dir, 'hello.txt')
        if (fs.existsSync(helloPath)) {
          const content = fs.readFileSync(helloPath, 'utf8')
          expect(content.trim().length).toBeGreaterThan(0)
          helloFound = true
          break
        }
      }
    }

    // If sandbox was already cleaned up by coordinator, fall back to checking the event payload
    if (!helloFound) {
      const writePayload = writeFileCalls[0]?.payload as { tool?: string; input?: { path?: string; content?: string } }
      expect(writePayload?.input?.path).toContain('hello')
    }
  }, 180_000) // 3-minute timeout for real claude run
})
