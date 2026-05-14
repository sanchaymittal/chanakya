// packages/cnk/tests/client-paths.test.ts (REWRITE)
import { describe, test, expect } from 'vitest'
import {
  homeCnk, singletonLockDir,
  subsLogPath, subsSnapPath,
  pidsLogPath, pidsSnapPath,
  subSeqsLogPath, subSeqsSnapPath,
  subjectSeqsLogPath, subjectSeqsSnapPath,
  sockPath, registryPath,
} from '../src/client/paths'
import { homedir } from 'node:os'
import { join } from 'node:path'

describe('paths', () => {
  const H = join(homedir(), '.cnk')
  test.each([
    ['homeCnk', homeCnk(), H],
    ['singletonLockDir', singletonLockDir(), join(H, 'cnkd.lock.d')],
    ['subsLogPath', subsLogPath(), join(H, 'subs.jsonl')],
    ['subsSnapPath', subsSnapPath(), join(H, 'subs.snap.json')],
    ['pidsLogPath', pidsLogPath(), join(H, 'pids.jsonl')],
    ['pidsSnapPath', pidsSnapPath(), join(H, 'pids.snap.json')],
    ['subSeqsLogPath', subSeqsLogPath(), join(H, 'sub-seqs.jsonl')],
    ['subSeqsSnapPath', subSeqsSnapPath(), join(H, 'sub-seqs.snap.json')],
    ['subjectSeqsLogPath', subjectSeqsLogPath(), join(H, 'subject-seqs.jsonl')],
    ['subjectSeqsSnapPath', subjectSeqsSnapPath(), join(H, 'subject-seqs.snap.json')],
    ['sockPath', sockPath(), join(H, 'cnkd.sock')],
    ['registryPath', registryPath(), join(H, 'cnkd.json')],
    // event log path owned by jsonl-events.ts `eventsPath`, NOT paths.ts (don't re-export)
  ])('%s returns expected path', (_, got, want) => expect(got).toBe(want))

  test('dbPath + lockPath are removed exports', async () => {
    const mod = await import('../src/client/paths')
    expect((mod as any).dbPath).toBeUndefined()
    expect((mod as any).lockPath).toBeUndefined()
  })
})
