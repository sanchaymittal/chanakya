import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bunVersionSupportsDaemon,
  formatBunPrerequisiteError,
  isMainModule,
  parseBunVersion,
} from '../src/bin.js'

describe('cnk node bin shim', () => {
  it('parses Bun semver output', () => {
    expect(parseBunVersion('1.3.13\n')).toEqual({ major: 1, minor: 3, patch: 13 })
    expect(parseBunVersion('1.4.0-canary.1')).toEqual({ major: 1, minor: 4, patch: 0 })
    expect(parseBunVersion('not a version')).toBeNull()
  })

  it('accepts Bun 1.3.0 and newer', () => {
    expect(bunVersionSupportsDaemon({ major: 1, minor: 2, patch: 99 })).toBe(false)
    expect(bunVersionSupportsDaemon({ major: 1, minor: 3, patch: 0 })).toBe(true)
    expect(bunVersionSupportsDaemon({ major: 1, minor: 4, patch: 0 })).toBe(true)
    expect(bunVersionSupportsDaemon({ major: 2, minor: 0, patch: 0 })).toBe(true)
  })

  it('formats a helpful missing-Bun error', () => {
    expect(formatBunPrerequisiteError('missing')).toContain('Bun >= 1.3.0 is required')
    expect(formatBunPrerequisiteError('1.2.9')).toContain('found Bun 1.2.9')
  })

  it('recognizes npm bin symlink invocation as main', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cnk-bin-'))
    try {
      const realBin = join(dir, 'bin.js')
      const symlinkedBin = join(dir, 'cnk')
      writeFileSync(realBin, '#!/usr/bin/env node\n')
      symlinkSync(realBin, symlinkedBin)
      expect(isMainModule(symlinkedBin, realBin)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
