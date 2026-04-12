#!/usr/bin/env node
import { Command } from 'commander'
import { runCommand } from './commands/run'
import { statusCommand } from './commands/status'
import { replayCommand } from './commands/replay'

const program = new Command()

program
  .name('chanakya')
  .description('Managed agent orchestration framework')
  .version('1.0.0')

program
  .command('run <intent>')
  .description('Execute a run for the given intent')
  .option('--skip-review', 'Skip the review phase', false)
  .action(async (intent: string, opts: { skipReview: boolean }) => {
    await runCommand(intent, { skipReview: opts.skipReview })
  })

program
  .command('status [run-id]')
  .description('Show status of all runs or a specific run')
  .action((runId?: string) => {
    statusCommand(runId)
  })

program
  .command('replay <run-id>')
  .description('Replay the event log for a run')
  .action((runId: string) => {
    replayCommand(runId)
  })

program.parseAsync(process.argv).catch((err: Error) => {
  console.error(err.message)
  process.exit(1)
})
