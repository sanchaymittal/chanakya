import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTask, loadTasks } from '../../src/bench/task-loader.js'

const realTaskDir = fileURLToPath(new URL('../../bench/tasks/edit-localized-file-write', import.meta.url))

function writeTask(dir: string, over: Record<string, unknown> = {}): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'task.json'),
    JSON.stringify({
      id: 'task-a',
      class: 'edit-localized',
      intentTemplate: 'write {{id}}',
      timeoutMs: 1000,
      ...over,
    }),
  )
  writeFileSync(join(dir, 'verify.sh'), '#!/usr/bin/env bash\nexit 0\n')
  chmodSync(join(dir, 'verify.sh'), 0o755)
}

describe('bench task loader', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cnk-task-loader-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('loads the canonical edit-localized task', () => {
    const task = loadTask(realTaskDir)
    expect(task).toEqual({
      id: 'edit-localized-file-write',
      class: 'edit-localized',
      effortHint: 'low',
      timeoutMs: 1_200_000,
      intentTemplate:
        "Write the exact text 'hello cnk bench {{id}}' (no quotes, no trailing newline) to the absolute path {{workspace}}/out.txt. Verify by reading it back. Do not modify any other files. Do not commit. Do not create a PR.",
      dir: task.dir,
    })
    expect(isAbsolute(task.dir)).toBe(true)
    expect(task.dir).toBe(realTaskDir)
  })

  it('throws with the task path when task.json is missing', () => {
    expect(() => loadTask(tmp)).toThrow(/task\.json/)
  })

  it('throws with the class field when class is invalid', () => {
    writeTask(tmp, { class: 'unknown-class' })
    expect(() => loadTask(tmp)).toThrow(/class/)
  })

  it('throws with verify.sh when the verifier is missing', () => {
    writeTask(tmp)
    rmSync(join(tmp, 'verify.sh'))
    expect(() => loadTask(tmp)).toThrow(/verify\.sh/)
  })

  it('loads only immediate task dirs and returns them sorted by id', () => {
    writeTask(join(tmp, 'z'), { id: 'z-task' })
    writeTask(join(tmp, 'a'), { id: 'a-task' })
    mkdirSync(join(tmp, 'not-a-task'))
    writeTask(join(tmp, 'not-a-task', 'nested'), { id: 'nested-task' })

    expect(loadTasks(tmp).map((task) => task.id)).toEqual(['a-task', 'z-task'])
  })
})
