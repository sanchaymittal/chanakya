import { describe, it, expect } from 'vitest'
import { ClaudeAgent } from '../../src/agents/claude-agent'

// ─── Test: Claude agent spawns and uses tools ──────────────────────────────
// Requires claude CLI + network (npx mcp-remote download on first run).
// Run explicitly: vitest run tests/integration/spawn-claude.test.ts
// Excluded from default suite via vitest.config.ts to avoid timeout flakiness.

describe('Claude agent spawns and writes a file', () => {
  it('run completes with a non-empty diff', async () => {
    const c = new ClaudeAgent()
    if (!(await c.available())) {
      console.log('SKIP: claude not installed')
      return
    }

    const { RunCoordinator } = await import('../../src/coordinator/run-coordinator')
    const coordinator = new RunCoordinator()
    const output = await coordinator.execute({
      intent: "write the text 'hello from chanakya' to a file called chanakya-test-output.txt",
      agent: 'claude-code',
    })

    expect(output.status).toBe('success')
    expect(output.diff).toBeTruthy()
    expect(output.diff).toContain('chanakya-test-output.txt')
  }, 180_000)
})
