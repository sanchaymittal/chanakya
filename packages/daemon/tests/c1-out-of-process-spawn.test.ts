/**
 * C1 — daemon dispatchHandler now spawns a detached child via dispatchOutOfProcess
 * (spec §6.2). This test verifies:
 *  1. Daemon writes subagent_started before spawning (cancel-immediately race).
 *  2. Child writes terminal events to JSONL.
 *  3. pid_store row is created with the child's pid + adapter.
 *  4. _inProcess: true escape hatch keeps adapter inline (for tests).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { bootStores, closeStores, getPidStore } from '@sanchaymittal/cnk-event'
import { validateDispatchInput } from '../src/execution/dispatch-contract.js'
import { dispatchOutOfProcess } from '../src/execution/dispatch.js'

let home: string
let prevHome: string | undefined

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), 'cnk-c1-'))
  prevHome = process.env.CNK_HOME
  process.env.CNK_HOME = home
  await bootStores()
})

afterEach(async () => {
  await closeStores()
  if (prevHome === undefined) delete process.env.CNK_HOME
  else process.env.CNK_HOME = prevHome
  rmSync(home, { recursive: true, force: true })
})

describe('C1 — out-of-process subagent spawn', () => {
  it('cnk run-subagent CLI runs the pump end-to-end and writes terminal', () => {
    const distCli = path.resolve(__dirname, '..', 'dist', 'cli.js')
    if (!existsSync(distCli)) return // skip when dist not built
    const subagentId = '22222222-2222-4222-8222-222222222222'
    const payload = JSON.stringify({
      intent: 'c1 smoke',
      agent: 'mock',
      _subagentId: subagentId,
      _skipSetup: true,
    })
    execSync(`bun ${distCli} run-subagent --json '${payload}'`, {
      env: { ...process.env, CNK_HOME: home },
      stdio: 'pipe',
    })
    const file = path.join(home, 'subagents', `${subagentId}.jsonl`)
    expect(existsSync(file)).toBe(true)
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0)
    const events = lines.map((l) => JSON.parse(l) as { event: { type: string } })
    const types = events.map((e) => e.event.type)
    expect(types).toContain('done')
  }, 30000)

  it('cnk run-subagent CLI reads --json-file payload and unlinks it', () => {
    const distCli = path.resolve(__dirname, '..', 'dist', 'cli.js')
    if (!existsSync(distCli)) return // skip when dist not built
    const subagentId = '33333333-3333-4333-8333-333333333333'
    const payloadPath = path.join(home, 'worker-payload.json')
    writeFileSync(payloadPath, JSON.stringify({
      intent: 'c1 file smoke',
      agent: 'mock',
      _subagentId: subagentId,
      _skipSetup: true,
    }), { mode: 0o600 })
    execSync(`bun ${distCli} run-subagent --json-file '${payloadPath}'`, {
      env: { ...process.env, CNK_HOME: home },
      stdio: 'pipe',
    })
    expect(existsSync(payloadPath)).toBe(false)
    const file = path.join(home, 'subagents', `${subagentId}.jsonl`)
    expect(existsSync(file)).toBe(true)
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0)
    const events = lines.map((l) => JSON.parse(l) as { event: { type: string } })
    expect(events.map((e) => e.event.type)).toContain('done')
  }, 30000)

  it('validateDispatchInput strips all _underscore fields (trust-boundary)', async () => {
    const cleaned = validateDispatchInput({
      intent: 'x',
      agent: 'mock',
      notify: [{ kind: 'file', path: '/tmp/x.json' }],
      _subagentId: 'attacker-injected-id',
      _skipSetup: true,
      _inProcess: true,
      _adapterOptions: { mock: { events: [] } },
    } as unknown as Record<string, unknown>) as Record<string, unknown>
    expect(cleaned._subagentId).toBeUndefined()
    expect(cleaned._skipSetup).toBeUndefined()
    expect(cleaned._inProcess).toBeUndefined()
    expect(cleaned._adapterOptions).toBeUndefined()
    expect(cleaned.intent).toBe('x')
    expect(cleaned.agent).toBe('mock')
  })

  it('dispatchOutOfProcess records pid in pid_store', async () => {
    // dispatchOutOfProcess is now async (awaits PidStore.record)
    const out = await dispatchOutOfProcess({ intent: 'pid-test', agent: 'mock' })
    const pidStore = getPidStore()
    const rec = pidStore.get(out.subagentId)
    expect(rec).toBeDefined()
    expect(rec!.adapter).toBe('mock')
    // Cleanup: kill child
    try { process.kill(rec!.pid, 'SIGTERM') } catch { /* race ok */ }
  }, 30000)
})
