/**
 * Antigravity adapter — wraps @sanchaymittal/antigravity-cli in-process.
 * Auth: AG sidecar auto-discovered from a running Antigravity app. No API key.
 *
 * Uses createRequire() to load CommonJS AG modules from ESM context, which
 * allows property-patching the mutable exports object (await import() returns
 * a frozen Module Namespace). Type declarations live in src/antigravity-cli.d.ts.
 *
 * AG's runAgent does not surface tool_call/tool_result events through its
 * public logger interface (printToolCall writes directly to process.stderr).
 * This adapter emits message + usage + done + error.
 *
 * Usage counts are estimated from char-counts at the _raw.callRawInference
 * boundary because the AG sidecar's GetModelResponse RPC currently returns
 * only {response}, with no usage/tokens/usageMetadata field. See
 * antigravity-usage-patch.ts and the cost-parity spec.
 */

import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { promisify } from 'node:util'
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent } from '../adapter.js'
import {
  installUsagePatch,
  attachAccumulator,
  readAccumulator,
  detachAccumulator,
} from './antigravity-usage-patch.js'
import type { runAgent as RunAgentFn } from '@sanchaymittal/antigravity-cli/src/agent'
import type { resolveModel as ResolveModelFn } from '@sanchaymittal/antigravity-cli/src/models'
import type {
  initMcpServers as InitMcpServersFn,
  shutdownMcpServers as ShutdownMcpServersFn,
} from '@sanchaymittal/antigravity-cli/src/mcp/client'
import type { discoverSidecar as DiscoverSidecarFn } from '@sanchaymittal/antigravity-cli/src/sidecar/discovery'

// AG agent.js hardcodes MAX_TURNS = 50 — duplicated here so the adapter can
// distinguish "real max-turns" (turns >= this) from "answered without
// task_complete" (turns < this) when AG returns done:false. Bump if AG bumps.
const MAX_TURNS_AG = 50

const execFileAsync = promisify(execFile)

// Static model list — includes the local @sanchaymittal/antigravity-cli keys
// plus Antigravity 2.0 model enum values verified from the live sidecar.
const DEFAULT_MODEL_KEY = 'antigravity-gemini-3.5-flash-medium'
const SUPPORTED_MODELS = [
  'antigravity-gemini-3.5-flash-low',
  'antigravity-gemini-3.5-flash-medium',
  'antigravity-gemini-3.5-flash-high',
  'antigravity-gemini-3-flash',
  'antigravity-gemini-3.1-pro-low',
  'antigravity-gemini-3.1-pro-high',
  'antigravity-claude-sonnet-4-6',
  'antigravity-claude-opus-4-6-thinking',
  'antigravity-gpt-oss-120b',
] as const

const ANTIGRAVITY_MODEL_OVERRIDES = {
  'antigravity-gemini-3.5-flash-low': {
    value: 1187,
    name: 'Gemini 3.5 Flash (Low)',
    owned_by: 'google',
    context: 1_048_576,
    output: 65_536,
  },
  'antigravity-gemini-3.5-flash-medium': {
    value: 1020,
    name: 'Gemini 3.5 Flash (Medium)',
    owned_by: 'google',
    context: 1_048_576,
    output: 65_536,
  },
  'antigravity-gemini-3.5-flash-high': {
    value: 1133,
    name: 'Gemini 3.5 Flash (High)',
    owned_by: 'google',
    context: 1_048_576,
    output: 65_536,
  },
  'gemini-3.5-flash': {
    value: 1020,
    name: 'Gemini 3.5 Flash (Medium)',
    owned_by: 'google',
    context: 1_048_576,
    output: 65_536,
    hidden: true,
  },
} as const

