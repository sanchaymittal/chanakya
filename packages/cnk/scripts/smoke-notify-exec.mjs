// Smoke: dispatch mock with notify[exec] -> shim writes envelope to CNK_INBOX/<sid>/<cid>.json
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cnkHome = mkdtempSync(join(tmpdir(), 'cnk-smoke-exec-'))
const inbox = mkdtempSync(join(tmpdir(), 'cnk-inbox-'))
process.env.CNK_HOME = cnkHome

const shimBin = '/Users/sanchaymittal/github/chanakya/tools/notify/dist/main.js'

const { dispatch } = await import('../dist/tools/dispatch.js')
const { closeDb } = await import('../dist/event-protocol/sqlite.js')

const out = dispatch({
  intent: 'smoke exec',
  agent: 'mock',
  notify: [{ kind: 'exec', cmd: 'node', args: [shimBin], env: { CNK_INBOX: inbox } }],
  parentContext: { harness: 'smoke', sessionId: 'sess-A', callId: 'call-1' },
})

console.log('subagentId:', out.subagentId)

await new Promise(r => setTimeout(r, 400))

const expected = join(inbox, 'sess-A', 'call-1.json')
console.log('expected file:', expected, 'exists:', existsSync(expected))
console.log('inbox tree:', JSON.stringify(walk(inbox), null, 2))

let pass = false
if (existsSync(expected)) {
  const env = JSON.parse(readFileSync(expected, 'utf8'))
  console.log('CE type   :', env.type)
  console.log('CE subject:', env.subject)
  pass = env.type === 'dev.cnk.subagent.terminal.v1' && env.subject === out.subagentId
}

closeDb()
rmSync(cnkHome, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })

console.log('\nPASS:', pass ? 'YES' : 'NO')
process.exit(pass ? 0 : 1)

function walk(p) {
  try {
    return readdirSync(p, { withFileTypes: true }).map(d =>
      d.isDirectory() ? { dir: d.name, children: walk(join(p, d.name)) } : d.name
    )
  } catch { return [] }
}
