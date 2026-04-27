import type { AgentName } from '../../agents/catalog'
import chalk from 'chalk'
import { run, resume } from '../../core/orchestrator'

export async function runCommand(intent: string, opts: { skipReview?: boolean; agent?: AgentName | 'auto'; model?: string } = {}): Promise<void> {
  console.log(chalk.cyan(`\nChanakya › Starting run for intent:`))
  console.log(chalk.white(`  "${intent}"\n`))

  try {
    const result = await run(intent, { skipReview: opts.skipReview, agent: opts.agent, model: opts.model })
    _printResult(result)
  } catch (err) {
    console.error(chalk.red(`\n✗ Run failed:`), err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}

export async function resumeCommand(runId: string, opts: { skipReview?: boolean } = {}): Promise<void> {
  console.log(chalk.cyan(`\nChanakya › Resuming run:`))
  console.log(chalk.white(`  "${runId}"\n`))

  try {
    const result = await resume(runId, { skipReview: opts.skipReview })
    _printResult(result)
  } catch (err) {
    console.error(chalk.red(`\n✗ Resume failed:`), err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}

function _printResult(result: { runId: string; finalState: string; status: string; summary: string; diff?: string }): void {
  const icon = result.status === 'success' ? chalk.green('✓') : chalk.yellow('~')
  console.log(chalk.green(`\n✓ Run completed`))
  console.log(chalk.dim(`  Run ID:      ${result.runId}`))
  console.log(chalk.dim(`  Final state: ${result.finalState}`))
  console.log(`  ${icon} Status: ${result.status}`)
  console.log(chalk.dim(`  Summary: ${result.summary}`))

  if (result.diff) {
    console.log(chalk.dim(`\n--- diff ---`))
    console.log(result.diff)
  }

  console.log()
}
