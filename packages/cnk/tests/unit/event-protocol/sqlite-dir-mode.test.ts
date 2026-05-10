import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, closeDb } from '../../../src/event-protocol/sqlite.js'
import { insertSub } from '../../../src/event-protocol/sub-store.js'
import { genSigningKey } from '../../../src/event-protocol/hmac.js'
import { parse } from '../../../src/event-protocol/cesql/parser.js'

let cnkHome: string
let parentDir: string

beforeEach(() => {
  parentDir = mkdtempSync(join(tmpdir(), `cnk-dir-mode-${Math.random().toString(36).slice(2)}-`))
  // We want openDb to CREATE the dir so we need a non-existent subdir
  cnkHome = join(parentDir, 'cnk-nested')
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(parentDir, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sqlite dir mode (T2-1)', () => {
  it('creates ~/.cnk dir with mode 0o700', () => {
    openDb()
    const mode = statSync(cnkHome).mode & 0o777
    expect(mode).toBe(0o700)
  })
})

describe('sqlite WAL sidecar mode (T2-2)', () => {
  it('WAL sidecars are chmod 0o600 after first write', () => {
    // insertSub triggers a write which forces WAL/SHM creation
    const db = openDb()
    // Execute a write to force WAL file creation
    insertSub({
      subId: 'sub_test01',
      filter: "type = 'test'",
      filterAST: parse("type = 'test'"),
      target: { kind: 'file', path: '/tmp/test.json' },
      mode: 'structured',
      signed: false,
      oneShot: false,
      signingKey: genSigningKey(),
      signingKeyPrev: null,
      signingKeyPrevValidUntil: null,
      expiresAt: null,
      lastSeenAt: new Date().toISOString(),
      lastSeqByObject: new Map(),
      failureCount: 0,
      status: 'active',
      consumerLabel: null,
      createdAt: new Date().toISOString(),
    })
    // Checkpoint WAL to force WAL file to exist
    db.pragma('wal_checkpoint(FULL)')
    const walPath = join(cnkHome, 'cnk.db-wal')
    const shmPath = join(cnkHome, 'cnk.db-shm')
    // After a write + checkpoint, WAL/SHM must exist
    expect(existsSync(walPath) || existsSync(shmPath)).toBe(true)
    if (existsSync(walPath)) {
      expect(statSync(walPath).mode & 0o777).toBe(0o600)
    }
    if (existsSync(shmPath)) {
      expect(statSync(shmPath).mode & 0o777).toBe(0o600)
    }
  })
})
