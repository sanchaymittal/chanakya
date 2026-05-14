import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { AppendLog, Snapshot } from './jsonl-store'
import { eventsDir } from './jsonl-events.js'
import {
  subSeqsLogPath, subSeqsSnapPath,
  subjectSeqsLogPath, subjectSeqsSnapPath,
} from '../client/paths'

type SubjectSeqRec = { v: 1; op: 'set'; ts: string; subject: string; last_seq: number }
type SubSeqRec = { v: 1; op: 'set'; ts: string; sub_id: string; subject: string; last_seq: number }

export class SeqStore {
  private subjectSeqs = new Map<string, number>()
  private subSeqs = new Map<string, number>() // key: `${sub_id}::${subject}`
  private subjectLog = new AppendLog(subjectSeqsLogPath())
  private subLog = new AppendLog(subSeqsLogPath())
  private subjectSnap = new Snapshot<{ subject: string; last_seq: number }>(subjectSeqsSnapPath())
  private subSnap = new Snapshot<{ sub_id: string; subject: string; last_seq: number }>(subSeqsSnapPath())

  async boot(): Promise<void> {
    await this.subjectSnap.clearCrashResidue(); await this.subSnap.clearCrashResidue()
    const sjs = await this.subjectSnap.load()
    if (sjs) for (const r of sjs.projection) this.subjectSeqs.set(r.subject, r.last_seq)
    const ss = await this.subSnap.load()
    if (ss) for (const r of ss.projection) this.subSeqs.set(`${r.sub_id}::${r.subject}`, r.last_seq)

    // tail subject-seqs
    const subjTail = await readFile(subjectSeqsLogPath(), 'utf8').catch(() => '')
    let badInterior = false
    for (const line of subjTail.split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line) as SubjectSeqRec; this.subjectSeqs.set(r.subject, r.last_seq) }
      catch { badInterior = true; break } // hot-path tier: auto-truncate at first bad
    }
    if (badInterior) {
      // emit warn; truncation happens via separate maintenance, not in boot fast-path
      console.warn('[cnk] subject-seqs.jsonl corrupt — relying on cross-recovery')
    }

    // tail sub-seqs
    const subTail = await readFile(subSeqsLogPath(), 'utf8').catch(() => '')
    for (const line of subTail.split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line) as SubSeqRec; this.subSeqs.set(`${r.sub_id}::${r.subject}`, r.last_seq) }
      catch { console.warn('[cnk] sub-seqs.jsonl corrupt at line; truncating tier'); break }
    }

    // §8.2 cross-recovery scan
    await this.crossRecoverFromEventLogs()
  }

  private async crossRecoverFromEventLogs(): Promise<void> {
    // §8.2 — CEEnvelope is the TOP-LEVEL JSON object per
    // `packages/cnk/src/event-protocol/types.ts` (verified pre-impl):
    //   { specversion: '1.0', id, source, type, subject, time, sequence: STRING, ... }
    // Written by `appendCEEvent(env)` to `~/.cnk/events/<subject>.jsonl`.
    // `env.subject` is the SUBAGENT UUID (also the filename). `env.sequence` is a STRING.
    const dir = eventsDir()
    const files = await readdir(dir).catch(() => [] as string[])
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const content = await readFile(join(dir, f), 'utf8').catch(() => '')
      for (const line of content.split('\n')) {
        if (!line.trim()) continue
        try {
          const env = JSON.parse(line)
          const subj = env?.subject
          const seq = typeof env?.sequence === 'string' ? parseInt(env.sequence, 10) : env?.sequence
          if (typeof subj === 'string' && Number.isFinite(seq)) {
            const cur = this.subjectSeqs.get(subj) ?? 0
            if (seq > cur) this.subjectSeqs.set(subj, seq)
          }
        } catch { /* tolerate partial */ }
      }
    }
  }

  async nextSubjectSeq(subject: string): Promise<number> {
    const cur = this.subjectSeqs.get(subject) ?? 0
    const next = cur + 1
    const rec: SubjectSeqRec = { v: 1, op: 'set', ts: new Date().toISOString(), subject, last_seq: next }
    await this.subjectLog.appendNoSync(rec) // hot path — batched fsync
    this.subjectSeqs.set(subject, next)
    return next
  }

  /**
   * Rewind the subject-seq counter to `last_seq` after a failed event append
   * (spec §7.4). Writes a `set` record so the new lower value is durable +
   * survives crash recovery; mutates the in-memory projection synchronously
   * for the caller's next `nextSubjectSeq` call.
   *
   * Note: this is "internal" use only — broker.ts invokes it when
   * appendCEEvent throws. Callers must not use it to skip forward.
   */
  async _rewindSubjectSeq(subject: string, last_seq: number): Promise<void> {
    const rec: SubjectSeqRec = { v: 1, op: 'set', ts: new Date().toISOString(), subject, last_seq }
    await this.subjectLog.appendAndSync(rec)
    this.subjectSeqs.set(subject, last_seq)
  }

  /** Test-only: read the current subject-seq without advancing it. */
  getSubjectSeq(subject: string): number {
    return this.subjectSeqs.get(subject) ?? 0
  }

  async setSubSeq(sub_id: string, subject: string, last_seq: number): Promise<void> {
    const rec: SubSeqRec = { v: 1, op: 'set', ts: new Date().toISOString(), sub_id, subject, last_seq }
    await this.subLog.appendNoSync(rec)
    this.subSeqs.set(`${sub_id}::${subject}`, last_seq)
  }

  getSubSeq(sub_id: string, subject: string): number | undefined { return this.subSeqs.get(`${sub_id}::${subject}`) }

  async sync(): Promise<void> { await this.subjectLog.syncIfDirty(); await this.subLog.syncIfDirty() }
  async close(): Promise<void> { await this.subjectLog.close(); await this.subLog.close() }
}
