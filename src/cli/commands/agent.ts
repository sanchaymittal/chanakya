import { Command } from 'commander'
import chalk from 'chalk'
import { loadRegistry } from '../../agents/registry'
import { loadQuotaCache, probeQuota, saveQuotaCache } from '../../agents/quota'

export function agentCommand(): Command {
  const cmd = new Command('agent').description('Manage registered agents')

  cmd
    .command('probe <name>')
    .description('Force quota re-check for an agent and update cache')
    .action(async (name: string) => {
      const registry = await loadRegistry()
      const agent = registry.agents.find((a) => a.name === name)
      if (!agent) {
        console.error(chalk.red(`Unknown agent "${name}". Registered: ${registry.agents.map((a) => a.name).join(', ')}`))
        process.exit(1)
      }
      if (!agent.quotaCheckCmd) {
        console.log(chalk.dim(`Agent "${name}" has no quota check configured.`))
        return
      }
      console.log(chalk.cyan(`Probing quota for "${name}"...`))
      const exhausted = await probeQuota(agent)
      const cache = await loadQuotaCache()
      const now = new Date().toISOString()
      const ttl = agent.quotaCheckTTLHours ?? 6
      cache[name] = {
        exhausted,
        checkedAt: now,
        resetAt: new Date(Date.now() + ttl * 60 * 60 * 1000).toISOString(),
      }
      await saveQuotaCache(cache)
      const icon = exhausted ? chalk.red('✗ quota exhausted') : chalk.green('✓ quota available')
      console.log(`  ${icon}`)
    })

  return cmd
}
