// packages/daemon/src/runtime/state-paths.ts
import { homedir } from 'node:os'
import { join } from 'node:path'

export const homeCnk = (): string => process.env.CNK_HOME ?? join(homedir(), '.cnk')
export const singletonLockDir = (): string => join(homeCnk(), 'cnkd.lock.d')
export const sockPath = (): string => join(homeCnk(), 'cnkd.sock')
export const registryPath = (): string => join(homeCnk(), 'cnkd.json')
export const subsLogPath = (): string => join(homeCnk(), 'subs.jsonl')
export const subsSnapPath = (): string => join(homeCnk(), 'subs.snap.json')
export const pidsLogPath = (): string => join(homeCnk(), 'pids.jsonl')
export const pidsSnapPath = (): string => join(homeCnk(), 'pids.snap.json')
export const subSeqsLogPath = (): string => join(homeCnk(), 'sub-seqs.jsonl')
export const subSeqsSnapPath = (): string => join(homeCnk(), 'sub-seqs.snap.json')
export const subjectSeqsLogPath = (): string => join(homeCnk(), 'subject-seqs.jsonl')
export const subjectSeqsSnapPath = (): string => join(homeCnk(), 'subject-seqs.snap.json')
export const eventsDir = (): string => join(homeCnk(), 'events')
// NOTE: event log path is owned by event-protocol/jsonl-events.ts as `eventsPath(subject)`.
// `subject` is the subagent UUID per CEEnvelope.subject. Real path = ~/.cnk/events/<subject>.jsonl.
// Do NOT duplicate the helper here; import from `./event-protocol/jsonl-events` if needed.
//
// subagentsDir: per-subagent event JSONL written by subagent-store.ts (legacy/in-process path).
// This is separate from eventsDir() (CE envelope store in event-protocol/jsonl-events.ts).
export const subagentsDir = (): string => join(homeCnk(), 'subagents')
// daemonLogPath: daemon stderr/diagnostic log (`~/.cnk/cnkd.log`).
export const daemonLogPath = (): string => join(homeCnk(), 'cnkd.log')
