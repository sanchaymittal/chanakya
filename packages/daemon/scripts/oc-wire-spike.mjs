#!/usr/bin/env node
// Tier-2 spike: capture real opencode SSE wire payloads.
// Usage from repo root: node packages/daemon/scripts/oc-wire-spike.mjs
// Re-run on @opencode-ai/sdk version bumps to refresh
// packages/daemon/tests/fixtures/oc-wire-spike-*.jsonl ground truth.
import { createOpencodeServer, createOpencodeClient } from '@opencode-ai/sdk'
import { mkdtempSync, appendFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cwd = mkdtempSync(join(tmpdir(), 'oc-spike-'))
const wireLog = '/tmp/oc-wire-spike.jsonl'
writeFileSync(wireLog, '')

const ac = new AbortController()
const server = await createOpencodeServer({
  signal: ac.signal,
  config: {
    permission: { edit: 'allow', bash: 'allow', webfetch: 'allow', external_directory: 'allow' },
  },
})
console.error('[spike] server', server.url)

const client = createOpencodeClient({ baseUrl: server.url, directory: cwd })
const sessionResult = await client.session.create({})
const sid = sessionResult?.data?.id ?? sessionResult?.id
console.error('[spike] session', sid)

const { stream } = await client.event.subscribe()
const it = stream[Symbol.asyncIterator]()
const firstEvtPromise = it.next()

const model = process.env.CNK_LIVE_OPENCODE_MODEL || 'opencode/hy3-preview-free'
const slash = model.indexOf('/')
const providerID = model.slice(0, slash)
const modelID = model.slice(slash + 1)

await client.session.promptAsync({
  path: { id: sid },
  body: {
    model: { providerID, modelID },
    agent: 'build',
    parts: [{ type: 'text', text: `Write the exact text 'spike' to ${join(cwd, 'out.txt')}` }],
  },
})

let cur = await firstEvtPromise
let count = 0
const startedAt = Date.now()
const TIMEOUT_MS = 120_000

while (!cur.done) {
  count++
  appendFileSync(wireLog, JSON.stringify(cur.value) + '\n')
  const t = cur.value?.type
  console.error(`[spike] #${count} ${t}`)
  if (t === 'session.idle' || t === 'session.error') break
  if (Date.now() - startedAt > TIMEOUT_MS) {
    console.error('[spike] timeout — bailing')
    break
  }
  cur = await it.next()
}

console.error(`[spike] captured ${count} events → ${wireLog}`)
ac.abort()
try { server.close() } catch {}
process.exit(0)
