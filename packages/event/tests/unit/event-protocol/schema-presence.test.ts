import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('subagent.terminal.v1 schema', () => {
  it('exists at daemon/schemas/subagent.terminal.v1.json', () => {
    const text = readFileSync(join(__dirname, '../../../../daemon/schemas/subagent.terminal.v1.json'), 'utf8')
    const json = JSON.parse(text) as Record<string, unknown>
    expect(json.$id).toBe('https://schemas.cnk.dev/subagent.terminal.v1.json')
    expect(json.title).toBe('subagent.terminal v1')
    expect((json as { required?: string[] }).required).toContain('terminal')
    expect((json as { properties?: Record<string, unknown> }).properties?.skillManifest).toBeTruthy()
    expect((json as { properties?: Record<string, unknown> }).properties?.burn).toBeTruthy()
  })
})
