import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { bootStores, closeStores, getSubStore } from '../../../src/event-protocol/registry.js'
import { genSigningKey } from '../../../src/event-protocol/hmac.js'
import { ulid } from 'ulid'
import { makeCnkHome } from '../../helpers/jsonl-fixture.js'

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
})
