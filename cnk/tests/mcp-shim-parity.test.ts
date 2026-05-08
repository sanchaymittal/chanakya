import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { TOOL_DEFS } from '../src/mcp/tool-defs.js'

describe('MCP shim parity', () => {
  it('tool definitions match the golden file byte-for-byte (modulo whitespace)', () => {
    const golden = JSON.parse(readFileSync(path.join(import.meta.dirname, 'golden', 'mcp-tools-list.json'), 'utf8'))
    expect(JSON.parse(JSON.stringify(TOOL_DEFS))).toEqual(golden)
  })
})
