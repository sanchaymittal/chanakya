import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import type { HistoryRow } from '../../../src/tui/render/types.js'

describe('useHistory', () => {
  let tmpHome: string
  let originalCnkHome: string | undefined

  beforeEach(() => {
    vi.resetModules()
    tmpHome = mkdtempSync(join(tmpdir(), 'cnkcli-uh-'))
    originalCnkHome = process.env.CNK_HOME
    process.env.CNK_HOME = tmpHome
    mkdirSync(join(tmpHome, 'subagents'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true })
    if (originalCnkHome !== undefined) process.env.CNK_HOME = originalCnkHome
    else delete process.env.CNK_HOME
  })

  function seed(id: string, mtimeSec: number): void {
    const path = join(tmpHome, 'subagents', `${id}.jsonl`)
    const line = JSON.stringify({
      ts: new Date(mtimeSec * 1000).toISOString(),
      event: { type: 'subagent_started', agent: 'claude-code', cwd: '/x' },
    })
    const line2 = JSON.stringify({
      ts: new Date(mtimeSec * 1000).toISOString(),
      event: { type: 'done' },
    })
    writeFileSync(path, line + '\n' + line2 + '\n')
    utimesSync(path, mtimeSec, mtimeSec)
  }

  it('returns initial rows on mount', async () => {
    const idA = '00000000-0000-4000-8000-000000000001'
    seed(idA, 1_000_000)

    // Use testRender probe pattern since @testing-library/react not available
    let captured: HistoryRow[] = []
    function Probe() {
      const { useHistory } = require('../../../src/tui/hooks/useHistory.js')
      const rows = useHistory()
      React.useEffect(() => {
        captured = rows
      }, [rows])
      return React.createElement('text', {}, `n=${rows.length}`)
    }

    const { renderOnce } = await testRender(React.createElement(Probe), {
      width: 80,
      height: 5,
    })
    await act(async () => {
      await renderOnce()
    })

    expect(captured).toHaveLength(1)
    expect(captured[0].subagentId).toBe(idA)
  })

  it('returns empty when subagents dir is empty', async () => {
    let captured: HistoryRow[] = []
    function Probe() {
      const { useHistory } = require('../../../src/tui/hooks/useHistory.js')
      const rows = useHistory()
      React.useEffect(() => {
        captured = rows
      }, [rows])
      return React.createElement('text', {}, `n=${rows.length}`)
    }

    const { renderOnce } = await testRender(React.createElement(Probe), {
      width: 80,
      height: 5,
    })
    await act(async () => {
      await renderOnce()
    })

    expect(captured).toEqual([])
  })

  it('respects limit param', async () => {
    for (let i = 0; i < 3; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      seed(id, 1_000_000 + i)
    }

    let captured: HistoryRow[] = []
    function Probe() {
      const { useHistory } = require('../../../src/tui/hooks/useHistory.js')
      const rows = useHistory(2)
      React.useEffect(() => {
        captured = rows
      }, [rows])
      return React.createElement('text', {}, `n=${rows.length}`)
    }

    const { renderOnce } = await testRender(React.createElement(Probe), {
      width: 80,
      height: 5,
    })
    await act(async () => {
      await renderOnce()
    })

    expect(captured).toHaveLength(2)
  })
})
