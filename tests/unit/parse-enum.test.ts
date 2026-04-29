/**
 * F-18: parseEnum helper — replaces ad-hoc `as any` casts in cli/index.ts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { parseEnum } from '../../src/cli/parse-enum'

const VALID_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

describe('parseEnum (F-18)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns the value unchanged when it is valid', () => {
    const coerce = parseEnum(VALID_EFFORTS, '--effort')
    expect(coerce('medium')).toBe('medium')
    expect(coerce('low')).toBe('low')
    expect(coerce('max')).toBe('max')
  })

  it('calls process.exit(1) on an invalid value', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: string | number) => {
      throw new Error('process.exit called')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const coerce = parseEnum(VALID_EFFORTS, '--effort')
    expect(() => coerce('extreme')).toThrow('process.exit called')
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('prints a descriptive error message on invalid input', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation((_code?: string | number) => {
      throw new Error('process.exit called')
    })

    const coerce = parseEnum(VALID_EFFORTS, '--effort')
    try { coerce('ultra') } catch { /* expected */ }

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('--effort')
    )
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('ultra')
    )
  })

  it('works with a different enum (intent categories)', () => {
    const CATS = ['coding', 'reasoning', 'reviewing', 'text', 'image'] as const
    const coerce = parseEnum(CATS, '--intent-category')
    expect(coerce('coding')).toBe('coding')
    expect(coerce('image')).toBe('image')
  })
})
