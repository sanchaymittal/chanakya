import fs from 'fs'
import path from 'path'
import os from 'os'
import type { RunRow, EventRow, TokenUsageRow, TokenSummary, TokenSourceSummary } from '../memory/sqlite'

const RUNS_DIR = path.resolve('.chanakya/runs')
const EVENTS_DIR = path.resolve('.chanakya/events')

export function listRuns(): RunRow[] {
  if (!fs.existsSync(RUNS_DIR)) return []
  const entries = fs.readdirSync(RUNS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
  
  const runs: RunRow[] = []
  for (const entry of entries) {
    const runId = entry.name
    const meta = getRunMeta(runId)
    if (meta) {
      runs.push(meta)
    }
  }

  return runs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
}

export function getRunMeta(runId: string): RunRow | null {
  const runDir = path.join(RUNS_DIR, runId)
  if (!fs.existsSync(runDir)) return null

  const statePath = path.join(runDir, 'state.json')
  const stats = fs.statSync(runDir)
  
  let meta: any = {}
  if (fs.existsSync(statePath)) {
    try {
      meta = JSON.parse(fs.readFileSync(statePath, 'utf8'))
    } catch {
      // ignore
    }
  }

  return {
    id: runId,
    intent: meta.intent || 'unknown',
    state: meta.state || 'unknown',
    base_branch: meta.base_branch || 'main',
    created_at: meta.created_at || stats.birthtime.toISOString(),
    updated_at: meta.updated_at || stats.mtime.toISOString()
  }
}

export function getEventsSince(runId: string, cursor: number): EventRow[] {
  const eventsPath = path.join(EVENTS_DIR, `${runId}.jsonl`)
  if (!fs.existsSync(eventsPath)) return []

  const events: EventRow[] = []
  const content = fs.readFileSync(eventsPath, 'utf8')
  const lines = content.split('\n')
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    
    try {
      const parsed = JSON.parse(line)
      const ts = parsed.ts
      const tsMs = new Date(ts).getTime()
      
      if (tsMs > cursor) {
        events.push({
          id: i + 1, // Use line number as a stable-ish ID for this run
          run_id: runId,
          thread_id: parsed.threadId || null,
          type: parsed.type,
          payload: JSON.stringify(parsed.payload),
          ts: ts,
          schema_version: parsed.schema_version || 1
        })
      }
    } catch {
      // ignore malformed lines
    }
  }

  // Ensure ordered by ts as requested
  return events.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())
}

