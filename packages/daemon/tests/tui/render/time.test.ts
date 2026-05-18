import { describe, it, expect } from 'vitest'
import { humanizeSeconds } from '../../../src/tui/render/time.js'

describe('humanizeSeconds', () => {
  it('formats 0 as "0s"', () => {
    expect(humanizeSeconds(0)).toBe('0s')
  })
  it('formats sub-minute as "Ns"', () => {
    expect(humanizeSeconds(12)).toBe('12s')
    expect(humanizeSeconds(59)).toBe('59s')
  })
  it('formats sub-hour as "MmSs"', () => {
    expect(humanizeSeconds(60)).toBe('1m0s')
    expect(humanizeSeconds(83)).toBe('1m23s')
    expect(humanizeSeconds(3599)).toBe('59m59s')
  })
  it('formats sub-day as "HhMm"', () => {
    expect(humanizeSeconds(3600)).toBe('1h0m')
    expect(humanizeSeconds(7325)).toBe('2h2m')
  })
  it('clamps negatives to "0s"', () => {
    expect(humanizeSeconds(-5)).toBe('0s')
  })
  it('floors fractional seconds', () => {
    expect(humanizeSeconds(12.9)).toBe('12s')
  })
})
