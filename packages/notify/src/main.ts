#!/usr/bin/env node
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { stdin } from 'node:process'
import { fileURLToPath } from 'node:url'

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
  const rawSession = String(pc?.sessionId ?? '')
  const rawCall = String(pc?.callId ?? '')
  const safeSession = basename(rawSession)
  const safeCall = basename(rawCall)
  const valid = safeSession === rawSession && safeCall === rawCall
    && safeSession.length > 0 && safeCall.length > 0
    && !safeSession.startsWith('.') && !safeCall.startsWith('.')
  let outPath: string
  if (valid) {
    outPath = join(inbox, safeSession, `${safeCall}.json`)
  } else {
    const safeId = basename(env.id)
    if (safeId.length === 0 || safeId.startsWith('.')) return
    outPath = join(inbox, 'orphans', `${safeId}.json`)
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(env, null, 2), 'utf8')
}

function isMainModule(argvPath: string | undefined, modulePath: string): boolean {
  if (argvPath === undefined) return false
  try {
    return realpathSync(argvPath) === realpathSync(modulePath)
  } catch {
    return argvPath === modulePath
  }
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c)
  return Buffer.concat(chunks).toString('utf8')
}

if (isMainModule(process.argv[1], fileURLToPath(import.meta.url))) {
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
