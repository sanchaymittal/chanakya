import { describe, it, expect, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  daemonRoute: vi.fn(async () => 0),
}))

vi.mock('../src/cli/daemon-cmd.js', () => ({
  runDaemonCli: mocks.daemonRoute,
}))

vi.mock('../src/mcp/shim.js', () => {
  throw new Error('serve route imported eagerly')
})

describe('CLI route loading', () => {
  it('loads only the selected route', async () => {
    const { runCli } = await import('../src/cli.js')

    const code = await runCli(['daemon', 'status'], {
      launchTui: async () => {},
    })

    expect(code).toBe(0)
    expect(mocks.daemonRoute).toHaveBeenCalledWith(['status'])
  })
})
