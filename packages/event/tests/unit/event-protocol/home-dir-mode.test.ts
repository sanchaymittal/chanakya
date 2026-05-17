import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { bootStores, closeStores, getSubStore } from '@sanchaymittal/cnk-event'
import { genSigningKey } from '@sanchaymittal/cnk-event'
import { ulid } from 'ulid'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'
import { PidStore } from '../../../../daemon/src/storage/pid-store-jsonl.js'
import { acquireSingletonLock, releaseSingletonLock } from '../../../../daemon/src/daemon/singleton-lock.js'
import { singletonLockDir } from '../../../../daemon/src/runtime/state-paths.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  await fix.cleanup()
})

describe('JSONL store file modes (replaces sqlite-dir-mode.test.ts)', () => {
  it('~/.cnk/events is created with mode 0o700 (spec §6.1)', () => {
    const mode = statSync(join(fix.home, 'events')).mode & 0o777
    expect(mode).toBe(0o700)
  })

  it('subs.jsonl is created with mode 0o600 after first write', async () => {
    await getSubStore().create({
      sub_id: `sub_${ulid()}`,
      filter: "type = 'test'",
      target_json: { kind: 'file', path: '/tmp/x.json' },
      mode: 'structured',
      signed: false,
      one_shot: false,
      signing_key: genSigningKey(),
    })
    const mode = statSync(join(fix.home, 'subs.jsonl')).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('pids.jsonl is created with mode 0o600 after first write', async () => {
    const pidStore = new PidStore()
    await pidStore.boot()
    await pidStore.record('sa-test-001', process.pid, 'test-adapter')
    await pidStore.close()
    const mode = statSync(join(fix.home, 'pids.jsonl')).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('cnkd.lock.d is created with mode 0o700 when singleton lock is acquired', async () => {
    const lockDir = singletonLockDir()
    const result = await acquireSingletonLock(lockDir)
    expect(result.acquired).toBe(true)
    const mode = statSync(lockDir).mode & 0o777
    expect(mode).toBe(0o700)
    await releaseSingletonLock(lockDir)
  })

  it('cnkd.lock.d/pid is created with mode 0o600', async () => {
    const lockDir = singletonLockDir()
    const result = await acquireSingletonLock(lockDir)
    expect(result.acquired).toBe(true)
    const pidMode = statSync(join(lockDir, 'pid')).mode & 0o777
    expect(pidMode).toBe(0o600)
    await releaseSingletonLock(lockDir)
  })
})
