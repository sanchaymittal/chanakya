import { describe, it, expect } from 'vitest'
import { ChanakayaStdioServer } from '../../../src/runtime/chanakaya-stdio-server'

describe('spawn_agent schema', () => {
  it('agent enum includes opencode and codex (was missing)', () => {
    const server = new ChanakayaStdioServer()
    const def = server.registry().list().find((d) => d.name === 'spawn_agent')
    expect(def).toBeDefined()
    const props = def!.inputSchema.properties as Record<string, { enum?: string[] }>
    const enumValues = props.agent.enum ?? []
    expect(enumValues).toContain('opencode')
    expect(enumValues).toContain('codex')
    expect(enumValues).toContain('gemini')
    expect(enumValues).toContain('claude-code')
    expect(enumValues).toContain('antigravity')
    expect(enumValues).toContain('auto')
  })

  it('schema exposes effort and skill params', () => {
    const server = new ChanakayaStdioServer()
    const def = server.registry().list().find((d) => d.name === 'spawn_agent')
    const props = def!.inputSchema.properties as Record<string, unknown>
    expect(props.effort).toBeDefined()
    expect(props.skill).toBeDefined()
  })

  it('effort enum has all 5 tiers', () => {
    const server = new ChanakayaStdioServer()
    const def = server.registry().list().find((d) => d.name === 'spawn_agent')
    const props = def!.inputSchema.properties as Record<string, { enum?: string[] }>
    const enumValues = props.effort.enum ?? []
    expect(enumValues).toEqual(expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max']))
  })
})
