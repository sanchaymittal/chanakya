import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import { execSync } from 'child_process'
import { preflight } from '../../src/cli/preflight'

vi.mock('fs')
vi.mock('child_process')

describe('preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should return void on happy path', async () => {
    // Mock successful git check
    vi.mocked(execSync).mockImplementation((cmd: any) => {
      if (cmd.includes('git rev-parse')) {
        return '.git' as any
      }
      if (cmd.includes('which')) {
        return 'gemini' as any
      }
      throw new Error('Command not found')
    })

    // Mock successful directory checks
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined as any)
    vi.mocked(fs.accessSync).mockReturnValue(undefined)

    const result = await preflight()
    expect(result).toBeUndefined()
  })

  it('should exit 2 if not in git repo', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    vi.mocked(execSync).mockImplementation((cmd: any) => {
      throw new Error('not a git repository')
    })

    await preflight()
    expect(exitSpy).toHaveBeenCalledWith(2)
    exitSpy.mockRestore()
  })

  it('should exit 3 if .chanakya/db/ not writable', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    vi.mocked(execSync).mockImplementation((cmd: any) => {
      if (cmd.includes('git rev-parse')) {
        return '.git' as any
      }
      throw new Error('Command not found')
    })

    vi.mocked(fs.mkdirSync).mockReturnValue(undefined as any)
    vi.mocked(fs.accessSync).mockImplementation(() => {
      throw new Error('Permission denied')
    })

    await preflight()
    expect(exitSpy).toHaveBeenCalledWith(3)
    exitSpy.mockRestore()
  })

  it('should exit 4 if no agent CLI found', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    vi.mocked(execSync).mockImplementation((cmd: any) => {
      if (cmd.includes('git rev-parse')) {
        return '.git' as any
      }
      if (cmd.includes('which')) {
        throw new Error('not found')
      }
      throw new Error('Command not found')
    })

    vi.mocked(fs.mkdirSync).mockReturnValue(undefined as any)
    vi.mocked(fs.accessSync).mockReturnValue(undefined)

    await preflight()
    expect(exitSpy).toHaveBeenCalledWith(4)
    exitSpy.mockRestore()
  })

  it('should not exit if at least one agent CLI is found', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    vi.mocked(execSync).mockImplementation((cmd: any) => {
      if (cmd.includes('git rev-parse')) {
        return '.git' as any
      }
      if (cmd.includes('which gemini')) {
        return '/usr/local/bin/gemini' as any
      }
      throw new Error('not found')
    })

    vi.mocked(fs.mkdirSync).mockReturnValue(undefined as any)
    vi.mocked(fs.accessSync).mockReturnValue(undefined)

    const result = await preflight()
    expect(result).toBeUndefined()
    expect(exitSpy).not.toHaveBeenCalled()
    exitSpy.mockRestore()
  })
})
