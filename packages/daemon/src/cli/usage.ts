import { computeUsage, formatHumanReadable, formatJson } from '../usage.js'

export interface UsageCliOptions { writeOut?: (s: string) => void; writeErr?: (s: string) => void }

export async function runUsageCli(argv: string[], opts: UsageCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const idIdx = argv.indexOf('--runId')
  const json = argv.includes('--json')
  if (idIdx === -1 || !argv[idIdx + 1]) { writeErr('usage: cnk usage --runId <subagentId> [--json]\n'); return 1 }
  const r = computeUsage(argv[idIdx + 1])
  writeOut((json ? formatJson(r) : formatHumanReadable(r)) + '\n')
  return 0
}

export { computeUsage, formatHumanReadable, formatJson }
