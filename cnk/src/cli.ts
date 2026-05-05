#!/usr/bin/env node
/**
 * cnk CLI. Single subcommand: `serve` — starts the stdio MCP server.
 * Wire into Claude Code (or any MCP host) by adding to mcpServers config:
 *
 *   { "cnk": { "command": "node", "args": ["<cnk>/dist/cli.js", "serve"] } }
 */

import { startServer } from './stdio-server.js'

const cmd = process.argv[2]

if (cmd === 'serve') {
  startServer().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`cnk serve failed: ${msg}`)
    process.exit(1)
  })
} else {
  console.error('usage: cnk serve')
  process.exit(1)
}
