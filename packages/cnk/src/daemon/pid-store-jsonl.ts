import { readFile } from 'node:fs/promises'
import { AppendLog, Compactor, Snapshot } from '../event-protocol/jsonl-store'
import { pidsLogPath, pidsSnapPath } from '../runtime/state-paths.js'

export interface PidRecord { subagent_id: string; pid: number; adapter: string; started_at: string }
type Rec =
  | { v: 1; op: 'record'; ts: string; subagent_id: string; pid: number; adapter: string; started_at: string }
  | { v: 1; op: 'remove'; ts: string; subagent_id: string }

export class PidStore {
  private projection = new Map<string, PidRecord>()
  private log = new AppendLog(pidsLogPath())
  private snap = new Snapshot<PidRecord>(pidsSnapPath())
  private compactor = new Compactor<PidRecord>(this.log, this.snap, { lines: 50_000, bytes: 8 * 1024 * 1024 })

  async boot(): Promise<void> {
    await this.snap.clearCrashResidue()
    const s = await this.snap.load(); if (s) for (const r of s.projection) this.projection.set(r.subagent_id, r)
    const tail = await readFile(pidsLogPath(), 'utf8').catch(() => '')
    for (const line of tail.split('\n')) {
      if (!line.trim()) continue
      try { this.apply(JSON.parse(line) as Rec) }
      catch { throw new Error(`pids.jsonl interior corruption — start with --repair`) }
    }
  }

  private apply(r: Rec): void {
    if (r.op === 'record') this.projection.set(r.subagent_id, { subagent_id: r.subagent_id, pid: r.pid, adapter: r.adapter, started_at: r.started_at })
    else this.projection.delete(r.subagent_id)
  }

  async record(subagent_id: string, pid: number, adapter: string): Promise<void> {
    const rec: Rec = { v: 1, op: 'record', ts: new Date().toISOString(), subagent_id, pid, adapter, started_at: new Date().toISOString() }
    await this.log.appendAndSync(rec); this.apply(rec)
    await this.compactor.maybeCompact(() => Array.from(this.projection.values()))
  }
  async remove(subagent_id: string): Promise<void> {
    const rec: Rec = { v: 1, op: 'remove', ts: new Date().toISOString(), subagent_id }
    await this.log.appendNoSync(rec); this.apply(rec)
    await this.compactor.maybeCompact(() => Array.from(this.projection.values()))
  }
  list(): PidRecord[] { return Array.from(this.projection.values()) }
  get(subagent_id: string): PidRecord | undefined { return this.projection.get(subagent_id) }
  async close(): Promise<void> { await this.log.close() }
}
