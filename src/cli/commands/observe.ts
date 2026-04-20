/**
 * chanakya observe — tail events.jsonl files and ship to Phoenix as OTel spans.
 *
 * Usage:
 *   chanakya observe [--endpoint <url>] [--events-dir <path>] [--since <runId>]
 *
 * Options:
 *   --endpoint   OTLP HTTP endpoint (default: http://localhost:6006/v1/traces)
 *                Also reads PHOENIX_OTLP_ENDPOINT env var.
 *   --events-dir Directory containing *.jsonl run event files
 *                (default: .chanakya/events)
 *   --since      Resume from a specific runId (skip older files by mtime)
 *   --quiet      Suppress progress logging to stderr
 */

import { startTailer, DEFAULT_ENDPOINT } from '../../observability/phoenix'

export async function observeCommand(opts: {
  endpoint?: string
  eventsDir?: string
  since?: string
  quiet?: boolean
}): Promise<void> {
  if (opts.endpoint) {
    process.env.PHOENIX_OTLP_ENDPOINT = opts.endpoint
  }

  const endpoint = process.env.PHOENIX_OTLP_ENDPOINT ?? DEFAULT_ENDPOINT
  process.stderr.write(`[phoenix] shipping events → ${endpoint}\n`)

  const stop = await startTailer({
    eventsDir: opts.eventsDir,
    sinceRunId: opts.since,
    verbose: !opts.quiet,
  })

  process.stderr.write('[phoenix] watching for new runs (Ctrl-C to stop)\n')

  // Flush + exit cleanly on SIGINT
  process.on('SIGINT', async () => {
    process.stderr.write('\n[phoenix] flushing and exiting...\n')
    await stop()
    process.exit(0)
  })
}
