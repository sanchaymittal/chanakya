import { describe, it, expect } from 'vitest'
import { execSync } from 'child_process'
import { ChanakayaStdioServer } from '../../src/runtime/chanakaya-stdio-server'
import { GeminiAgent } from '../../src/agents/gemini-agent'

function ghAvailable(): boolean {
  try {
    execSync('gh auth status', { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

function geminiAvailable(): Promise<boolean> {
  return new GeminiAgent().available()
}

describe('spawn_agent via ChanakayaStdioServer', () => {
  it('spawns Gemini, writes file, returns prUrl', async () => {
    if (!(await geminiAvailable())) {
      console.log('SKIP: gemini not installed')
      return
    }
    if (!ghAvailable()) {
      console.log('SKIP: gh not authenticated')
      return
    }

    const server = new ChanakayaStdioServer()
    const { runId } = JSON.parse(
      await server.handleTool('start_run', { intent: 'create a test file' })
    )

    const result = JSON.parse(
      await server.handleTool('spawn_agent', {
        runId,
        name: 'create-test-file',
        intent: "write the text 'hello from chanakya phase6' to stdio-test.txt",
        agent: 'gemini',
      })
    )

    expect(result.status).toBe('success')
    expect(result.taskId).toBeTruthy()
    expect(result.diff).toContain('stdio-test.txt')
    expect(result.prUrl).toMatch(/github\.com.*pull\/\d+/)
    expect(result.summary).toBeTruthy()
    expect(Array.isArray(result.artifacts)).toBe(true)
  }, 120_000)
})
