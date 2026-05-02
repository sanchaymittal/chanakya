import { describe, it, expect } from 'vitest'
import { Command } from 'commander'

/**
 * Test the --adapter-tier flag in isolation by replicating the option
 * registration. Avoids importing src/cli/index.ts (which has side effects:
 * top-level program creation + parse).
 */
function buildRunCommand(): Command {
  const program = new Command()
  program
    .command('run <intent>')
    .option('--adapter-tier <tier>', 'Adapter tier: "cli" or "sdk". Default: cli.', 'cli')
    .action(() => {})
  return program
}

describe('chanakya run --adapter-tier', () => {
  it('parses --adapter-tier sdk', () => {
    const program = buildRunCommand()
    program.parse(['run', 'hello', '--adapter-tier', 'sdk'], { from: 'user' })
    const runCmd = program.commands.find(c => c.name() === 'run')!
    expect(runCmd.opts().adapterTier).toBe('sdk')
  })

  it('defaults to cli when flag absent', () => {
    const program = buildRunCommand()
    program.parse(['run', 'hello'], { from: 'user' })
    const runCmd = program.commands.find(c => c.name() === 'run')!
    expect(runCmd.opts().adapterTier).toBe('cli')
  })
})
