import { Command } from 'commander'
import { selectModel } from '../../agents/select'
import { ZeroevalProvider } from '../../bench/zeroeval-provider'
import { loadRegistry } from '../../agents/registry'
import fs from 'node:fs/promises'; import path from 'node:path'; import os from 'node:os'

async function loadConfig(): Promise<any> {
  const p = path.join(process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya'), 'config.json')
  return JSON.parse(await fs.readFile(p, 'utf-8'))
}

export function registerSelect(program: Command) {
  program.command('select')
    .option('--intent <s>', 'task intent')
    .option('--effort <s>', 'effort tier')
    .option('--json', 'machine-readable output')
    .option('--refresh', 'bypass decision-cache')
    .option('--no-expert', 'deterministic only')
    .action(async (opts) => {
      const cfg = await loadConfig()
      if (opts.refresh) cfg.decisionCache = { ...cfg.decisionCache, enabled: false }
      if (opts.noExpert === false) cfg.expertRouter = { ...cfg.expertRouter, enabled: false }
      const provider = new ZeroevalProvider({
        name: cfg.benchProvider.name, baseUrl: cfg.benchProvider.baseUrl,
        apiKey: process.env.CHANAKYA_LLM_STATS_KEY ?? cfg.benchProvider.apiKey,
      })
      const d = await selectModel({ intent: opts.intent, effort: opts.effort }, { config: cfg, benchProvider: provider })
      process.stdout.write(JSON.stringify(d, null, 2) + '\n')
    })
}
