#!/usr/bin/env node
/**
 * cnk CLI. Subcommands:
 *   - `serve` — starts the stdio MCP server
 *   - `usage --runId <id>` — compute cost telemetry for a run
 */

import { startServer } from './stdio-server.js'
import { computeUsage, formatHumanReadable, formatJson } from './usage.js'

const cmd = process.argv[2]

if (cmd === 'serve') {
  startServer().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`cnk serve failed: ${msg}`)
    process.exit(1)
  })
} else if (cmd === 'usage') {
  try {
    const runIdIndex = process.argv.indexOf('--runId')
    const jsonIndex = process.argv.indexOf('--json')

    if (runIdIndex === -1 || !process.argv[runIdIndex + 1]) {
      console.error('usage: cnk usage --runId <subagentId> [--json]')
      process.exit(1)
    }

    const subagentId = process.argv[runIdIndex + 1]
    const asJson = jsonIndex !== -1

    const result = computeUsage(subagentId)
    console.log(asJson ? formatJson(result) : formatHumanReadable(result))
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`cnk usage failed: ${msg}`)
    process.exit(1)
  }
} else {
  console.error('usage: cnk serve | cnk usage --runId <subagentId> [--json]')
  process.exit(1)
}