type AgMcpData = { tools: unknown[]; clients: Map<string, unknown> }
type AgRawInference = (
  ctx: object,
  messages: unknown[],
  modelEnum: number,
  tools: unknown,
) => Promise<{ content?: unknown; toolCalls?: unknown[] }>
type AgToolDefinition = {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: unknown
  }
}
type AgTool = {
  name: string
  definition: AgToolDefinition
  execute?: (args: Record<string, unknown>) => Promise<string> | string
  isMcp?: boolean
}
type AgMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: unknown
  tool_calls?: unknown[]
  tool_call_id?: string
  name?: string
}
type AgToolCall = {
  id?: string
  name?: string
  arguments?: unknown
  args_parsed?: unknown
  function?: {
    name?: string
    arguments?: unknown
  }
}
type AgLoopResult = { done: boolean; summary?: string; maxTurns?: boolean }
type AgSidecarInfo = {
  extensionServerPort: number
  actualPorts: number[]
  csrfTokens: string[]
  certPath: string | null
  pid: string
}
type AgDiscoveryContext = {
  sidecarInfo?: AgSidecarInfo | null
  sidecarInfoTimestamp?: number
  SIDECAR_CACHE_TTL?: number
  [key: string]: unknown
}
type MakeH2JsonCallFn = (
  port: number,
  csrf: string,
  certPath: string | null,
  method: string,
  body: unknown,
  retries?: number,
  timeoutMs?: number,
) => Promise<unknown>

// createRequire gives back the mutable CJS exports object (Node holds in
// Module._cache), enabling property-patching of callRawInference. Using
// await import() here would return a frozen Module Namespace (TypeError on write).
const requireCjs = createRequire(import.meta.url)

function modelOverrideFor(key: string) {
  return ANTIGRAVITY_MODEL_OVERRIDES[key as keyof typeof ANTIGRAVITY_MODEL_OVERRIDES]
}

export function resolveAntigravityModel(baseResolveModel: typeof ResolveModelFn, requestedModel?: string) {
  const key = requestedModel && requestedModel !== 'antigravity'
    ? requestedModel
    : DEFAULT_MODEL_KEY
  const override = modelOverrideFor(key)
  if (override) return { key, ...override }
  return baseResolveModel(requestedModel ?? key)
}

function parsePsLine(line: string): { user: string; pid: string; commandLine: string } | null {
  const parts = line.trim().split(/\s+/)
  const user = parts[0]
  const pid = parts[1]
  const commandLine = parts.slice(10).join(' ')
  return user && pid && commandLine ? { user, pid, commandLine } : null
}

async function findAntigravity2Process(): Promise<{ pid: string; commandLine: string } | null> {
  const { stdout } = await execFileAsync('/bin/ps', ['aux'], { encoding: 'utf8', timeout: 5000 })
  let currentUser: string | null = null
  try {
    currentUser = userInfo().username
  } catch {
    currentUser = null
  }
  const candidates = stdout
    .split('\n')
    .map(parsePsLine)
    .filter((proc): proc is { user: string; pid: string; commandLine: string } => Boolean(proc))
    .filter((proc) => (
      proc.commandLine.includes('/Antigravity.app/Contents/Resources/bin/language_server') &&
      proc.commandLine.includes('--override_ide_name antigravity') &&
      proc.commandLine.includes('--csrf_token')
    ))
    .sort((a, b) => {
      const aScore = currentUser && a.user === currentUser ? 1 : 0
      const bScore = currentUser && b.user === currentUser ? 1 : 0
      return bScore - aScore
    })
  return candidates[0] ? { pid: candidates[0].pid, commandLine: candidates[0].commandLine } : null
}

async function listeningPortsForPid(pid: string): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync('lsof', ['-iTCP', '-sTCP:LISTEN', '-nP', '-a', '-p', pid], {
      encoding: 'utf8',
      timeout: 5000,
    })
    return [
      ...new Set(stdout
        .split('\n')
        .map((line) => line.match(/(?:127\.0\.0\.1|\*|localhost):(\d+)/)?.[1])
        .filter((port): port is string => Boolean(port))
        .map((port) => Number.parseInt(port, 10))
        .filter((port) => Number.isInteger(port))),
    ]
  } catch {
    return []
  }
}

