import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'; import os from 'node:os'; import path from 'node:path'
import { selectModel } from '../../src/agents/select'
import * as registry from '../../src/agents/registry'

vi.mock('../../src/agents/registry', async () => {
  const actual = await vi.importActual('../../src/agents/registry') as any
  return {
    ...actual,
    loadRegistry: vi.fn(),
  }
})

describe('role symmetry', () => {
  let home: string
  let mockAgents: any[]
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-rs-'))
    process.env.CHANAKYA_HOME = home
    const ad = path.join(home, 'agents.d'); await fs.mkdir(ad, { recursive: true })
    mockAgents = []
    for (const name of ['alpha', 'beta', 'gamma']) {
      const agent = {
        name, cli: 'true', checkAvailable: 'true', quotaCheckCmd: null,
        models: [{ id: `${name}-m`, effort: 'medium', intents: ['coding'] }],
      }
      mockAgents.push(agent)
      await fs.writeFile(path.join(ad, `${name}.json`), JSON.stringify(agent))
    }
    await fs.writeFile(path.join(home, 'models.json'), JSON.stringify({ agents: [] }))
    vi.mocked(registry.loadRegistry).mockResolvedValue({ agents: mockAgents })
  })
  afterEach(async () => { 
    delete process.env.CHANAKYA_HOME
    await fs.rm(home, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const provider = {
    name: 's',
    async fetchBenches(ids: string[]) {
      return ids.map(id => ({ alias: id, scores: {}, categoryScores: { coding: 0.5 + (id.length % 3) * 0.1 }, fetchedAt: new Date().toISOString(), meta: {} }))
    },
    async listCategories() { return ['coding'] },
  }

  it('each agent can serve as the expert while the other two are candidates', async () => {
    for (const expertAgent of ['alpha', 'beta', 'gamma']) {
      const config: any = {
        cacheTtlDays: 7, decisionCache: { enabled: false },
        scorers: { effort: { weight: 1 }, bench: { weight: 2 }, priority: { weight: 1.5 } },
        intents: { coding: { benchCategories: ['coding'] } },
        expertRouter: { enabled: true, agent: expertAgent, model: `${expertAgent}-m`, temperature: 0, timeoutMs: 1000, fallbacks: [] },
        priority: { rules: [] },
      }
      const otherAgents = ['alpha', 'beta', 'gamma'].filter(a => a !== expertAgent)
      const expertRunner = async (cmd: string[]) => {
        const picked = otherAgents[0]
        return JSON.stringify({ agent: picked, model: `${picked}-m`, reason: 'role-test' })
      }
      const d = await selectModel({ intent: 'coding', effort: 'medium' }, { config, benchProvider: provider, expertRunner })
      expect(otherAgents).toContain(d.agent)
    }
  })
})
