import fs from 'fs'
import path from 'path'

const EVENTS_DIR = path.resolve('.chanakya/events')

export interface MemEvent {
  runId: string
  threadId?: string
  type: string
  payload: unknown
  ts: string
}

function eventFile(runId: string): string {
  return path.join(EVENTS_DIR, `${runId}.jsonl`)
}

export function emit(runId: string, type: string, payload: unknown, threadId?: string): void {
  fs.mkdirSync(EVENTS_DIR, { recursive: true })
  const event: MemEvent = { runId, threadId, type, payload, ts: new Date().toISOString() }
  fs.appendFileSync(eventFile(runId), JSON.stringify(event) + '\n', 'utf8')
}

export function query(runId: string, filterType?: string): MemEvent[] {
  const file = eventFile(runId)
  if (!fs.existsSync(file)) return []
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  const events = lines.map(l => JSON.parse(l) as MemEvent)
  return filterType ? events.filter(e => e.type === filterType) : events
}

export function summarize(runId: string, lastN = 20): MemEvent[] {
  const all = query(runId)
  return all.slice(-lastN)
}

export function clearEvents(runId: string): void {
  const file = eventFile(runId)
  if (fs.existsSync(file)) fs.unlinkSync(file)
}