export function getRunTokenDetail(runId: string): TokenUsageRow[] {
  const rows: TokenUsageRow[] = []
  let nextId = 1

  // 1. Gemini derivation: ~/.gemini/tmp/<runId>-*/chats/*.json
  const geminiTmpDir = path.join(os.homedir(), '.gemini', 'tmp')
  if (fs.existsSync(geminiTmpDir)) {
    try {
      const projectDirs = fs.readdirSync(geminiTmpDir).filter(d => d.startsWith(`${runId}-`))
      for (const project of projectDirs) {
        const chatsDir = path.join(geminiTmpDir, project, 'chats')
        if (!fs.existsSync(chatsDir)) continue
        
        const sessionFiles = fs.readdirSync(chatsDir).filter(f => f.startsWith('session-') && (f.endsWith('.json') || f.endsWith('.jsonl')))
        for (const file of sessionFiles) {
          try {
            const content = fs.readFileSync(path.join(chatsDir, file), 'utf8')
            const data = JSON.parse(content)
            if (!data.messages) continue

            // Aggregate tokens from gemini messages
            let input = 0, output = 0, cached = 0
            for (const msg of data.messages) {
              if (msg.type === 'gemini' && msg.tokens) {
                input += msg.tokens.input || 0
                output += (msg.tokens.output || 0) + (msg.tokens.thoughts || 0)
                cached += msg.tokens.cached || 0
              }
            }

            if (input > 0 || output > 0) {
              // Gemini's input includes cached
              const freshInput = input - cached
              rows.push({
                id: nextId++,
                run_id: runId,
                task_id: data.sessionId?.split(':')[1] || null,
                source: 'gemini',
                input_tokens: freshInput,
                output_tokens: output,
                cached_tokens: cached,
                ts: data.startTime || new Date().toISOString()
              })
            }
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  // 2. Claude derivation: ~/.claude/projects/*/ <runId>:<taskId>.jsonl
  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects')
  if (fs.existsSync(claudeProjectsDir)) {
    try {
      const projects = fs.readdirSync(claudeProjectsDir)
      for (const project of projects) {
        const projectPath = path.join(claudeProjectsDir, project)
        if (!fs.statSync(projectPath).isDirectory()) continue
        
        const sessionFiles = fs.readdirSync(projectPath).filter(f => f.startsWith(`${runId}:`) && f.endsWith('.jsonl'))
        for (const file of sessionFiles) {
          try {
            const taskId = file.replace('.jsonl', '').split(':')[1] || null
            const content = fs.readFileSync(path.join(projectPath, file), 'utf8')
            const lines = content.split('\n').filter(Boolean)
            
            let input = 0, output = 0, cached = 0, ts = ''
            for (const line of lines) {
              const entry = JSON.parse(line)
              if (entry.type === 'assistant' && entry.message?.usage) {
                const u = entry.message.usage
                input += u.input_tokens || 0
                output += u.output_tokens || 0
                cached += u.cache_read_input_tokens || 0
              }
              if (!ts && entry.timestamp) ts = entry.timestamp
            }

            if (input > 0 || output > 0) {
              rows.push({
                id: nextId++,
                run_id: runId,
                task_id: taskId,
                source: 'claude-code',
                input_tokens: input,
                output_tokens: output,
                cached_tokens: cached,
                ts: ts || new Date().toISOString()
              })
            }
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  return rows.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime())
}

export function getRunTokenSummary(runId: string): TokenSummary | null {
  const rows = getRunTokenDetail(runId)
  if (rows.length === 0) return null

  const bySourceMap = new Map<string, TokenSourceSummary>()
  for (const row of rows) {
    let s = bySourceMap.get(row.source)
    if (!s) {
      s = { source: row.source, input_tokens: 0, output_tokens: 0, cached_tokens: 0, count: 0 }
      bySourceMap.set(row.source, s)
    }
    s.input_tokens += row.input_tokens
    s.output_tokens += row.output_tokens
    s.cached_tokens += row.cached_tokens
    s.count++
  }

  return {
    input_tokens: rows.reduce((s, r) => s + r.input_tokens, 0),
    output_tokens: rows.reduce((s, r) => s + r.output_tokens, 0),
    cached_tokens: rows.reduce((s, r) => s + r.cached_tokens, 0),
    by_source: Array.from(bySourceMap.values())
  }
}

export function listRunReviews(limit = 20): any[] {
  // Derive listRunReviews from events.jsonl task:judge events if present, else empty
  return []
}

export function getRunThreads(runId: string): any[] {
  const eventsPath = path.join(EVENTS_DIR, `${runId}.jsonl`)
  if (!fs.existsSync(eventsPath)) return []

  const threadsMap = new Map<string, any>()
  const content = fs.readFileSync(eventsPath, 'utf8')
  const lines = content.split('\n')
  
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed.type === 'agent_started') {
        const threadId = parsed.threadId || parsed.taskId
        if (threadId && !threadsMap.has(threadId)) {
          threadsMap.set(threadId, {
            id: threadId,
            run_id: runId,
            parent_id: null,
            agent_name: parsed.payload?.agent || 'unknown',
            status: 'active',
            created_at: parsed.ts,
            updated_at: parsed.ts
          })
        }
      } else if (parsed.type === 'task_complete' || parsed.type === 'task_failed') {
        const threadId = parsed.threadId || parsed.taskId
        const t = threadsMap.get(threadId)
        if (t) {
          t.status = parsed.type === 'task_complete' ? 'completed' : 'failed'
          t.updated_at = parsed.ts
        }
      }
    } catch { /* ignore */ }
  }

  return Array.from(threadsMap.values()).sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
}
