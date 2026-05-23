/**
 * Tier-3 stdio-MCP transport smoke. Spawns `node dist/cli.js serve` as a real
 * child process and drives it via @modelcontextprotocol/sdk's stdio Client.
 *
 * Validates:
 *   - Binary launches (`cnk serve`)
 *   - tools/list returns 8 entries (dispatch, tail, cancel, subscribe, unsubscribe, list_subscriptions, sub_ping, rotate_signing_key)
 *   - tools/call round-trips JSON-RPC correctly
 *   - dispatch → tail polling loop completes against the mock adapter
 *
 * If this passes, the same transport will work when Claude Code spawns cnk
 * via its `~/.claude.json` mcpServers entry.
 *
 * Skipped unless `dist/` is built. Build first via `npm run build`.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { UdsClient } from '@sanchaymittal/cnk-runtime'

const CLI_PATH = resolve(__dirname, '..', 'dist', 'cli.js')
const HAS_BUILD = existsSync(CLI_PATH)
const describeIfBuilt = HAS_BUILD ? describe : describe.skip
const UNKNOWN_SUBAGENT_ID = '00000000-0000-4000-8000-000000000000'

let tmpHome: string
let client: Client
let transport: StdioClientTransport

beforeAll(() => {
  if (!HAS_BUILD) {
    console.warn(`tier-3 skipped — ${CLI_PATH} missing. Run \`npm run build\`.`)
  }
})

beforeEach(async () => {
  if (!HAS_BUILD) return
  tmpHome = mkdtempSync(join(tmpdir(), 'cnk-tier3-'))
  transport = new StdioClientTransport({
    command: 'node',
    args: [CLI_PATH, 'serve'],
    env: { ...process.env, CNK_HOME: tmpHome },
  })
  client = new Client(
    { name: 'cnk-tier3-test', version: '0.0.1' },
    { capabilities: {} },
  )
  await client.connect(transport)
})

afterEach(async () => {
  if (!HAS_BUILD) return
  try {
    await client.close()
  } catch {
    // best-effort
  }
  try {
    await transport.close()
  } catch {
    // best-effort
  }
  try {
    const uds = new UdsClient(join(tmpHome, 'cnkd.sock'))
    await uds.call('shutdown', {}).catch(() => {})
    await uds.close()
  } catch {
    // best-effort
  }
  await new Promise((r) => setTimeout(r, 100))
  rmSync(tmpHome, { recursive: true, force: true })
})

async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await client.callTool({ name, arguments: args })
  const block = (res.content as Array<{ type: string; text: string }>)[0]
  expect(block.type).toBe('text')
  return JSON.parse(block.text) as unknown
}

describeIfBuilt('tier-3 stdio MCP transport', () => {
  it('lists 8 tools (dispatch / tail / cancel + event-protocol surface) with declared schemas', async () => {
    const r = await client.listTools()
    const names = r.tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'cancel',
      'dispatch',
      'list_subscriptions',
      'rotate_signing_key',
      'sub_ping',
      'subscribe',
      'tail',
      'unsubscribe',
    ])

    const dispatchDef = r.tools.find((t) => t.name === 'dispatch')!
    expect(dispatchDef.inputSchema.required).toContain('intent')
    expect(dispatchDef.inputSchema.required).toContain('agent')
    expect(dispatchDef.inputSchema.required).toContain('notify')
    const dispatchProps = dispatchDef.inputSchema.properties as Record<
      string,
      { enum?: readonly string[] }
    >
    expect(dispatchProps.agent.enum).toContain('mock')
    expect(dispatchProps.agent.enum).toContain('claude-code')
    expect(dispatchProps.agent.enum).toContain('codex')
  })

  it('dispatch + tail end-to-end against the mock adapter through the real MCP transport', async () => {
    const dispatchOut = (await callTool('dispatch', {
      intent: 'tier3 smoke',
      agent: 'mock',
      notify: [{ kind: 'file', path: `/tmp/cnk-tier3-${Date.now()}.json` }],
    })) as { subagentId: string }
    expect(dispatchOut.subagentId).toMatch(/^[0-9a-f-]{36}$/)

    // Poll tail until terminal (mock has no delay so 1-2 polls suffice).
    let cursor = 0
    let terminalReached = false
    const collected: Array<{ event: { type: string } }> = []
    for (let i = 0; i < 20 && !terminalReached; i++) {
      const r = (await callTool('tail', {
        subagentId: dispatchOut.subagentId,
        since: cursor,
      })) as {
        events: Array<{ id: number; event: { type: string } }>
        nextCursor: number
        terminalReached: boolean
      }
      collected.push(...r.events)
      cursor = r.nextCursor
      terminalReached = r.terminalReached
      if (!terminalReached) await new Promise((r) => setTimeout(r, 25))
    }
    expect(terminalReached).toBe(true)

    const types = collected.map((e) => e.event.type)
    expect(types[0]).toBe('subagent_started')
    expect(types).toContain('done')
  })

  it('cancel on an unknown but well-formed subagentId surfaces ok=false through the transport', async () => {
    const r = (await callTool('cancel', { subagentId: UNKNOWN_SUBAGENT_ID })) as {
      ok: boolean
      alreadyTerminal?: boolean
    }
    expect(r.ok).toBe(false)
    expect(r.alreadyTerminal).toBe(true)
  })

  it('dispatch with empty intent returns a JSON-encoded error (isError=true)', async () => {
    const res = await client.callTool({
      name: 'dispatch',
      arguments: { intent: '', agent: 'mock', notify: [{ kind: 'file', path: '/tmp/x.json' }] },
    })
    expect(res.isError).toBe(true)
    const block = (res.content as Array<{ type: string; text: string }>)[0]
    const parsed = JSON.parse(block.text) as { error: string }
    expect(parsed.error).toMatch(/intent/i)
  })

  it('dispatch with unsupported agent returns a JSON-encoded error', async () => {
    const res = await client.callTool({
      name: 'dispatch',
      arguments: { intent: 'x', agent: 'unsupported', notify: [{ kind: 'file', path: '/tmp/x.json' }] },
    })
    expect(res.isError).toBe(true)
  })

  it('dispatch without notify returns isError:true with notify[] required message', async () => {
    const res = await client.callTool({
      name: 'dispatch',
      arguments: { intent: 'x', agent: 'mock' },
    })
    expect(res.isError).toBe(true)
    const block = (res.content as Array<{ type: string; text: string }>)[0]
    const parsed = JSON.parse(block.text) as { error: string }
    expect(parsed.error).toMatch(/notify\[\] required/)
  })
})
