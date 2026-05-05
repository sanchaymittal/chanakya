#!/usr/bin/env node
import { listAgents, AgentName} from '../agents/catalog'
import { Command } from 'commander'
import { runCommand, resumeCommand } from './commands/run'
import { threadsCommand } from './commands/threads'
import { statusCommand } from './commands/status'
import { replayCommand } from './commands/replay'
import { runStreamCommand } from './commands/run-stream'
import { serveCommand } from './commands/serve'
import { runParallelCommand } from './commands/run-parallel'
import { tokensCommand } from './commands/tokens'
import { qualityCommand } from './commands/quality'
import { usageCommand } from './commands/usage'
import { listModelsCommand } from './commands/list-models'
import { agentCommand } from './commands/agent'
import { observeCommand } from './commands/observe'
import { registerBench } from './commands/bench'
import { registerSelect } from './commands/select'
import { registerDecisions } from './commands/decisions'
import { registerCache } from './commands/cache'
import { registerAnalysis } from './commands/analysis'
import { spawnAgentCommand } from './commands/spawn-agent'
import { SDK_ONLY_ADAPTERS } from '../agents/adapters'
import { preflight } from './preflight'
import { parseEnum } from './parse-enum'
import type { Effort, IntentCategory, PublishMode } from '../types/task'
import { getVersion } from '../util/version'

const VALID_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly Effort[]
const VALID_CATEGORIES = ['coding', 'reasoning', 'reviewing', 'text', 'image'] as const satisfies readonly IntentCategory[]

function parseFiniteFloat(name: string) {
  return (val: string) => {
    const n = parseFloat(val)
    if (!Number.isFinite(n)) {
      console.error(`Error: Invalid ${name} "${val}". Must be a finite number.`)
      process.exit(1)
    }
    return n
  }
}

const program = new Command()

program
  .name('chanakya')
  .description('Managed agent orchestration framework')
  .version(getVersion())

registerBench(program)
registerSelect(program)
registerDecisions(program)
registerCache(program)
registerAnalysis(program)

program
  .command('run <intent>')
  .description('Execute a run for the given intent')
  .option('--skip-review', 'Skip the review phase', false)
  .option('--agent <type>', "Agent to use (see 'chanakya list' for options, default: auto)")
  .option('--model <name>', 'Model override for the selected agent')
  .option('--effort <tier>', 'Effort tier: low|medium|high|xhigh|max — biases the effort scorer toward cheaper or stronger models', parseEnum(VALID_EFFORTS, '--effort'))
  .option('--intent-category <cat>', 'Bench category: coding|reasoning|reviewing|text|image', parseEnum(VALID_CATEGORIES, '--intent-category'))
  .option('--max-input-price <n>', 'Reject models above this $/M input tokens', parseFiniteFloat('--max-input-price'))
  .option('--max-output-price <n>', 'Reject models above this $/M output tokens', parseFiniteFloat('--max-output-price'))
  .option('-q, --quiet', 'suppress live event tail (default: off when stdout is TTY)')
  .option('--publish-mode <mode>', 'Publish mode: "pr" (default for coding intents — commits + opens PR) or "none" (skip commit/push/PR — useful for validation runs).')
  .option('--tool-call-timeout <seconds>', 'Per-tool-call timeout in seconds. If a tool_call has no matching tool_result within this window the run is aborted with reason "tool call exceeded timeout". Default: 60.', parseFiniteFloat('--tool-call-timeout'))
  .option('--tool-call-timeout-overrides <json>', 'Per-tool timeout overrides as a JSON map (tool-name → seconds). E.g. \'{"Bash":300,"WebSearch":120}\'. Overrides the default for matching tool names; unmapped tools use the default.')
  .action(async (intent: string, opts: {
    skipReview: boolean
    agent?: AgentName | 'auto'
    model?: string
    effort?: Effort
    intentCategory?: IntentCategory
    maxInputPrice?: number
    maxOutputPrice?: number
    quiet?: boolean
    publishMode?: 'pr' | 'none'
    toolCallTimeout?: number
    toolCallTimeoutOverrides?: string
  }) => {
    await preflight()
    if (intent === 'resume') {
      console.error('Error: "chanakya run resume" requires a run-id. Use "chanakya resume <run-id>"')
      process.exit(1)
    }
    const validAgents = listAgents();
    // SDK tier accepts adapter-only names (e.g. 'codex' has an SDK adapter but
    // no CLI binary, so it is not in AGENT_CATALOG).
    const allowed = [...validAgents, ...SDK_ONLY_ADAPTERS]
    if (opts.agent && opts.agent !== 'auto' && !allowed.includes(opts.agent as AgentName)) {
      console.error(`Error: Invalid agent type "${opts.agent}". Must be one of: ${[...allowed, 'auto'].join(', ')}`);
      process.exit(1);
    }
    const agent = opts.agent as AgentName | 'auto' | undefined
    const constraints =
      opts.maxInputPrice !== undefined || opts.maxOutputPrice !== undefined
        ? { maxInputPricePerM: opts.maxInputPrice, maxOutputPricePerM: opts.maxOutputPrice }
        : undefined
    // Per-tool-call timeout — propagated via process.env so the dispatch loop reads
    // it through the env fallback path (CHANAKYA_TOOL_CALL_TIMEOUT_MS). The `chanakya
    // run` path flows through orchestrator → run-coordinator → dispatchOneTask, so
    // threading the field through that chain would require touching multiple files.
    // This is safe for the single-shot CLI process; programmatic multi-dispatch callers
    // should use DispatchOneTaskInput.toolCallTimeoutMs directly to avoid the
    // process-global mutation trap.
    // TODO(#356): thread toolCallTimeoutMs and toolCallTimeoutOverrides through the
    // orchestrator chain so the field path is used end-to-end instead of process.env.
    if (opts.toolCallTimeout !== undefined) {
      if (opts.toolCallTimeout <= 0) {
        console.error('Error: --tool-call-timeout must be > 0')
        process.exit(1)
      }
      process.env.CHANAKYA_TOOL_CALL_TIMEOUT_MS = String(Math.round(opts.toolCallTimeout * 1000))
    }
    // Per-tool override map — propagated via process.env for the same reason.
    // Programmatic callers use DispatchOneTaskInput.toolCallTimeoutOverrides.
    if (opts.toolCallTimeoutOverrides !== undefined) {
      let parsed: unknown
      try {
        parsed = JSON.parse(opts.toolCallTimeoutOverrides)
      } catch {
        console.error(`Error: --tool-call-timeout-overrides must be a valid JSON object (e.g. '{"Bash":300}')`)
        process.exit(1)
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        console.error(`Error: --tool-call-timeout-overrides must be a valid JSON object (e.g. '{"Bash":300}')`)
        process.exit(1)
      }
      // Per-value validation: each value must be a finite positive number.
      // String values ("300") and negative or zero values silently fall back
      // to the base default in dispatch-one-task, making bugs invisible to
      // the operator. Reject them here with a clear message naming the offending
      // key and value so the operator can fix the flag immediately.
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
          console.error(`Error: --tool-call-timeout-overrides: invalid value for "${key}": ${JSON.stringify(val)} (must be a positive number)`)
          process.exit(1)
        }
      }
      process.env.CHANAKYA_TOOL_CALL_TIMEOUT_OVERRIDES = opts.toolCallTimeoutOverrides
    }
    await runCommand(intent, {
      skipReview: opts.skipReview,
      agent,
      model: opts.model,
      effort: opts.effort,
      intentCategory: opts.intentCategory,
      constraints,
      quiet: opts.quiet,
      publishMode: opts.publishMode,
    })
  })

