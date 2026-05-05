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
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('should only preview in dry-run mode and not call kill or rmSync', async () => {
    const mockPsOutput = `PPID PID ARGS
1 12345 opencode serve port=NaN
`
    vi.mocked(execSync).mockReturnValue(mockPsOutput as any)
    vi.mocked(fs.readdirSync).mockReturnValue(['stale-worktree' as unknown as fs.Dirent])
    vi.mocked(fs.statSync).mockReturnValue({
      isDirectory: () => true,
      birthtimeMs: Date.now() - 25 * 60 * 60 * 1000 // 25 hours old
    } as any)

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const rmSyncSpy = vi.mocked(fs.rmSync)

    await cleanupCommand({
      ageHours: 24,
      killZombies: true,
      dryRun: true
    })

    expect(execSync).not.toHaveBeenCalledWith(expect.stringContaining('git worktree remove'))
    expect(rmSyncSpy).not.toHaveBeenCalled()
    expect(killSpy).not.toHaveBeenCalled()
  })

  it('should remove worktrees older than specified age and skip fresh ones', async () => {
    const now = Date.now()
    vi.mocked(fs.readdirSync).mockReturnValue([
      'stale-worktree' as unknown as fs.Dirent,
      'fresh-worktree' as unknown as fs.Dirent
    ])
    
    vi.mocked(fs.statSync).mockImplementation((p: any) => {
      if (p.includes('stale')) {
        return {
          isDirectory: () => true,
          birthtimeMs: now - 48 * 60 * 60 * 1000 // 48 hours old
        } as any
      }
      return {
        isDirectory: () => true,
        birthtimeMs: now - 1 * 60 * 60 * 1000 // 1 hour old
      } as any
    })

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: false
    })

    // Should only be called for the stale one
    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('git worktree remove --force'), expect.any(Object))
    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('stale-worktree'), expect.any(Object))
    expect(execSync).not.toHaveBeenCalledWith(expect.stringContaining('fresh-worktree'), expect.any(Object))
    expect(execSync).toHaveBeenCalledWith('git worktree prune', expect.any(Object))
  })

  it('should fall back to mtimeMs if birthtimeMs is 0 or missing', async () => {
    vi.mocked(fs.readdirSync).mockReturnValue(['stale-worktree' as unknown as fs.Dirent])
    vi.mocked(fs.statSync).mockReturnValue({
      isDirectory: () => true,
      birthtimeMs: 0,
      mtimeMs: Date.now() - 48 * 60 * 60 * 1000
    } as any)

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: false
    })

    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('git worktree remove --force'), expect.any(Object))
  })

  it('should do nothing if no worktrees exist', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false)
    const consoleSpy = vi.spyOn(console, 'log')

    await cleanupCommand({
      ageHours: 24,
      killZombies: false,
      dryRun: false
    })

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('No worktrees directory found'))
    expect(fs.readdirSync).not.toHaveBeenCalled()
  })

  it('should kill zombie processes with specific signatures', async () => {
    const mockPsOutput = `PPID PID ARGS
1 12345 opencode serve port=NaN
1 23456 ag run .chanakya/worktrees/123
1 34567 gemini .chanakya/worktrees/abc/something
1 67890 opencode serve
1 67891 ag run
1 67892 gemini
2 11111 opencode serve port=NaN
`
    vi.mocked(execSync).mockReturnValue(mockPsOutput as any)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)

    await cleanupCommand({
      ageHours: 24,
      killZombies: true,
      dryRun: false
    })

    // Matches:
    // 12345 (PPID 1 + opencode serve + port=NaN)
    // 23456 (PPID 1 + ag run + .chanakya/worktrees/)
    // 34567 (PPID 1 + gemini + .chanakya/worktrees/)
    
    expect(killSpy).toHaveBeenCalledWith(12345, 'SIGKILL')
    expect(killSpy).toHaveBeenCalledWith(23456, 'SIGKILL')
    expect(killSpy).toHaveBeenCalledWith(34567, 'SIGKILL')
    
    // Should NOT kill:
    // 67890 (no port=NaN)
    // 67891 (no .chanakya/worktrees/)
    // 67892 (no .chanakya/worktrees|runs/)
    // 11111 (PPID not 1)
    
    expect(killSpy).toHaveBeenCalledTimes(3)
  })
})
