// Adapted from https://github.com/getagentseal/codeburn (MIT) — see LICENSE-codeburn.md
// Parsing logic from codeburn's src/parser.ts and src/providers/claude.ts

import { readdir, stat, createReadStream } from 'fs'
import { promisify } from 'util'
import { join } from 'path'
import { homedir } from 'os'
import { createInterface } from 'readline'
import { calculateCost } from '../models'
import type { Provider, SessionSource, SessionParser, ParsedProviderCall } from './types'

const readdirAsync = promisify(readdir)
const statAsync = promisify(stat)

const SHORT_NAMES: Record<string, string> = {
  'claude-opus-4-7': 'Opus 4.7',
  'claude-opus-4-6': 'Opus 4.6',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-sonnet-4-6': 'Sonnet 4.6',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'claude-3-7-sonnet': 'Sonnet 3.7',
  'claude-3-5-sonnet': 'Sonnet 3.5',
  'claude-3-5-haiku': 'Haiku 3.5',
}

type AssistantUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
  server_tool_use?: { web_search_requests?: number }
  speed?: 'standard' | 'fast'
}

type ContentBlock = {
  type: string
  name?: string
  input?: Record<string, unknown>
}

type AssistantMessage = {
  id?: string
  role: string
  model?: string
  usage?: AssistantUsage
  content?: ContentBlock[]
}

type JournalEntry = {
  type: 'user' | 'assistant' | 'system' | string
  message?: AssistantMessage | { role: string; content: string | ContentBlock[] }
  timestamp?: string
  sessionId?: string
}

const BASH_TOOLS = new Set(['Bash', 'bash', 'run_command', 'Shell'])

function extractBashCommandsFromContent(content: ContentBlock[]): string[] {
  const commands: string[] = []
  for (const block of content) {
    if (block.type !== 'tool_use' || !BASH_TOOLS.has(block.name ?? '')) continue
    const cmd = block.input?.command
    if (typeof cmd !== 'string') continue
    const stripped = cmd.replace(/"[^"]*"|'[^']*'/g, m => ' '.repeat(m.length))
    const parts = stripped.split(/\s*(?:&&|;|\|)\s*/)
    for (const part of parts) {
      const tokens = part.trim().split(/\s+/)
      let i = 0
      while (i < tokens.length && /^\w+=/.test(tokens[i] ?? '')) i++
      const base = tokens[i] ? require('path').basename(tokens[i]) : ''
      if (base && base !== 'cd' && base !== 'true' && base !== 'false') {
        commands.push(base)
      }
    }
  }
  return [...new Set(commands)]
}

function getUserMessageText(entry: JournalEntry): string {
  if (!entry.message || (entry.message as { role: string }).role !== 'user') return ''
  const content = (entry.message as { content: string | ContentBlock[] }).content
  if (typeof content === 'string') return content.slice(0, 500)
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type: string; text: string } => b.type === 'text' && typeof (b as any).text === 'string')
      .map(b => (b as any).text as string)
      .join(' ')
      .slice(0, 500)
  }
  return ''
}

async function* parseJsonlFile(
  filePath: string,
  sessionId: string,
  seenKeys: Set<string>,
): AsyncGenerator<ParsedProviderCall> {
  let currentUserMessage = ''

  const rl = createInterface({
    input: createReadStream(filePath),
    crlfDelay: Infinity,
  })

  for await (const line of rl as any) {
    let entry: JournalEntry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }

    if (entry.type === 'user') {
      const text = getUserMessageText(entry)
      if (text.trim()) currentUserMessage = text
      continue
    }

    if (entry.type !== 'assistant') continue

    const msg = entry.message as AssistantMessage | undefined
    if (!msg?.usage || !msg?.model) continue

    const usage = msg.usage
    const msgId = msg.id ?? `claude:${sessionId}:${entry.timestamp}`
    const dedupKey = `claude:${sessionId}:${msgId}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    const inputTokens = usage.input_tokens ?? 0
    const outputTokens = usage.output_tokens ?? 0
    const cacheCreationTokens = usage.cache_creation_input_tokens ?? 0
    const cacheReadTokens = usage.cache_read_input_tokens ?? 0
    const webSearchRequests = usage.server_tool_use?.web_search_requests ?? 0
    const speed = usage.speed ?? 'standard'

    const costUSD = calculateCost(
      msg.model,
      inputTokens,
      outputTokens,
      cacheCreationTokens,
      cacheReadTokens,
      webSearchRequests,
      speed,
    )

    const tools = (msg.content ?? [])
      .filter(b => b.type === 'tool_use')
      .map(b => b.name ?? '')
      .filter(Boolean)

    const bashCommands = extractBashCommandsFromContent(msg.content ?? [])

    yield {
      provider: 'claude',
      model: msg.model,
      inputTokens,
      outputTokens,
      cacheCreationInputTokens: cacheCreationTokens,
      cacheReadInputTokens: cacheReadTokens,
      cachedInputTokens: cacheReadTokens,
      reasoningTokens: 0,
      webSearchRequests,
      costUSD,
      tools: [...new Set(tools)],
      bashCommands,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      speed,
      deduplicationKey: dedupKey,
      userMessage: currentUserMessage,
      sessionId,
    }
  }
}

function getClaudeProjectsDir(discoveryRoot?: string): string {
  const base = discoveryRoot ?? homedir()
  return join(base, '.claude', 'projects')
}

export const claude: Provider = {
  name: 'claude',
  displayName: 'Claude',

  modelDisplayName(model: string): string {
    const canonical = model.replace(/@.*$/, '').replace(/-\d{8}$/, '')
    for (const [key, name] of Object.entries(SHORT_NAMES)) {
      if (canonical.startsWith(key)) return name
    }
    return canonical
  },

  toolDisplayName(rawTool: string): string {
    return rawTool
  },

  async discoverSessions(discoveryRoot?: string): Promise<SessionSource[]> {
    const projectsDir = getClaudeProjectsDir(discoveryRoot)
    const sources: SessionSource[] = []

    let entries: string[]
    try {
      entries = await readdirAsync(projectsDir) as string[]
    } catch {
      return sources
    }

    for (const dirName of entries) {
      const dirPath = join(projectsDir, dirName)
      const s = await statAsync(dirPath).catch(() => null)
      if (!s?.isDirectory()) continue
      sources.push({ path: dirPath, project: dirName, provider: 'claude' })
    }

    return sources
  },

  createSessionParser(source: SessionSource, seenKeys: Set<string>): SessionParser {
    return {
      async *parse(): AsyncGenerator<ParsedProviderCall> {
        let files: string[]
        try {
          files = await readdirAsync(source.path) as string[]
        } catch {
          return
        }

        for (const file of files) {
          if (!file.endsWith('.jsonl')) continue
          const sessionId = file.replace('.jsonl', '')
          yield* parseJsonlFile(join(source.path, file), sessionId, seenKeys)
        }
      },
    }
  },
}
