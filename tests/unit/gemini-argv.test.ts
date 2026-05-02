/**
 * P41-r4 Task 4: Verify --output-format stream-json is passed to gemini CLI
 */

import { describe, it, expect, vi } from 'vitest'

// vi.hoisted ensures spawnMock is available inside the vi.mock factory,
// which is hoisted before all imports in vitest ESM mode.
const { spawnMock } = vi.hoisted(() => {
  const spawnMock = vi.fn(() => ({
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
  }))
  return { spawnMock }
})

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, spawn: spawnMock }
})

import { GeminiAgent } from '../../src/agents/gemini-agent'

describe('GeminiAgent.start argv', () => {
  it('includes --output-format stream-json', async () => {
    spawnMock.mockClear()
    const agent = new GeminiAgent('gemini-2.5-flash')
    // No workdir → skips fs writes; no bootstrap needed
    await agent.start('sess-1', 'http://127.0.0.1:1234/mcp', 'do X')

    expect(spawnMock).toHaveBeenCalled()
    const argv = spawnMock.mock.calls[0]![1] as string[]
    expect(argv).toContain('--output-format')
    expect(argv).toContain('stream-json')
  })
})
