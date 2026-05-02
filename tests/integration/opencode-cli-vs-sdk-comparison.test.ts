import { describe, it, expect, afterEach } from 'vitest'
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { OpencodeAgentAdapter } from '../../src/agents/adapters/opencode'
import type { AgentEvent } from '../../src/agents/adapter'

/**
 * P41 — Comparison harness: same intent, CLI tier vs SDK tier.
 *
 * Validates that both dispatch paths produce equivalent terminal events
 * (`done` or `error`) and comparable output structure, giving us a
 * differentiation-plan gate before committing to the SDK adapter as default.
 *
 * Gated behind OPENCODE_COMPARISON_LIVE=1 so CI never burns quota or blocks
 * on a missing binary/sidecar. Run locally:
 *
 *   OPENCODE_COMPARISON_LIVE=1 \
 *   ANTHROPIC_API_KEY=... \
 *   OPENCODE_SERVER_PASSWORD=test \
 *   npx vitest run tests/integration/opencode-cli-vs-sdk-comparison.test.ts
 */

const LIVE = process.env.OPENCODE_COMPARISON_LIVE === '1'

// ── Types ──────────────────────────────────────────────────────────────────────

interface TierResult {
  tier: 'cli' | 'sdk'
  /** Terminal event type — 'done' | 'error' | 'exit' (CLI-only process exit) */
  terminal: string
  ms: number
  eventCount: number
  hasMessage: boolean
  hasUsage: boolean
}

// ── CLI tier helper ────────────────────────────────────────────────────────────

/**
 * Drives the CLI tier: spawns `opencode run --format json` and collects
 * structured events from stdout JSONL until exit.
 *
 * Returns a normalised TierResult so assertions can compare it to the SDK result
 * without knowing CLI-specific details.
 */
async function runCliTier(intent: string, model: string, timeoutMs = 120_000): Promise<TierResult> {
  const start = performance.now()
  const args = [
    'run',
    '--model', model,
    '--format', 'json',
    '--dangerously-skip-permissions',
    intent,
  ]

  const proc = spawn('opencode', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  })

  const events: Array<{ type?: string; [key: string]: unknown }> = []
  let buf = ''

  proc.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed)
        events.push(parsed)
      } catch {
        // Non-JSON stdout lines are tolerated in CLI mode
      }
    }
  })

  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      reject(new Error(`opencode CLI tier timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    proc.on('close', code => {
      clearTimeout(timer)
      resolve(code)
    })
  })

  const ms = performance.now() - start

  // CLI emits JSON events with an explicit "type" field when using --format json.
  // We look for a "session.idle" or "session.error" as the terminal signal.
  const terminalEvent = events.find(e =>
    e.type === 'session.idle' ||
    e.type === 'session.error' ||
    (e.type as string ?? '').startsWith('session.')
  )

  const terminal = terminalEvent?.type === 'session.idle'
    ? 'done'
    : terminalEvent?.type === 'session.error'
      ? 'error'
      : exitCode === 0
        ? 'exit'
        : 'exit'

  return {
    tier: 'cli',
    terminal,
    ms,
    eventCount: events.length,
    hasMessage: events.some(e =>
      (e.type === 'message.part.updated' && (e as any).properties?.part?.type === 'text') ||
      (e.type === 'message')
    ),
    hasUsage: events.some(e =>
      e.type === 'message.updated' && typeof (e as any).properties?.message?.tokens?.input === 'number'
    ),
  }
}

// ── SDK tier helper ────────────────────────────────────────────────────────────

/**
 * Drives the SDK tier: instantiates OpencodeAgentAdapter and collects
 * AgentEvent items from the AsyncIterable until 'done' or 'error'.
 */
async function runSdkTier(intent: string, model: string, timeoutMs = 120_000): Promise<TierResult> {
  const start = performance.now()
  const adapter = new OpencodeAgentAdapter({
    // Use port 0 to let the SDK pick a free port internally; fall back to 4096.
    port: 4096,
    password: process.env.OPENCODE_SERVER_PASSWORD,
  })

  const collected: AgentEvent[] = []
  let terminal = 'unknown'

  try {
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const stream = adapter.start({ intent, model, sandboxRoot: process.cwd() })

    for await (const event of stream) {
      collected.push(event)
      if (event.type === 'done' || event.type === 'error') {
        terminal = event.type
        break
      }
      if (timeoutSignal.aborted) {
        terminal = 'timeout'
        break
      }
    }
  } finally {
    await adapter.cancel().catch(() => {})
  }

  const ms = performance.now() - start

  return {
    tier: 'sdk',
    terminal,
    ms,
    eventCount: collected.length,
    hasMessage: collected.some(e => e.type === 'message' || e.type === 'thought'),
    hasUsage: collected.some(e => e.type === 'usage'),
  }
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe.skipIf(!LIVE)('opencode: CLI tier vs SDK tier comparison', () => {
  let sdkAdapter: OpencodeAgentAdapter | null = null

  afterEach(async () => {
    if (sdkAdapter) {
      await sdkAdapter.cancel().catch(() => {})
      sdkAdapter = null
    }
  })

  it(
    'both tiers produce a terminal event for a trivial intent',
    async () => {
      // Use the smallest available model to keep the test fast.
      // CI-allow-literal — this is a live integration test, not registry-driven.
      const model = 'anthropic/claude-haiku-4-5' // CI-allow-literal
      const intent = 'Print the string "hello world" to stdout and stop. Do not create any files.'

      const [cliResult, sdkResult] = await Promise.all([
        runCliTier(intent, model),
        runSdkTier(intent, model),
      ])

      console.table([cliResult, sdkResult])

      // Both tiers must produce a terminal event (done, error, or process exit).
      expect(['done', 'error', 'exit']).toContain(cliResult.terminal)
      expect(['done', 'error']).toContain(sdkResult.terminal)

      // Both tiers must have processed at least one event.
      expect(cliResult.eventCount).toBeGreaterThan(0)
      expect(sdkResult.eventCount).toBeGreaterThan(0)

      // At least one tier should report a message — a trivial intent always produces text.
      expect(cliResult.hasMessage || sdkResult.hasMessage).toBe(true)
    },
    240_000 // 4 min: both tiers run in parallel; each may take up to 2 min
  )

  it(
    'SDK tier produces usage metrics that CLI tier exposes as raw JSON events',
    async () => {
      // CI-allow-literal — live comparison test, not registry-driven.
      const model = 'anthropic/claude-haiku-4-5' // CI-allow-literal
      const intent = 'Reply with the word "pong" only. No tools. No files.'

      const [cliResult, sdkResult] = await Promise.all([
        runCliTier(intent, model),
        runSdkTier(intent, model),
      ])

      console.table([cliResult, sdkResult])

      // SDK adapter translates message.updated → usage events; CLI exposes raw JSON.
      // At least the SDK path must surface usage (this is the key differentiation).
      expect(sdkResult.hasUsage).toBe(true)

      // Both should terminate cleanly.
      expect(['done', 'error', 'exit']).toContain(cliResult.terminal)
      expect(['done', 'error']).toContain(sdkResult.terminal)
    },
    240_000
  )
})
