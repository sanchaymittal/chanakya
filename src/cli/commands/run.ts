import type { AgentName } from '../../agents/catalog'
import chalk from 'chalk'
import { run, resume } from '../../core/orchestrator'
import type { Effort, IntentCategory, SelectionConstraints } from '../../types/task'

export async function runCommand(
  intent: string,
  opts: {
    skipReview?: boolean
    agent?: AgentName | 'auto'
    model?: string
    effort?: Effort
    intentCategory?: IntentCategory
    constraints?: SelectionConstraints
  } = {},
): Promise<void> {
  console.log(chalk.cyan(`\nChanakya › Starting run for intent:`))
  console.log(chalk.white(`  "${intent}"\n`))

  if (opts.effort || opts.intentCategory || opts.constraints) {
    const bits: string[] = []
    if (opts.effort) bits.push(`effort=${opts.effort}`)
    if (opts.intentCategory) bits.push(`category=${opts.intentCategory}`)
    if (opts.constraints?.maxInputPricePerM !== undefined) bits.push(`max-in=$${opts.constraints.maxInputPricePerM}/M`)
    if (opts.constraints?.maxOutputPricePerM !== undefined) bits.push(`max-out=$${opts.constraints.maxOutputPricePerM}/M`)
    console.log(chalk.dim(`  Selection hints: ${bits.join(', ')}\n`))
  }

  try {
    const result = await run(intent, {
      skipReview: opts.skipReview,
      agent: opts.agent,
      model: opts.model,
      effort: opts.effort,
      intentCategory: opts.intentCategory,
      constraints: opts.constraints,
    })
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
