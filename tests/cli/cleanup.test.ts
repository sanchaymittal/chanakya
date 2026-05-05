import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanupCommand } from '../../src/cli/commands/cleanup'
import fs from 'fs'
import path from 'path'
import { execSync } from 'child_process'

vi.mock('fs')
vi.mock('child_process')

describe('cleanupCommand', () => {
  const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(fs.existsSync).mockReturnValue(true)
  })

  it('should only preview in dry-run mode', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.mocked(fs.readdirSync).mockReturnValue(['stale-worktree' as unknown as fs.Dirent])
    vi.mocked(fs.statSync).mockReturnValue({
      isDirectory: () => true,
      mtimeMs: Date.now() - 25 * 60 * 60 * 1000 // 25 hours old
    } as any)

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: true
    })

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('[dry-run] Would remove stale worktree'))
    expect(execSync).not.toHaveBeenCalledWith(expect.stringContaining('git worktree remove'))
  })

  it('should remove worktrees older than specified age', async () => {
    vi.mocked(fs.readdirSync).mockReturnValue(['stale-worktree' as unknown as fs.Dirent])
    vi.mocked(fs.statSync).mockReturnValue({
      isDirectory: () => true,
      mtimeMs: Date.now() - 48 * 60 * 60 * 1000 // 48 hours old
    } as any)

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: false
    })

    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('git worktree remove --force'), expect.any(Object))
    expect(execSync).toHaveBeenCalledWith('git worktree prune', expect.any(Object))
  })

  it('should do nothing if no worktrees exist', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: false
    })

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('No worktrees directory found'))
    expect(fs.readdirSync).not.toHaveBeenCalled()
  })

  it('should kill zombie processes when requested', async () => {
    const mockPsOutput = `PPID PID ARGS
1 12345 opencode serve port=NaN
1 67890 other-process
2 11111 ag run
`
    vi.mocked(execSync).mockReturnValue(mockPsOutput as any)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)

    await cleanupCommand({
      ageHours: 24,
      killZombies: true,
      dryRun: false
    })

    // Should kill PID 12345 (PPID 1 + opencode serve)
    // Should NOT kill 67890 (PPID 1 but not matching pattern)
    // Should NOT kill 11111 (Matches pattern but PPID not 1)
    expect(killSpy).toHaveBeenCalledWith(12345, 'SIGKILL')
    expect(killSpy).toHaveBeenCalledTimes(1)
  })
})
