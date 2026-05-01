/**
 * P40.9 — run banner + live event tail tests.
 *
 * These tests verify:
 *  1. The static banner (Run ID, Base) is printed when runCommand is invoked.
 *  2. --quiet suppresses the live tail (no events dir created).
 *  3. [skipIf CI] Live events from the JSONL file are echoed for task:decision + task_complete.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

vi.mock('../../src/core/orchestrator', () => ({
  run: vi.fn(),
  resume: vi.fn(),
}))

describe('runCommand banner', () => {
  let tmpDir: string
  let origIsTTY: boolean | undefined
  let originalCwd: string
  let consoleSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-banner-test-'))
    originalCwd = process.cwd()
    origIsTTY = (process.stdout as any).isTTY
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    process.chdir(originalCwd)
    Object.defineProperty(process.stdout, 'isTTY', { value: origIsTTY, configurable: true })
    fs.rmSync(tmpDir, { recursive: true, force: true })
    consoleSpy.mockRestore()
    vi.clearAllMocks()
  })

  it('prints Run ID and Base in the static banner (non-TTY)', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })

    const orchestrator = await import('../../src/core/orchestrator')
    const runId = 'test-banner-run-id-00000001'
    vi.mocked(orchestrator.run).mockResolvedValueOnce({
      runId,
      finalState: 'completed',
      status: 'success',
      summary: 'test done',
    })

    const { runCommand } = await import('../../src/cli/commands/run')
    await runCommand('test intent', { quiet: false, runId })

    const allLogs = consoleSpy.mock.calls.flat().join('\n')
    expect(allLogs).toContain(runId)
    // Base line present
    expect(allLogs).toContain('Base:')
  })

  it('--quiet with isTTY=true: banner still printed, no events dir created', async () => {
    // Change cwd so any .chanakya/events creation would be under tmpDir
    process.chdir(tmpDir)
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })

    const orchestrator = await import('../../src/core/orchestrator')
    const runId = 'test-quiet-run-id-00000002'
    vi.mocked(orchestrator.run).mockResolvedValueOnce({
      runId,
      finalState: 'completed',
      status: 'success',
      summary: 'quiet done',
    })

    const { runCommand } = await import('../../src/cli/commands/run')
    await runCommand('test quiet intent', { quiet: true, runId })

    // Banner is still printed
    const allLogs = consoleSpy.mock.calls.flat().join('\n')
    expect(allLogs).toContain(runId)
    // No events dir should be created in quiet mode
    const eventsDir = path.join(tmpDir, '.chanakya', 'events')
    expect(fs.existsSync(eventsDir)).toBe(false)
  })

  it.skipIf(process.env.CI)(
    'emits DECIDE and DONE lines when isTTY=true and events file is written during run',
    async () => {
      // Change cwd so path.resolve('.chanakya/events') points to tmpDir
      process.chdir(tmpDir)
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })

      const runId = 'test-live-run-id-00000003'
      const eventsDir = path.join(tmpDir, '.chanakya', 'events')
      const file = path.join(eventsDir, `${runId}.jsonl`)

      const orchestrator = await import('../../src/core/orchestrator')
      vi.mocked(orchestrator.run).mockImplementationOnce(async (_intent: string, opts: any) => {
        // Wait briefly then write the events file — simulates live emission from run()
        await new Promise<void>(r => setTimeout(r, 150))

        fs.mkdirSync(eventsDir, { recursive: true })
        const ev1 = JSON.stringify({
          runId: opts?.runId ?? runId,
          threadId: 'thread-1',
          type: 'task:decision',
          payload: {
            attempt: 1, agent: 'claude-code', model: 'claude-sonnet-4-6',
            effort: 'max', worktree_root: '/tmp/wt', worktree_branch: 'chanakya/r/t',
          },
          ts: new Date().toISOString(),
        })
        const ev2 = JSON.stringify({
          runId: opts?.runId ?? runId,
          threadId: 'thread-1',
          type: 'task_complete',
          payload: { taskId: 'task-1', summary: 'done' },
          ts: new Date().toISOString(),
        })
        fs.writeFileSync(file, ev1 + '\n' + ev2 + '\n', 'utf8')

        // Wait for chokidar to detect the change + stabilityThreshold
        await new Promise<void>(r => setTimeout(r, 400))

        return {
          runId: opts?.runId ?? runId,
          finalState: 'completed' as const,
          status: 'success' as const,
          summary: 'done',
        }
      })

      const { runCommand } = await import('../../src/cli/commands/run')
      await runCommand('live test intent', { quiet: false, runId })

      const allLogs = consoleSpy.mock.calls.flat().join('\n')
      // DECIDE line from task:decision
      expect(allLogs).toContain('DECIDE')
      // DONE line from task_complete
      expect(allLogs).toContain('DONE')
    }
  )
})
