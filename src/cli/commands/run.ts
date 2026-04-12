import chalk from 'chalk'
import { run } from '../../core/orchestrator'

export async function runCommand(intent: string, opts: { skipReview?: boolean } = {}): Promise<void> {
  console.log(chalk.cyan(`\nChanakya › Starting run for intent:`))
  console.log(chalk.white(`  "${intent}"\n`))

  try {
    const result = await run(intent, { skipReview: opts.skipReview })

    console.log(chalk.green(`\n✓ Run completed`))
    console.log(chalk.dim(`  Run ID: ${result.runId}`))
    console.log(chalk.dim(`  Final state: ${result.finalState}`))
    console.log(chalk.dim(`  Tasks: ${result.tasks.length}`))

    for (const task of result.tasks) {
      const icon = task.status === 'success' ? chalk.green('✓') : chalk.red('✗')
      console.log(`  ${icon} [${task.id.slice(0, 8)}] ${task.intent}`)
    }

    console.log()
  } catch (err) {
    console.error(chalk.red(`\n✗ Run failed:`), err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
