import { Command } from 'commander'
import { loadBenchCache, saveBenchCache } from '../../bench/cache'
import { ZeroevalProvider } from '../../bench/zeroeval-provider'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

async function loadConfig(): Promise<any> {
  const p = path.join(process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya'), 'config.json')
  return JSON.parse(await fs.readFile(p, 'utf-8'))
}

export function registerBench(program: Command) {
  const bench = program.command('bench')
  bench.command('fetch').action(async () => {
    // simplified implementation for task
    process.stdout.write('fetch not implemented in this scope\n')
  })
  bench.command('show <model>').action(async (model: string) => {
    const c = await loadBenchCache()
    process.stdout.write(JSON.stringify(c[model] ?? null, null, 2) + '\n')
  })
  bench.command('clear').action(async () => { await saveBenchCache({}) })
  bench.command('categories').action(async () => {
    const cfg = await loadConfig()
    const provider = new ZeroevalProvider({
      name: cfg.benchProvider.name,
      baseUrl: cfg.benchProvider.baseUrl,
      apiKey: process.env.CHANAKYA_LLM_STATS_KEY ?? cfg.benchProvider.apiKey,
    })
    process.stdout.write((await provider.listCategories()).join('\n') + '\n')
  })
  bench.command('resolve').option('--auto').action(async () => {
    process.stdout.write('resolve not implemented in this scope\n')
  })
}
