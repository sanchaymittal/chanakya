import { describe, expect, it } from 'vitest'
import {
  defaultModelForAdapter,
  listModelsForAdapter,
  PREFERRED_SUBAGENT_ADAPTERS,
  resolveDispatchModel,
  resolveModelForEffort,
} from '../src/adapters/catalog.js'

describe('adapter model catalog', () => {
  it('prefers gemini and antigravity for subagent routing', () => {
    expect(PREFERRED_SUBAGENT_ADAPTERS).toEqual(['gemini', 'antigravity'])
  })

  it('keeps gemini effort mapping explicit', () => {
    expect(defaultModelForAdapter('gemini')).toBe('gemini-3.5-flash')
    expect(resolveModelForEffort('gemini', 'low')).toBe('gemini-3.5-flash')
    expect(resolveModelForEffort('gemini', 'medium')).toBe('gemini-3.5-flash')
    expect(resolveModelForEffort('gemini', 'high')).toBe('gemini-3.5-pro')
    expect(resolveModelForEffort('gemini', 'xhigh')).toBe('gemini-3.5-pro')
    expect(resolveModelForEffort('gemini', 'max')).toBe('gemini-3.5-pro')
  })

  it('keeps antigravity auto-routing on gemini/gpt models, not claude defaults', () => {
    expect(defaultModelForAdapter('antigravity')).toBe('antigravity-gemini-3.5-flash')
    expect(resolveModelForEffort('antigravity', 'low')).toBe('antigravity-gemini-3.5-flash')
    expect(resolveModelForEffort('antigravity', 'medium')).toBe('antigravity-gemini-3.5-pro-low')
    expect(resolveModelForEffort('antigravity', 'high')).toBe('antigravity-gpt-oss-120b')
    expect(resolveModelForEffort('antigravity', 'xhigh')).toBe('antigravity-gemini-3.5-pro-high')
    expect(resolveModelForEffort('antigravity', 'max')).toBe('antigravity-gemini-3.5-pro-high')
  })

  it('manual model override always wins over effort routing', () => {
    expect(resolveDispatchModel({
      agent: 'antigravity',
      effort: 'low',
      model: 'antigravity-claude-opus-4-6-thinking',
    })).toBe('antigravity-claude-opus-4-6-thinking')
  })

  it('returns undefined for adapters without a default catalog model', () => {
    expect(defaultModelForAdapter('mock')).toBeUndefined()
    expect(listModelsForAdapter('mock')).toEqual([])
    expect(resolveDispatchModel({ agent: 'mock' })).toBeUndefined()
  })
})
