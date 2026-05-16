// Smoke: dispatch mock with notify[exec] -> shim writes envelope to inbox/<sid>/<cid>.json
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cnkHome = mkdtempSync(join(tmpdir(), 'cnk-smoke-exec-'))
const inbox = mkdtempSync(join(tmpdir(), 'cnk-inbox-'))
process.env.CNK_HOME = cnkHome

const shimBin = new URL('../../notify/dist/main.js', import.meta.url).pathname
if (!existsSync(shimBin)) {
  console.error(`notify shim not found at ${shimBin}. Build it first: cd packages/notify && npm run build`)
  process.exit(1)
}

const { bootStores, closeStores } = await import('../dist/event-protocol/registry.js')
const { dispatch } = await import('../dist/execution/dispatch.js')

await bootStores()
try {
  const out = dispatch({
    intent: 'smoke exec',
    agent: 'mock',
    notify: [{
      kind: 'exec',
      cmd: 'sh',
      args: ['-lc', 'CNK_INBOX="$TEST_INBOX_DIR" node "$1"', 'sh', shimBin],
      env: { TEST_INBOX_DIR: inbox },
    }],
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

  console.log('\nPASS:', pass ? 'YES' : 'NO')
  process.exit(pass ? 0 : 1)
} finally {
  await closeStores().catch(() => { /* best-effort */ })
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(inbox, { recursive: true, force: true })
}

function walk(p) {
  try {
    return readdirSync(p, { withFileTypes: true }).map(d =>
      d.isDirectory() ? { dir: d.name, children: walk(join(p, d.name)) } : d.name
    )
  } catch { return [] }
}