program
  .command('resume <run-id>')
  .description('Resume a failed or interrupted run')
  .option('--skip-review', 'Skip the review phase', false)
  .action(async (runId: string, opts: { skipReview: boolean }) => {
    await preflight()
    await resumeCommand(runId, { skipReview: opts.skipReview })
  })

program
  .command('status [run-id]')
  .description('Show status of all runs or a specific run')
  .action((runId?: string) => {
    statusCommand(runId)
  })

program
  .command('threads <run-id>')
  .description('Show threads for a run')
  .action((runId: string) => {
    threadsCommand(runId)
  })

program
  .command('replay <run-id>')
  .description('Replay the event log for a run')
  .option('--json', 'Output raw JSON per line (machine-readable)', false)
  .option('--expand-results', 'Expand all tool_result payloads', false)
  .option('--expand <tools>', 'Expand specific tools (comma-separated, e.g. read_file,write_file)')
  .action(async (runId: string, opts: { json: boolean; expandResults: boolean; expand?: string }) => {
    await preflight()
    const expand = opts.json ? undefined
      : opts.expandResults ? true
      : opts.expand ? opts.expand.split(',').map(s => s.trim()).filter(Boolean)
      : undefined
    replayCommand(runId, { json: opts.json, expand })
  })

program
  .command('run-stream <run-id>')
  .description('Stream events for a run (use --follow to tail live)')
  .option('--json', 'Output raw JSON per line (machine-readable)', false)
  .option('--expand-results', 'Expand all tool_result payloads', false)
  .option('--expand <tools>', 'Expand specific tools (comma-separated, e.g. read_file,write_file)')
  .option('--follow', 'Tail the event stream until run completes', false)
  .action(async (runId: string, opts: { json: boolean; expandResults: boolean; expand?: string; follow: boolean }) => {
    await preflight()
    const expand = opts.json ? undefined
      : opts.expandResults ? true
      : opts.expand ? opts.expand.split(',').map(s => s.trim()).filter(Boolean)
      : undefined
    await runStreamCommand(runId, { json: opts.json, expand, follow: opts.follow })
  })

program
  .command("serve")
  .description("Start chanakya as an MCP server")
  .option("--stdio", "Use stdio transport (for MCP clients like Claude Code)")
  .action(async (opts: { stdio?: boolean }) => {
    await serveCommand(opts)
  })

