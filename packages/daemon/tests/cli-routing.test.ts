import { describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.js'

describe('cnk CLI routing', () => {
  it('opens the TUI when cnk has no args', async () => {
    const launchTui = vi.fn().mockResolvedValue(undefined)

    const code = await runCli([], {
      binName: 'cnk',
      launchTui,
      writeErr: () => {},
    })

    expect(code).toBe(0)
    expect(launchTui).toHaveBeenCalledOnce()
  })

  it('opens the TUI for cnk tui', async () => {
    const launchTui = vi.fn().mockResolvedValue(undefined)

    const code = await runCli(['tui'], {
      binName: 'cnk',
      launchTui,
      writeErr: () => {},
    })

    expect(code).toBe(0)
    expect(launchTui).toHaveBeenCalledOnce()
  })

  it('treats cnkcli as a TUI alias', async () => {
    const launchTui = vi.fn().mockResolvedValue(undefined)

    const code = await runCli([], {
      binName: 'cnkcli',
      launchTui,
      writeErr: () => {},
    })

    expect(code).toBe(0)
    expect(launchTui).toHaveBeenCalledOnce()
  })

  it('preserves existing subcommand routing', async () => {
    const run = vi.fn().mockResolvedValue(0)
    const launchTui = vi.fn().mockResolvedValue(undefined)

    const code = await runCli(['run', '--agent', 'mock', 'hi'], {
      binName: 'cnk',
      launchTui,
      routes: { run },
      writeErr: () => {},
    })

    expect(code).toBe(0)
    expect(run).toHaveBeenCalledWith(['--agent', 'mock', 'hi'])
    expect(launchTui).not.toHaveBeenCalled()
  })

  it('routes transcript subcommand', async () => {
    const transcript = vi.fn().mockResolvedValue(0)
    const launchTui = vi.fn().mockResolvedValue(undefined)

    const code = await runCli(['transcript', 'sub-1'], {
      binName: 'cnk',
      launchTui,
      routes: { transcript },
      writeErr: () => {},
    })

    expect(code).toBe(0)
    expect(transcript).toHaveBeenCalledWith(['sub-1'])
    expect(launchTui).not.toHaveBeenCalled()
  })
})
