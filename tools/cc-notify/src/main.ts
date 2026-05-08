#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stdin } from 'node:process'

interface CEEnvelope {
  id: string
  type: string
  subject: string
  data?: { parentContext?: { sessionId?: string; callId?: string } }
}

export function handleEnvelope(env: CEEnvelope, vars: Record<string, string | undefined>): void {
  const inbox = vars['CNK_INBOX']
  if (inbox === undefined || inbox.length === 0) throw new Error('CNK_INBOX is required')
  const pc = env.data?.parentContext
  const sessionId = pc?.sessionId
  const callId = pc?.callId
  let outPath: string
  if (sessionId !== undefined && callId !== undefined) {
    outPath = join(inbox, sessionId, `${callId}.json`)
  } else {
    outPath = join(inbox, 'orphans', `${env.id}.json`)
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(env, null, 2), 'utf8')
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c)
  return Buffer.concat(chunks).toString('utf8')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void (async () => {
    try {
      const text = await readAllStdin()
      const env = JSON.parse(text) as CEEnvelope
      handleEnvelope(env, process.env)
    } catch (err) {
      process.stderr.write(String(err instanceof Error ? err.message : err) + '\n')
      process.exit(1)
    }
  })()
}
