#!/usr/bin/env node
import { listAgents, AgentName } from '../agents/catalog'
import { Command } from 'commander'
import { runCommand } from './commands/run'
import { threadsCommand } from './commands/threads'
import { statusCommand } from './commands/status'
import { replayCommand } from './commands/replay'
import { runStreamCommand } from './commands/run-stream'
import { serveCommand } from './commands/serve'
import { runParallelCommand } from './commands/run-parallel'
import { tokensCommand } from './commands/tokens'
import { usageCommand } from './commands/usage'
import { listModelsCommand } from './commands/list-models'
import { agentCommand } from './commands/agent'
import { observeCommand } from './commands/observe'
import { registerBench } from './commands/bench'
import { registerSelect } from './commands/select'
import { registerDecisions } from './commands/decisions'

const program = new Command()

program
  .name('chanakya')
  .description('Managed agent orchestration framework')
  .version('1.0.0')

registerBench(program)
registerSelect(program)
registerDecisions(program)

program
  .command('run <intent>')
  .description('Execute a run for the given intent')
  .option('--skip-review', 'Skip the review phase', false)
  .option('--agent <type>', "Agent to use (see 'chanakya list' for options, default: auto)")
  .option('--model <name>', 'Model override for the selected agent')
  .action(async (intent: string, opts: { skipReview: boolean; agent?: AgentName | 'auto'; model?: string }) => {
    const validAgents = listAgents();
    if (opts.agent && opts.agent !== 'auto' && !validAgents.includes(opts.agent as AgentName)) {
      console.error(`Error: Invalid agent type "${opts.agent}". Must be one of: ${[...validAgents, 'auto'].join(', ')}`);
      process.exit(1);
    }
    if (opts.agent === 'claude-code') { // CI-allow-literal
      console.error('Error: --agent claude-code is currently unsupported. The Claude CLI (claude 2.1.x) fails to initialize chanakya\'s StreamableHTTPServerTransport MCP server: the MCP client is silently marked "failed" and no tool calls fire, so agent_started is the only event emitted before a ~9s exit. See docs/cli.md for details. Use --agent gemini or --agent antigravity.');
      process.exit(1);
    }
    const agent = opts.agent as AgentName | 'auto' | undefined
    await runCommand(intent, { skipReview: opts.skipReview, agent, model: opts.model })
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
  .action((runId: string, opts: { json: boolean; expandResults: boolean; expand?: string }) => {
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
  .option('--agent <type>', 'Agent type: gemini, antigravity, opencode, auto (default: auto). Note: claude-code is currently unsupported.', 'auto')
  .action(async (intents: string[], opts: { agent?: string }) => {
    if (opts.agent === 'claude-code') { // CI-allow-literal
      console.error('Error: --agent claude-code is currently unsupported. See `chanakya run --help` and docs/cli.md for details. Use --agent gemini or --agent antigravity.');
      process.exit(1);
    }
    await runParallelCommand(intents, opts)
  })

program
  .command('tokens <run-id>')
  .description('Show detailed token usage breakdown for a run')
  .action((runId: string) => {
    tokensCommand(runId)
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
  .action(async (opts: { endpoint?: string; eventsDir?: string; since?: string; quiet?: boolean }) => {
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
