import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadRegistry } from '../../src/agents/registry'

describe('agents.d drop-in', () => {
  let home: string
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-reg-'))
    process.env.CHANAKYA_HOME = home
  })
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
  })

  it('loads agent from ~/.chanakya/agents.d/*.json', async () => {
    await fs.mkdir(path.join(home, 'agents.d'), { recursive: true })
    await fs.writeFile(
      path.join(home, 'agents.d', 'stub.json'),
      JSON.stringify({
        name: 'stub', cli: 'stub-cli', checkAvailable: 'stub-cli --version',
        quotaCheckCmd: null, aliasStrategy: 'identity',
        models: [{ id: 'stub-model-1', effort: 'medium', intents: ['coding'] }]
      })
    )
    const reg = await loadRegistry()
    expect(reg.agents.find(a => a.name === 'stub')).toBeDefined()
  })

  it('drop-in agent can appear alongside built-in seeds', async () => {
    await fs.mkdir(path.join(home, 'agents.d'), { recursive: true })
    await fs.writeFile(
      path.join(home, 'agents.d', 'stub2.json'),
      JSON.stringify({
        name: 'stub2', cli: 'stub2', checkAvailable: 'true', quotaCheckCmd: null,
        models: [{ id: 'stub-a', effort: 'low', intents: ['coding'] }]
      })
    )
    const reg = await loadRegistry()
    expect(reg.agents.length).toBeGreaterThanOrEqual(1)
    expect(reg.agents.some(a => a.name === 'stub2')).toBe(true)
  })
})
