import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

export interface InstallOpts {
  harness: 'claude-code' | 'codex' | 'opencode' | 'gemini'
  homeDir?: string
  chanakyaDist?: string
}

export async function installHarness(opts: InstallOpts): Promise<{ written: string; mcpName: string }> {
  if (opts.harness !== 'claude-code') {
    throw new Error(`unsupported harness: ${opts.harness} (only 'claude-code' supported in v1)`)
  }
  const homeDir = opts.homeDir ?? process.env.HOME ?? ''
  if (!homeDir) throw new Error('HOME directory not set; pass homeDir explicitly')
  const chanakyaDist = opts.chanakyaDist ?? defaultDistPath()
  const configPath = join(homeDir, '.claude.json')

  let cfg: Record<string, unknown> = {}
  if (existsSync(configPath)) {
    try {
      cfg = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    } catch {
      throw new Error(`existing ${configPath} is not valid JSON; aborting (avoid clobbering)`)
    }
  }
  const mcpServers = (cfg.mcpServers as Record<string, unknown> | undefined) ?? {}
  mcpServers.chanakya = {
    command: 'node',
    args: [chanakyaDist, 'serve', '--stdio'],
    env: {},
  }
  cfg.mcpServers = mcpServers

  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
  return { written: configPath, mcpName: 'chanakya' }
}

function defaultDistPath(): string {
  return join(__dirname, '../../../dist/cli/index.js')
}

export async function installCommand(opts: { harness?: string }): Promise<void> {
  const harness = (opts.harness ?? 'claude-code') as InstallOpts['harness']
  const result = await installHarness({ harness })
  console.log(`✓ Wrote ${result.written}`)
  console.log(`✓ MCP server registered as: ${result.mcpName}`)
  console.log(``)
  console.log(`Restart your Claude Code session to load the chanakya MCP server.`)
  console.log(`Then call: Agent({ subagent_type: 'chanakya', prompt: '<your task>' })`)
}
