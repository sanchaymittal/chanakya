import { Command } from 'commander'
import chalk from 'chalk'
import { execSync } from 'child_process'
import { loadRegistry } from '../../agents/registry'
import { loadQuotaCache, probeQuota, saveQuotaCache } from '../../agents/quota'
import { refreshModels } from '../../agents/models-cache'
import { listAgents, AGENT_CATALOG } from '../../agents/catalog'
import type { AgentName } from '../../agents/catalog'

export function agentCommand(): Command {
  const cmd = new Command('agent').description('Manage registered agents')

  cmd
    .command('ls')
    .description('List all registered agents and their status')
    .action(async () => {
      const registry = await loadRegistry()
      const quotaCache = await loadQuotaCache()

      console.log(chalk.bold('\nRegistered Agents:'))
      const header = `${'name'.padEnd(15)} ${'defaultModel'.padEnd(35)} ${'avail'.padEnd(7)} ${'quota'}`
      console.log(chalk.dim(header))
      console.log(chalk.dim(''.padEnd(header.length, '-')))

      for (const agent of registry.agents) {
        const entry = AGENT_CATALOG.find((e) => e.name === agent.name)
        const defaultModel = entry?.defaultModel ?? 'unknown'

        let availIcon = '✗'
        let availColor = chalk.red
        try {
          execSync(`which ${agent.cli}`, { stdio: 'ignore' })
          availIcon = '✓'
          availColor = chalk.green
        } catch {
          // not found
        }

        let quota = 'n/a'
        if (agent.quotaCheckCmd) {
          const cached = quotaCache[agent.name]
          if (cached) {
            quota = cached.exhausted ? chalk.red('exhausted') : chalk.green('available')
          } else {
            quota = chalk.dim('unknown')
          }
        }

        console.log(
          agent.name.padEnd(15),
          defaultModel.padEnd(35),
          availColor(availIcon).padEnd(16), // Account for chalk escape codes
          quota
        )
      }
      console.log('')
    })

  cmd
    .command('show <name>')
    .description('Show full configuration for an agent')
    .action(async (name: string) => {
      const registry = await loadRegistry()
      const agent = registry.agents.find((a) => a.name === name)
      if (!agent) {
        console.error(chalk.red(`Unknown agent "${name}". Registered: ${registry.agents.map((a) => a.name).join(', ')}`))
        process.exit(1)
      }

      const entry = AGENT_CATALOG.find((e) => e.name === name)

      console.log(chalk.bold(`\nAgent: ${agent.name}`))
      console.log(`  cli:            ${agent.cli}`)
      console.log(`  defaultModel:   ${entry?.defaultModel ?? 'n/a'}`)

      console.log(`  models:`)
      if (entry?.models) {
        for (const m of entry.models) {
          console.log(`    - ${m.id} (${m.description})`)
        }
      } else {
        console.log(`    (dynamic - run 'agent refresh ${name}' to populate cache)`)
      }

      console.log(`  checkAvailable: ${agent.checkAvailable}`)
      console.log(`  checkQuota:     ${agent.quotaCheckCmd ?? 'n/a'}`)
      console.log(`  listModels:     ${entry?.listModels ?? 'n/a'}\n`)
    })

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

  cmd
    .command('refresh <name>')
    .description('Force re-fetch of an agent model list (invalidates 24h cache)')
    .action(async (name: string) => {
      const known = listAgents()
      if (!known.includes(name as AgentName)) {
        console.error(chalk.red(`Unknown agent "${name}". Registered: ${known.join(', ')}`))
        process.exit(1)
      }
      console.log(chalk.cyan(`Refreshing model list for "${name}"...`))
      const models = await refreshModels(name as AgentName)
      console.log(chalk.green(`  \u2713 fetched ${models.length} model${models.length === 1 ? '' : 's'}`))
    })

  return cmd
}
