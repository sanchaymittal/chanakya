import { describe, it, expect } from 'vitest'
import { parse } from '../../../src/event-protocol/cesql/parser.js'
import { evalAST } from '../../../src/event-protocol/cesql/eval.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

const baseEnv: CEEnvelope = {
  specversion: '1.0',
  id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1',
  subject: 'abc',
  time: '2026-05-08T00:00:00Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1',
  runtime: 'cnk',
  agent: 'claude-code',
  sequence: '47',
  data: {
    terminal: 'done',
    wallMs: 60000,
    parentContext: { sessionId: '55eb86d4', harness: 'claude-code' },
  },
}

describe('cesql eval', () => {
  it('= matches', () => {
    expect(evalAST(parse("subject = 'abc'"), baseEnv)).toBe(true)
    expect(evalAST(parse("subject = 'xyz'"), baseEnv)).toBe(false)
  })

  it('<> matches negation', () => {
    expect(evalAST(parse("subject <> 'xyz'"), baseEnv)).toBe(true)
  })

  it('numeric comparisons', () => {
    expect(evalAST(parse("data.wallMs > 1000"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.wallMs < 1000"), baseEnv)).toBe(false)
    expect(evalAST(parse("data.wallMs >= 60000"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.wallMs <= 60000"), baseEnv)).toBe(true)
  })

  it('IN matches', () => {
    expect(evalAST(parse("data.terminal IN ('done','error')"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.terminal IN ('cancelled','timeout')"), baseEnv)).toBe(false)
  })

  it('LIKE with % wildcard', () => {
    expect(evalAST(parse("source LIKE 'cnk://%'"), baseEnv)).toBe(true)
    expect(evalAST(parse("source LIKE '%abc'"), baseEnv)).toBe(true)
    expect(evalAST(parse("source LIKE '%xyz%'"), baseEnv)).toBe(false)
  })

  it('EXISTS on present path', () => {
    expect(evalAST(parse("EXISTS data.parentContext.sessionId"), baseEnv)).toBe(true)
    expect(evalAST(parse("EXISTS data.parentContext.callId"), baseEnv)).toBe(false)
  })

  it('AND / OR / NOT', () => {
    expect(evalAST(parse("subject = 'abc' AND data.terminal = 'done'"), baseEnv)).toBe(true)
    expect(evalAST(parse("subject = 'xyz' OR data.terminal = 'done'"), baseEnv)).toBe(true)
    expect(evalAST(parse("NOT subject = 'xyz'"), baseEnv)).toBe(true)
  })

  it('missing path = NULL = comparisons return false', () => {
    expect(evalAST(parse("data.foo.bar = 'x'"), baseEnv)).toBe(false)
    expect(evalAST(parse("data.foo.bar <> 'x'"), baseEnv)).toBe(false)
  })

  it('dotted path resolution into nested data', () => {
    expect(evalAST(parse("data.parentContext.sessionId = '55eb86d4'"), baseEnv)).toBe(true)
  })
})