async function firstHealthyH2Port(
  ports: number[],
  csrf: string,
  makeH2JsonCall: MakeH2JsonCallFn,
): Promise<number | null> {
  for (const port of ports) {
    try {
      await makeH2JsonCall(port, csrf, null, 'GetStatus', {}, 0, 2500)
      return port
    } catch {
      // Antigravity also exposes a plain HTTP listener; skip it.
    }
  }
  return null
}

async function discoverAntigravity2Sidecar(
  ctx: AgDiscoveryContext,
  makeH2JsonCall: MakeH2JsonCallFn,
): Promise<AgSidecarInfo | null> {
  const ttl = ctx.SIDECAR_CACHE_TTL ?? 60_000
  if (ctx.sidecarInfo && Date.now() - (ctx.sidecarInfoTimestamp ?? 0) < ttl) return ctx.sidecarInfo

  let proc: { pid: string; commandLine: string } | null
  try {
    proc = await findAntigravity2Process()
  } catch {
    return null
  }
  if (!proc) return null

  const csrf = proc.commandLine.match(/--csrf_token\s+([a-f0-9-]+)/)?.[1]
  if (!csrf) return null

  const ports = await listeningPortsForPid(proc.pid)
  const h2Port = await firstHealthyH2Port(ports, csrf, makeH2JsonCall)
  if (!h2Port) return null

  const sidecarInfo: AgSidecarInfo = {
    extensionServerPort: h2Port,
    actualPorts: [h2Port],
    csrfTokens: [csrf],
    certPath: null,
    pid: proc.pid,
  }
  ctx.sidecarInfo = sidecarInfo
  ctx.sidecarInfoTimestamp = Date.now()
  return sidecarInfo
}

function buildDiscoverSidecar(
  legacyDiscoverSidecar: typeof DiscoverSidecarFn,
  makeH2JsonCall: MakeH2JsonCallFn,
): typeof DiscoverSidecarFn {
  return async (ctx: Record<string, unknown>) => {
    const ag2 = await discoverAntigravity2Sidecar(ctx as AgDiscoveryContext, makeH2JsonCall)
    if (ag2) return ag2
    return legacyDiscoverSidecar(ctx)
  }
}

async function loadAgModules() {
  const discoveryMod = requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/discovery.js') as {
    discoverSidecar: typeof DiscoverSidecarFn
  }
  const rpcMod = requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/rpc.js') as {
    makeH2JsonCall: MakeH2JsonCallFn
  }
  const discoverSidecar = buildDiscoverSidecar(discoveryMod.discoverSidecar, rpcMod.makeH2JsonCall)
  discoveryMod.discoverSidecar = discoverSidecar

  // Install usage patch on the raw module BEFORE agent.js loads (or uses it).
  // rawMod is the same mutable object agent.js holds via its own require('./sidecar/raw'),
  // so our wrapper is observed at every callRawInference call site inside agent.js.
  const rawMod = requireCjs('@sanchaymittal/antigravity-cli/src/sidecar/raw.js') as {
    callRawInference: AgRawInference
    [key: symbol]: boolean
  }
  installUsagePatch(rawMod)
  const modelMod = requireCjs('@sanchaymittal/antigravity-cli/src/models.js') as {
    resolveModel: typeof ResolveModelFn
  }
  const dispatchMod = requireCjs('@sanchaymittal/antigravity-cli/src/tools/dispatch.js') as {
    buildAllTools: (mcpData: AgMcpData) => AgTool[]
    executeTool: (allTools: AgTool[], clients: Map<string, unknown>, toolCall: AgToolCall) => Promise<string>
  }
  return {
    resolveModel:       (model?: string) => resolveAntigravityModel(modelMod.resolveModel, model),
    runAgent:           requireCjs('@sanchaymittal/antigravity-cli/src/agent.js').runAgent as typeof RunAgentFn,
    initMcpServers:     requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').initMcpServers as typeof InitMcpServersFn,
    shutdownMcpServers: requireCjs('@sanchaymittal/antigravity-cli/src/mcp/client.js').shutdownMcpServers as typeof ShutdownMcpServersFn,
    discoverSidecar,
    callRawInference:   rawMod.callRawInference,
    buildAllTools:      dispatchMod.buildAllTools,
    executeTool:        dispatchMod.executeTool,
  }
}

