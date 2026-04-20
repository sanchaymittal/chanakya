import { describe, it, afterEach } from 'vitest'
import { ClaudeAgent } from '../../src/agents/claude-agent'
import { testAgentSpawnAndWrite } from './agent-spawn-helper'

// ─── Test: Claude agent spawns and uses tools ──────────────────────────────
// Requires claude CLI + network (npx mcp-remote download on first run).
// Run explicitly: vitest run tests/integration/spawn-claude.test.ts
// Excluded from default suite via vitest.config.ts to avoid timeout flakiness.

describe('Claude agent spawns and writes a file', () => {
  let cleanup: () => Promise<void> = async () => {} // Initialize with a no-op function

  afterEach(async () => {
    await cleanup()
  })

  it('run completes with a non-empty diff', async () => {
    cleanup = await testAgentSpawnAndWrite(ClaudeAgent, 'claude-code', 180_000)
  }, 180_000)
})
