import { describe, it, expect } from 'vitest'
import { execDriver } from '../../../src/event-protocol/drivers/exec.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

function env(): CEEnvelope {
  return {
    specversion: '1.0', id: 'id-epipe',
    source: 'cnk://localhost/runtime/cnk/subagent/abc',
    type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: '1', data: { terminal: 'done', summary: 'epipe test' },
  }
}

describe('execDriver EPIPE safety', () => {
  it('does not throw uncaughtException when child exits without reading stdin', async () => {
    // Arrange: capture any uncaughtException thrown in this tick
    let uncaughtErr: Error | undefined
    const handler = (err: Error) => { uncaughtErr = err }
    process.on('uncaughtException', handler)

    try {
      // Act: spawn a child that exits immediately without reading stdin → EPIPE on write
      // Promise may resolve or reject with a normal ExecError (exit code) — both are fine.
      // What must NOT happen: unhandled 'error' event on child.stdin crashing the process.
      await execDriver(
        { kind: 'exec', cmd: '/bin/sh', args: ['-c', 'exit 0'] },
        env(),
        undefined,
      ).catch(() => { /* normal rejection e.g. ExecError is acceptable */ })

      // Give the event loop a couple ticks for any async EPIPE to surface
      await new Promise(r => setTimeout(r, 50))

      // Assert: no uncaughtException was thrown
      expect(uncaughtErr).toBeUndefined()
    } finally {
      process.removeListener('uncaughtException', handler)
    }
  })
})
