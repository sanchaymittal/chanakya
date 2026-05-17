// packages/daemon/tests/client-paths.test.ts (REWRITE)
import { describe, test, expect } from 'vitest'
import {
  homeCnk, singletonLockDir,
  subsLogPath, subsSnapPath,
  pidsLogPath, pidsSnapPath,
  subSeqsLogPath, subSeqsSnapPath,
  subjectSeqsLogPath, subjectSeqsSnapPath,
  sockPath, registryPath,
} from '../src/runtime/state-paths.js'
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
    const mod = await import('../src/runtime/state-paths.js')
    expect((mod as any).dbPath).toBeUndefined()
    expect((mod as any).lockPath).toBeUndefined()
  })

  test('CNK_HOME env override propagates through all helpers', async () => {
    const original = process.env.CNK_HOME
    process.env.CNK_HOME = '/tmp/cnk-override-fixture'
    try {
      // re-import is not needed because the helpers read env lazily on each call
      expect(homeCnk()).toBe('/tmp/cnk-override-fixture')
      expect(singletonLockDir()).toBe('/tmp/cnk-override-fixture/cnkd.lock.d')
      expect(subsLogPath()).toBe('/tmp/cnk-override-fixture/subs.jsonl')
      expect(subjectSeqsSnapPath()).toBe('/tmp/cnk-override-fixture/subject-seqs.snap.json')
      expect(sockPath()).toBe('/tmp/cnk-override-fixture/cnkd.sock')
    } finally {
      if (original === undefined) delete process.env.CNK_HOME
      else process.env.CNK_HOME = original
    }
  })
})
