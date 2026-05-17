import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { bootStores, closeStores } from '@sanchaymittal/cnk-event'
import { subscribe, validateTarget } from '../../../../daemon/src/mcp-tools/subscribe.js'
import { makeCnkHome } from '../../../../daemon/tests/helpers/jsonl-fixture.js'

let fix: Awaited<ReturnType<typeof makeCnkHome>>

beforeEach(async () => {
  fix = await makeCnkHome()
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  await fix.cleanup()
})

describe('subscribe — MVP target kind narrowing (bug_022)', () => {
  it('rejects target.kind=http (post-MVP)', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'http', url: 'http://localhost:9090/e' } as unknown as { kind: 'file'; path: string },
      })
    ).rejects.toThrow(/invalid target\.kind/)
  })

  it('rejects target.kind=fifo (post-MVP)', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'fifo', path: '/tmp/myfifo' } as unknown as { kind: 'file'; path: string },
      })
    ).rejects.toThrow(/invalid target\.kind/)
  })

  it('accepts target.kind=file', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok.ndjson' },
      })
    ).resolves.toBeDefined()
  })

  it('accepts target.kind=exec', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'exec', cmd: 'notify-send' },
      })
    ).resolves.toBeDefined()
  })
})

describe('subscribe — expiresAt RFC3339 validation (bug_005)', () => {
  it('rejects expiresAt="tomorrow" (not RFC3339)', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok.ndjson' },
        expiresAt: 'tomorrow',
      })
    ).rejects.toThrow('expiresAt must be a valid RFC3339 timestamp')
  })

  it('accepts expiresAt="2026-01-01T00:00:00Z" (valid RFC3339)', async () => {
    await expect(
      subscribe({
        filter: "subject = 'a'",
        target: { kind: 'file', path: '/tmp/ok2.ndjson' },
        expiresAt: '2026-01-01T00:00:00Z',
      })
    ).resolves.toBeDefined()
  })
})

describe('validateTarget — exported (dependency for bug_001)', () => {
  it('is callable from outside module', () => {
    expect(typeof validateTarget).toBe('function')
    expect(() => validateTarget({ kind: 'file', path: '/tmp/x.ndjson' })).not.toThrow()
  })

  it('throws on invalid kind', () => {
    expect(() => validateTarget({ kind: 'http', url: 'http://x' })).toThrow(/invalid target\.kind/)
  })
})
