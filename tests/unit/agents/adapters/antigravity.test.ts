// tests/unit/agents/adapters/antigravity.test.ts
import { describe, it, expect, vi } from 'vitest'
import { AntigravityAgentAdapter } from '../../../../src/agents/adapters/antigravity'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'

describe('AntigravityAgentAdapter', () => {
  it('has name "antigravity"', () => {
    expect(new AntigravityAgentAdapter({}).name).toBe('antigravity')
  })

  it('supportedModels returns multi-family list (gemini + claude + gpt-oss)', () => {
    const ms = new AntigravityAgentAdapter({}).supportedModels()
    expect(ms.some(m => m.includes('gemini-3-flash'))).toBe(true)
    expect(ms.some(m => m.includes('claude-sonnet'))).toBe(true)
    expect(ms.some(m => m.includes('gpt-oss'))).toBe(true)
  })
})

describe('AntigravityAgentAdapter MCP injection', () => {
  it('writes .ag/mcp.json with chanakya remote URL before run', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      // _writeMcpConfig is internal; expose for test.
      await (a as any)._writeMcpConfig(tmpRoot, 'http://127.0.0.1:55555/mcp')
      const content = JSON.parse(await fs.readFile(path.join(tmpRoot, '.ag', 'mcp.json'), 'utf8'))
      expect(content.mcpServers?.chanakya?.type).toBe('http')
      expect(content.mcpServers?.chanakya?.url).toBe('http://127.0.0.1:55555/mcp')
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('restores or removes .ag/mcp.json at end', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-mcp-test-'))
    try {
      const a = new AntigravityAgentAdapter({})
      await (a as any)._writeMcpConfig(tmpRoot, 'http://x')
      await (a as any)._restoreMcpConfig(tmpRoot)
      // File should be absent (no original existed).
      await expect(fs.access(path.join(tmpRoot, '.ag', 'mcp.json'))).rejects.toThrow()
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
