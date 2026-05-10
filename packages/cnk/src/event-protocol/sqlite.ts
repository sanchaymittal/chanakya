import Database from 'better-sqlite3'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

let _db: Database.Database | null = null

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS subagent_pids (
  subagent_id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  adapter TEXT NOT NULL,
  started_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  sub_id              TEXT PRIMARY KEY,
  filter              TEXT NOT NULL,
  target_json         TEXT NOT NULL,
  mode                TEXT NOT NULL CHECK (mode IN ('structured','binary')),
  signed              INTEGER NOT NULL DEFAULT 0,
  one_shot            INTEGER NOT NULL DEFAULT 0,
  signing_key         BLOB NOT NULL,
  signing_key_prev    BLOB,
  signing_key_prev_valid_until TEXT,
  expires_at          TEXT,
  last_seen_at        TEXT,
  failure_count       INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active','quarantined')),
  consumer_label      TEXT,
  created_at          TEXT NOT NULL,
  CHECK (NOT (mode = 'binary' AND signed = 1))
);
CREATE INDEX IF NOT EXISTS subscriptions_status_idx     ON subscriptions(status);
CREATE INDEX IF NOT EXISTS subscriptions_expires_idx    ON subscriptions(expires_at);

CREATE TABLE IF NOT EXISTS subscription_seq (
  sub_id              TEXT NOT NULL,
  subject             TEXT NOT NULL,
  last_seq_delivered  INTEGER NOT NULL,
  PRIMARY KEY (sub_id, subject),
  FOREIGN KEY (sub_id) REFERENCES subscriptions(sub_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subagent_seq (
  subject             TEXT PRIMARY KEY,
  last_seq            INTEGER NOT NULL
);
`

export function openDb(): Database.Database {
  if (_db !== null) return _db
  const dir = home()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new Database(join(dir, 'cnk.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('synchronous = NORMAL')
  db.pragma('busy_timeout = 5000')
  db.exec(SCHEMA_SQL)
  // 0600 mode so signing keys at rest are FS-ACL trusted (spec §6.1).
  chmodSync(join(dir, 'cnk.db'), 0o600)
  // WAL mode creates cnk.db-wal and cnk.db-shm sidecars that hold recent writes
  // including signing key material — protect them at the same level.
  try { chmodSync(join(dir, 'cnk.db-wal'), 0o600) } catch { /* may not exist on first open */ }
  try { chmodSync(join(dir, 'cnk.db-shm'), 0o600) } catch { /* may not exist on first open */ }
  _db = db
  return _db
}

export function closeDb(): void {
  if (_db !== null) {
    _db.close()
    _db = null
  }
}

/** Test-only helper. */
export function _resetDbForTests(): void {
  closeDb()
}