/**
 * Char-to-token ratio lookup by model family prefix.
 * Source: Anthropic/Google/OpenAI published rule-of-thumb averages.
 * Documented as estimates via serviceTier: 'antigravity-estimate'.
 */
function ratioFor(modelKey: string): number {
  if (modelKey.includes('claude')) return 3.5
  if (modelKey.includes('gemini')) return 4.0
  if (modelKey.includes('gpt-oss')) return 4.0
  return 4.0 // default for unknown model families
}

export const CNK_AG_AGENT_PROMPT = `You are a cnk worker dispatched to complete one specific task in an isolated workspace.

Use read_file, run_bash, and write_file to inspect and change the repository. If the task explicitly names a skill, call load_skill with that exact name and follow the returned instructions.

When the task is complete, call task_complete with a concise summary. Do not write to ~/.cnk/ paths.`

export function buildAntigravityWorkerPrompt(cwd: string, hasSkills: boolean): string {
  const skillLine = hasSkills
    ? 'The load_skill tool is available for adapter-provided skills; load only the skill the task asks for.'
    : 'No adapter-provided skills were attached to this dispatch.'
  return `${CNK_AG_AGENT_PROMPT}\n\nWorking directory: ${cwd}\n${skillLine}`
}

function hasCnkLoopModules(
  ag: Awaited<ReturnType<typeof loadAgModules>>,
): ag is Awaited<ReturnType<typeof loadAgModules>> & {
  callRawInference: AgRawInference
  buildAllTools: (mcpData: AgMcpData) => AgTool[]
  executeTool: (allTools: AgTool[], clients: Map<string, unknown>, toolCall: AgToolCall) => Promise<string>
} {
  return (
    typeof ag.callRawInference === 'function' &&
    typeof ag.buildAllTools === 'function' &&
    typeof ag.executeTool === 'function'
  )
}

const TASK_COMPLETE_TOOL: AgTool = {
  name: 'task_complete',
  definition: {
    type: 'function',
    function: {
      name: 'task_complete',
      description: 'Finish the cnk task and provide a concise summary.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Concise summary of completed work or findings.' },
        },
        required: ['summary'],
      },
    },
  },
  execute: async ({ summary }) => String(summary ?? ''),
}

function buildLoadSkillTool(args: AgentAdapterStartArgs): AgTool | null {
  const manifest = args.skillManifest ?? []
  if (manifest.length === 0) return null
  return {
    name: 'load_skill',
    definition: {
      type: 'function',
      function: {
        name: 'load_skill',
        description: 'Load one adapter-provided CNK skill by exact name. Use only when the task asks for a named skill.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact skill name from the task brief.' },
          },
          required: ['name'],
        },
      },
    },
    execute: async ({ name }) => {
      const skillName = typeof name === 'string' ? name : ''
      const entry = manifest.find((skill) => skill.name === skillName)
      if (!entry) return `Error: skill not found: ${skillName}`
      const skillPath = entry.path
      if (!skillPath) return `Error: skill has no loadable path: ${skillName}`
      try {
        return readFileSync(skillPath, 'utf8')
      } catch (err: unknown) {
        return `Error loading skill ${skillName}: ${err instanceof Error ? err.message : String(err)}`
      }
    },
  }
}

function toolCallName(call: AgToolCall): string {
  return call.name ?? call.function?.name ?? ''
}

function toolCallId(call: AgToolCall, index: number): string {
  return call.id ?? `call_${index}`
}

