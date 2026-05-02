#!/usr/bin/env node
import { listAgents, AgentName, getDefaultTier } from '../agents/catalog'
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
import { preflight } from './preflight'
import { parseEnum } from './parse-enum'
import type { Effort, IntentCategory } from '../types/task'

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
  .version('1.0.0')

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
  .option('--adapter-tier <tier>', 'Adapter tier: "cli" (subprocess wrap) or "sdk" (in-process via SDK). Default: per-agent via AGENT_CATALOG.defaultTier (gemini/claude-code/opencode/antigravity → sdk; drop-in agents → cli unless overridden in their JSON).')
  .option('--publish-mode <mode>', 'Publish mode: "pr" (default for coding intents — commits + opens PR) or "none" (skip commit/push/PR — useful for validation runs).')
  .action(async (intent: string, opts: {
    skipReview: boolean
    agent?: AgentName | 'auto'
    model?: string
    effort?: Effort
    intentCategory?: IntentCategory
    maxInputPrice?: number
    maxOutputPrice?: number
    quiet?: boolean
    adapterTier?: 'cli' | 'sdk'
    publishMode?: 'pr' | 'none'
  }) => {
    await preflight()
    if (intent === 'resume') {
      console.error('Error: "chanakya run resume" requires a run-id. Use "chanakya resume <run-id>"')
      process.exit(1)
    }
    const validAgents = listAgents();
    // Resolve the effective adapter tier BEFORE the agent-name check so that
    // SDK-only agents (e.g. 'codex') are accepted under the per-agent default.
    const resolvedTier: 'cli' | 'sdk' =
      opts.adapterTier ?? getDefaultTier(opts.agent)
    // SDK tier accepts adapter-only names (e.g. 'codex' has an SDK adapter but
    // no CLI binary, so it is not in AGENT_CATALOG).
    const sdkOnlyAgents = ['codex']
    const allowed = resolvedTier === 'sdk'
      ? [...validAgents, ...sdkOnlyAgents]
      : validAgents
    if (opts.agent && opts.agent !== 'auto' && !allowed.includes(opts.agent as AgentName)) {
      console.error(`Error: Invalid agent type "${opts.agent}". Must be one of: ${[...allowed, 'auto'].join(', ')}`);
      process.exit(1);
    }
    const agent = opts.agent as AgentName | 'auto' | undefined
    const constraints =
      opts.maxInputPrice !== undefined || opts.maxOutputPrice !== undefined
        ? { maxInputPricePerM: opts.maxInputPrice, maxOutputPricePerM: opts.maxOutputPrice }
        : undefined
    await runCommand(intent, {
      skipReview: opts.skipReview,
      agent,
      model: opts.model,
      effort: opts.effort,
      intentCategory: opts.intentCategory,
      constraints,
      quiet: opts.quiet,
      adapterTier: resolvedTier,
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

program.parseAsync(process.argv).catch((err: Error) => {
  console.error(err.message)
  process.exit(1)
})
