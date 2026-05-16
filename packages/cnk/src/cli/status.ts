import { PidStore } from '../storage/pid-store-jsonl.js'

export interface StatusCliOptions { writeOut?: (s: string) => void }

export async function runStatusCli(_argv: string[], opts: StatusCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  try {
    const pidStore = new PidStore()
    await pidStore.boot()
    const rows = pidStore.list()
    if (rows.length === 0) { writeOut('no live runs\n'); return 0 }
    for (const r of rows) writeOut(`${r.subagent_id}\t${r.adapter}\t${r.started_at}\n`)
    await pidStore.close()
  } catch { writeOut('no live runs\n') }
  return 0
}
