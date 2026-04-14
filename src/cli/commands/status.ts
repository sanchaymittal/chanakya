import chalk from 'chalk'
import { listRuns as listRunsFromDb, getRun, getRunTasks, getRunTokenSummary } from '../../memory/sqlite'


export function statusCommand(runId?: string): void {
  if (runId) {
    showRunDetail(runId)
  } else {
    showAllRuns()
  }
}

function showRunDetail(runId: string): void {
  const run = getRun(runId)
  if (!run) {
    console.error(chalk.red(`Run not found: ${runId}`))
    process.exit(1)
  }

  console.log(chalk.cyan(`\nRun: ${runId}`))
  console.log(`  State:   ${stateColor(run.state)}`)
  console.log(`  Intent:  ${run.intent}`)
  console.log(`  Created: ${run.created_at}`)
  console.log(`  Updated: ${run.updated_at}`)

  const tasks = getRunTasks(runId)
  if (tasks.length > 0) {
    console.log(`\n  Tasks (${tasks.length}):`)
    for (const t of tasks) {
      const icon = t.state === 'completed' ? chalk.green('✓') : t.state === 'failed' ? chalk.red('✗') : chalk.yellow('⋯')
      console.log(`    ${icon} [${t.id.slice(0, 8)}] ${t.role} — ${t.state}`)
    }
  }
  const tokenSummary = getRunTokenSummary(runId)
  if (tokenSummary) {
    const sourceStr = tokenSummary.by_source
      .map(s => `${s.source} ×${s.count}`)
      .join(', ')
    console.log(
      `  Tokens: ${tokenSummary.input_tokens.toLocaleString('en-US')} in` +
      ` / ${tokenSummary.output_tokens.toLocaleString('en-US')} out` +
      ` / ${tokenSummary.cached_tokens.toLocaleString('en-US')} cached` +
      `  (${sourceStr})`
    )
  }
  console.log()
}

function showAllRuns(): void {
  const runs = listRunsFromDb()
  if (runs.length === 0) {
    console.log(chalk.dim('No runs found.'))
    return
  }

  console.log(chalk.cyan(`\nAll Runs (${runs.length}):`))
  for (const r of runs) {
    console.log(`  ${stateColor(r.state)} ${r.id.slice(0, 8)} — ${r.intent.slice(0, 60)} [${r.created_at.slice(0, 10)}]`)
  }
  console.log()
}

function stateColor(state: string): string {
  if (state === 'completed') return chalk.green(state)
  if (state === 'failed') return chalk.red(state)
  if (state === 'executing') return chalk.yellow(state)
  return chalk.dim(state)
}