function parseToolArgs(call: AgToolCall): Record<string, unknown> {
  const raw = call.arguments ?? call.function?.arguments ?? call.args_parsed ?? {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
    } catch {
      return {}
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {}
}

function normalizeToolCall(call: unknown): AgToolCall {
  if (!call || typeof call !== 'object') return {}
  return call as AgToolCall
}

async function runAntigravityCnkLoop(
  ag: {
    callRawInference: AgRawInference
    buildAllTools: (mcpData: AgMcpData) => AgTool[]
    executeTool: (allTools: AgTool[], clients: Map<string, unknown>, toolCall: AgToolCall) => Promise<string>
  },
  ctx: object,
  args: AgentAdapterStartArgs,
  modelEnum: number,
  mcpData: AgMcpData,
  opts: {
    signal: AbortSignal
    onMessage: (text: string) => void
    onToolCall: (name: string, callArgs: Record<string, unknown>, callId: string) => void
    onToolResult: (callId: string, result: unknown) => void
  },
): Promise<AgLoopResult> {
  const baseTools = ag.buildAllTools({ tools: [], clients: mcpData.clients })
  const loadSkillTool = buildLoadSkillTool(args)
  const allTools = loadSkillTool
    ? [...baseTools, loadSkillTool, TASK_COMPLETE_TOOL]
    : [...baseTools, TASK_COMPLETE_TOOL]
  const toolDefs = allTools.map((tool) => tool.definition)
  const messages: AgMessage[] = [
    {
      role: 'system',
      content: buildAntigravityWorkerPrompt(args.cwd, Boolean(loadSkillTool)),
    },
    { role: 'user', content: args.intent },
  ]
  let lastMessage = ''

  for (let turn = 0; turn < MAX_TURNS_AG; turn++) {
    if (opts.signal.aborted) throw new Error('cancelled')
    const result = await ag.callRawInference(ctx, messages, modelEnum, toolDefs)
    if (opts.signal.aborted) throw new Error('cancelled')

    const content = typeof result.content === 'string' ? result.content.trim() : ''
    if (content) {
      lastMessage = content
      opts.onMessage(content)
    }

    const rawCalls = Array.isArray(result.toolCalls) ? result.toolCalls : []
    if (rawCalls.length === 0) {
      return { done: false, summary: lastMessage }
    }

    messages.push({
      role: 'assistant',
      content,
      tool_calls: rawCalls,
    })

    for (let index = 0; index < rawCalls.length; index++) {
      const call = normalizeToolCall(rawCalls[index])
      const name = toolCallName(call)
      const callId = toolCallId(call, index)
      const callArgs = parseToolArgs(call)
      opts.onToolCall(name, callArgs, callId)

      if (name === 'task_complete') {
        const summary = typeof callArgs.summary === 'string' && callArgs.summary.trim()
          ? callArgs.summary.trim()
          : lastMessage
        opts.onToolResult(callId, summary)
        return { done: true, summary }
      }

      const observation = await ag.executeTool(allTools, mcpData.clients, call)
      opts.onToolResult(callId, observation)
      messages.push({
        role: 'tool',
        tool_call_id: callId,
        name,
        content: observation,
      })
    }
  }

  return { done: false, summary: 'max turns reached', maxTurns: true }
}

export class AntigravityAgentAdapter implements AgentAdapter {
  readonly name = 'antigravity' as const

  private readonly _activeControllers = new Set<AbortController>()

  /**
   * Injection seam for tests. If set, replaces the real loadAgModules() call.
   * Tests assign a fake AG module factory here; production leaves this null.
   */
  _loadAgModules: (() => Promise<Awaited<ReturnType<typeof loadAgModules>>>) | null = null

  supportedModels(): readonly string[] {
    return SUPPORTED_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    const ac = new AbortController()
    this._activeControllers.add(ac)
    // fix-list antigravity.ts:66 (YELLOW): anonymous handler was never removed.
    // If caller's signal aborted after done/error, the stale listener would fire
    // ac.abort() on an already-finished controller — leaking intent across runs
    // and triggering spurious abort logs. Name the handler so finally can remove it.
    const onAbort = () => ac.abort()
    // B2: parity with claude/opencode — pre-check already-aborted signal so a
    // pre-cancelled caller surfaces as `cancelled` immediately rather than
    // racing first SDK call. Listener installed for post-start aborts; the
    // finally{} block below removes it via the named handler.
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', onAbort, { once: true })
    }

    yield { type: 'agent_init_started' }

    // Load AG modules — createRequire gives mutable CJS exports for patching.
    let ag: Awaited<ReturnType<typeof loadAgModules>>
    try {
      ag = await (this._loadAgModules ? this._loadAgModules() : loadAgModules())
    } catch (err: unknown) {
      yield {
        type: 'agent_init_failed',
        reason: `Failed to load @sanchaymittal/antigravity-cli: ${err instanceof Error ? err.message : String(err)}`,
      }
      return
    }

    let mcpData: AgMcpData | null = null

    // Fresh context shell — sidecarInfo=undefined triggers discovery probe.
    const ctx: Record<string, unknown> = {
      sidecarInfo: undefined,
      sidecarInfoTimestamp: 0,
      SIDECAR_CACHE_TTL: 60_000,
    }

    // Attach per-dispatch accumulator keyed by ctx (unique per start() call).
    // Placed before discoverSidecar so any init failure → turns===0 → no usage event.
    attachAccumulator(ctx)
    // runStartMs is set just before the runAgent promise so durationMs reflects
    // inference wall time only, excluding sidecar discovery + MCP init.
    let runStartMs = 0

    const modelKey = args.model ?? DEFAULT_MODEL_KEY
    let resolved: { value: number } | undefined
    let useCnkLoop = false
    try {
      const sidecar = await ag.discoverSidecar(ctx)
      if (sidecar === null) {
        throw new Error('Antigravity sidecar not discovered. Start the Antigravity app/sidecar, then retry cnk.')
      }
      useCnkLoop = hasCnkLoopModules(ag)
      // CNK's optimized AG loop intentionally avoids unconditional MCP fan-in.
      // The stock AG runner serializes every MCP tool definition into every raw
      // prompt turn; for subagent work we keep the prompt to builtins +
      // task_complete + optional load_skill.
      mcpData = useCnkLoop
        ? { tools: [], clients: new Map() }
        : await ag.initMcpServers({ cwd: args.cwd })
      // fix-list antigravity.ts:103 (HIGH, seen 6×) + :134 (HIGH, seen 2×):
      // resolveModel was called OUTSIDE this try block. If it threw (unknown
      // model key, malformed registry, missing `value`) after initMcpServers
      // had already opened MCP server connections, the generator returned
      // without entering the finally block at L199 — leaking MCP clients
      // for the lifetime of the host process. Move it in here AND validate
      // the return shape so a malformed catalog cannot reach `.value`.
      const r = ag.resolveModel(modelKey) as unknown
      if (
        !r ||
        typeof r !== 'object' ||
        !('value' in r) ||
        typeof (r as { value: unknown }).value !== 'number'
      ) {
        throw new Error(`resolveModel returned invalid shape for "${modelKey}"`)
      }
      resolved = r as { value: number }
    } catch (err: unknown) {
      // Tear down anything initMcpServers opened before the throw.
      if (mcpData) await ag.shutdownMcpServers(mcpData.clients).catch(() => {})
      yield {
        type: 'agent_init_failed',
        reason: err instanceof Error ? err.message : String(err),
      }
      return
    }

    yield { type: 'agent_init_ok' }

    // Event bridge: runAgent fires sync logger callbacks → async generator yields.
    //
    // JS single-thread guarantee: between the `pending.length > 0` drain-empty
    // check and the `waitForEvent()` Promise constructor, no other code runs —
    // so there is no race between push() and the notify assignment.
    const pending: AgentEvent[] = []
    let notify: (() => void) | null = null
    let terminated = false
    // Capture the model's last message so the terminal `done` envelope can
    // carry it as summary. AG's runAgent returns done:false whenever
    // task_complete wasn't called (agent.js:60-62 — model answers without
    // tool call → break → return done:false). Mis-labeling every such case
    // "max turns reached" hides the actual answer; real max-turns =
    // acc.turns >= MAX_TURNS_AG (50, hardcoded in AG agent.js:7).
    let lastMessage = ''

    function push(e: AgentEvent): void {
      if (terminated) return
      if (e.type === 'message' && typeof e.text === 'string' && e.text) {
        lastMessage = e.text
      }
      pending.push(e)
      const n = notify
      notify = null
      n?.()
    }

    function waitForEvent(): Promise<void> {
      // Re-check inside the factory to handle events that arrived between
      // the drain loop emptying and this call.
      if (pending.length > 0 || terminated) return Promise.resolve()
      return new Promise<void>(res => { notify = res })
    }

    // Emit a session-level usage event before the terminal done/error.
    // All ops are synchronous (memory reads + Math.round) — no race risk.
    // usageEmitted flag guards against double-push if .then synchronously
    // throws and execution falls through to .catch.
    let usageEmitted = false
    function pushUsageEvent(): void {
      if (usageEmitted) return
      const acc = readAccumulator(ctx)
      if (!acc || acc.turns === 0) return // init failed before any inference
      usageEmitted = true
      const ratio = ratioFor(modelKey)
      push({
        type: 'usage',
        inputTokens:              Math.round(acc.inputChars / ratio),
        outputTokens:             Math.round(acc.outputChars / ratio),
        cachedTokens:             0,
        cacheCreationInputTokens: 0,
        ephemeral5mInputTokens:   0,
        ephemeral1hInputTokens:   0,
        reasoningOutputTokens:    0,
        model:                    modelKey,
        serviceTier:              'antigravity-estimate',
        sessionLevel:             true,
        numTurns:                 acc.turns,
        durationMs:               Date.now() - runStartMs,
        costUsd:                  0,
      })
    }

    runStartMs = Date.now()
    const runPromise: Promise<AgLoopResult> =
      useCnkLoop && hasCnkLoopModules(ag)
        ? runAntigravityCnkLoop(
          ag,
          ctx,
          args,
          resolved.value,
          mcpData,
          {
            signal: ac.signal,
            onMessage: (text) => push({ type: 'message', text }),
            onToolCall: (name, callArgs, callId) => push({ type: 'tool_call', name, args: callArgs, callId }),
            onToolResult: (callId, result) => push({ type: 'tool_result', callId, result }),
          },
        )
        : ag.runAgent(
          ctx,
          args.intent,
          resolved.value,
          mcpData,
          {
            cwd: args.cwd,
            logger: {
              write: (s: string) => {
                // Throwing is the only way to interrupt runAgent — it has no
                // AbortSignal. The throw propagates through AG's async stack
                // and is caught by the .catch() below.
                if (ac.signal.aborted) throw new Error('cancelled')
                const text = String(s).trim()
                if (text) push({ type: 'message', text })
              },
              log: (...a: unknown[]) => {
                if (ac.signal.aborted) throw new Error('cancelled')
                const text = a.map(String).join(' ').trim()
                if (text) push({ type: 'message', text })
              },
              error: (...a: unknown[]) => {
                // fix-list antigravity.ts:152/153 (HIGH, seen 6×): AG calls
                // log.error for non-fatal warnings (model fallback notes, tool
                // diagnostics, etc.). Pushing those as session-terminal `error`
                // killed the run after any informational stderr from AG. Real
                // session failures surface via runPromise.then (done:false) or
                // runPromise.catch — let those drive the terminal event. Surface
                // the log line as a `thought` so it isn't silently dropped.
                if (ac.signal.aborted) throw new Error('cancelled')
                const text = a.map(String).join(' ').trim()
                if (text) push({ type: 'thought', text: `[ag.error] ${text}` })
              },
            },
          },
        )

    runPromise
      .then((result) => {
        pushUsageEvent()
        // AG's runAgent returns done:true ONLY when task_complete was called.
        // done:false covers two distinct states:
        //   (a) acc.turns >= MAX_TURNS_AG → truly out of turns
        //   (b) acc.turns <  MAX_TURNS_AG → model answered cleanly without
        //       calling task_complete (agent.js:60-62 break path)
        // Use lastMessage as summary whenever the model produced output;
        // reserve "max turns reached" for state (a).
        const acc = readAccumulator(ctx)
        const turns = acc?.turns ?? 0
        let summary: string
        if (result.summary !== undefined) {
          summary = result.summary
        } else if (result.done) {
          summary = lastMessage
        } else if (result.maxTurns || turns >= MAX_TURNS_AG) {
          summary = 'max turns reached'
        } else {
          summary = lastMessage
        }
        push({ type: 'done', summary })
      })
      .catch((err: unknown) => {
        pushUsageEvent()
        const msg = err instanceof Error ? err.message : String(err)
        if (ac.signal.aborted || msg === 'cancelled') {
          push({
            type: 'error',
            kind: 'unknown',
            message: 'cancelled by orchestrator',
            retryable: false,
          })
        } else {
          push({ type: 'error', kind: 'unknown', message: msg, retryable: false })
        }
      })
      .finally(() => {
        detachAccumulator(ctx)
        terminated = true
        notify?.()
      })

    // fix-list antigravity.ts:207-220 (RED): ac.signal.aborted re-read in finally
    // is a snapshot at finally-entry time, not at the loop-exit decision point.
    // If abort fires between `break outer` (triggered by done/error dequeue) and
    // the finally block, finally sees aborted=true and takes the 5s-grace path
    // even though the loop exited on a normal done/error — not a cancel.
    // Capture abort state at each explicit exit point before entering finally.
    let wasAborted = false
    try {
      outer: while (true) {
        while (pending.length > 0) {
          const e = pending.shift()!
          yield e
          if (e.type === 'done' || e.type === 'error') {
            // Snapshot at this exact point — abort may fire between here and finally.
            wasAborted = ac.signal.aborted
            break outer
          }
        }
        if (terminated) break
        await waitForEvent()
        // Aborted with no queued events — emit cancellation and stop.
        if (ac.signal.aborted && pending.length === 0) {
          wasAborted = true
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          break
        }
      }
    } finally {
      // fix-list antigravity.ts:66 (YELLOW): remove named abort listener so
      // caller's signal does not fire ac.abort() after this run is complete.
      args.signal?.removeEventListener('abort', onAbort)
      this._activeControllers.delete(ac)
      // fix-list antigravity.ts:200 (HIGH, seen 2×): runAgent has no
      // AbortSignal — only a logger-callback throw can interrupt it. After
      // cancel, AG may still be in an idle wait (mid LLM HTTP call) with no
      // logger callbacks pending → `await runPromise` would hang and
      // shutdownMcpServers never runs, leaking MCP clients. Race the await
      // against a 5s grace timer when cancelled so cleanup always proceeds.
      // Use wasAborted (captured at loop exit) not ac.signal.aborted (snapshot
      // at finally entry) to avoid spurious 5s-race on normal done/error path.
      if (wasAborted) {
        await Promise.race([
          runPromise.catch(() => {}),
          new Promise<void>((r) => setTimeout(r, 5000)),
        ])
      } else {
        await runPromise.catch(() => {})
      }
      if (mcpData) await ag.shutdownMcpServers(mcpData.clients).catch(() => {})
    }
  }

  async cancel(): Promise<void> {
    for (const controller of this._activeControllers) {
      controller.abort()
    }
    this._activeControllers.clear()
  }
}
