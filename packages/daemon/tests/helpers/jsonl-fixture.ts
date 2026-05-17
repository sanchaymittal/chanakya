import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export async function makeCnkHome(): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'cnk-fix-'))
  // event log directory is `~/.cnk/events/` per CEEnvelope.subject layout
  // (`appendCEEvent` writes to `events/<subject>.jsonl`, where subject = subagent UUID)
  await mkdir(join(home, 'events'), { recursive: true, mode: 0o700 })
  process.env.CNK_HOME = home
  return { home, cleanup: async () => { await rm(home, { recursive: true, force: true }); delete process.env.CNK_HOME } }
}