program
  .command('run-parallel [intents...]')
  .description('Spawn multiple agents in parallel, one per intent')
  .option('--agent <type>', 'Agent type: gemini, antigravity, opencode, claude-code, auto (default: auto)', 'auto')
  .action(async (intents: string[], opts: { agent?: string }) => {
    await preflight()
    await runParallelCommand(intents, opts)
  })

program
  .command('tokens <run-id>')
  .description('Show detailed token usage breakdown for a run')
  .action((runId: string) => {
    tokensCommand(runId)
  })

program
  .command('quality <run-id>')
  .description('Print derived quality metrics for a run (JSON)')
  .action((runId: string) => {
    qualityCommand(runId)
  })

program.addCommand(usageCommand())
program.addCommand(agentCommand())

program
  .command('observe')
  .description('Tail events.jsonl files and ship to Phoenix as OTel spans')
  .option('--endpoint <url>', 'OTLP HTTP endpoint', process.env.PHOENIX_OTLP_ENDPOINT)
  .option('--events-dir <path>', 'Directory containing *.jsonl run event files')
  .option('--since <runId>', 'Resume from a specific runId (skip older files by mtime)')
  .option('--quiet', 'Suppress progress logging to stderr', false)
  .option('--notify', 'Emit cascade transition alerts to stdout (also CHANAKYA_OBSERVE_NOTIFY=true)', false)
  .action(async (opts: { endpoint?: string; eventsDir?: string; since?: string; quiet?: boolean; notify?: boolean }) => {
    await observeCommand(opts)
  })

program
  .command('list')
  .description('List available models filtered by intent and effort tier')
  .option('--intent <type>', 'Filter by intent: coding, reasoning, reviewing, text, image')
  .option('--effort <tier>', 'Filter by effort tier: low, medium, high, xhigh, max')
  .option('--json', 'Output as JSON (for harness use)', false)
  .action(async (opts: { intent?: string; effort?: string; json: boolean }) => {
    await listModelsCommand(opts)
  })

program
  .command('spawn-agent <name> <prompt>')
  .description('Spawn a named sub-agent with a prompt (optionally loaded from a template)')
  .option('--system <text>', 'Raw system prompt — skips template lookup')
  .option('--model <name>', 'Exact model ID override (no aliases in v1)')
  .option('--agent <name>', 'Backend agent (default: claude-code)')
  .option('--type <category>', 'Intent category: coding|reasoning|reviewing|text|image (default: coding)', parseEnum(VALID_CATEGORIES, '--type'))
  .option('--publish-mode <mode>', 'Publish mode: pr|none (default: pr; reviewing → none)', parseEnum(['pr', 'none'] as const satisfies readonly PublishMode[], '--publish-mode'))
  .option('--tool-call-timeout <seconds>', 'Per-tool-call timeout in seconds (default: 60).', parseFiniteFloat('--tool-call-timeout'))
  .option('--tool-call-timeout-overrides <json>', 'Per-tool timeout overrides as a JSON map (tool-name → seconds). E.g. \'{"Bash":300,"WebSearch":120}\'.')
  .option('--json', 'Machine-readable JSON output', false)
  .action(async (name: string, prompt: string, opts: {
    system?: string
    model?: string
    agent?: string
    type?: IntentCategory
    publishMode?: PublishMode
    toolCallTimeout?: number
    toolCallTimeoutOverrides?: string
    json: boolean
  }) => {
    await preflight()
    if (opts.agent) {
      const allowedSpawn = [...listAgents(), ...SDK_ONLY_ADAPTERS]
      if (!allowedSpawn.includes(opts.agent as AgentName)) {
        console.error(`Error: Invalid agent type "${opts.agent}". Must be one of: ${allowedSpawn.join(', ')}`)
        process.exit(1)
      }
    }
    if (opts.toolCallTimeout !== undefined && opts.toolCallTimeout <= 0) {
      console.error('Error: --tool-call-timeout must be > 0')
      process.exit(1)
    }
    let toolCallTimeoutOverrides: Record<string, number> | undefined
    if (opts.toolCallTimeoutOverrides !== undefined) {
      try {
        const parsed = JSON.parse(opts.toolCallTimeoutOverrides)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('must be a JSON object')
        }
        toolCallTimeoutOverrides = parsed as Record<string, number>
      } catch (e) {
        console.error(`Error: --tool-call-timeout-overrides must be a valid JSON object (e.g. '{"Bash":300}')`)
        process.exit(1)
      }
    }
    await spawnAgentCommand(name, prompt, {
      system: opts.system,
      model: opts.model,
      agent: opts.agent,
      type: opts.type,
      publishMode: opts.publishMode,
      // spawn-agent calls dispatchOneTask directly, so we can pass fields
      // on the input object instead of mutating process.env — programmatic callers
      // benefit from per-dispatch isolation.
      toolCallTimeoutMs: opts.toolCallTimeout !== undefined
        ? Math.round(opts.toolCallTimeout * 1000)
        : undefined,
      toolCallTimeoutOverrides,
      json: opts.json,
    })
  })

program.parseAsync(process.argv).catch((err: Error) => {
  console.error(err.message)
  process.exit(1)
})
