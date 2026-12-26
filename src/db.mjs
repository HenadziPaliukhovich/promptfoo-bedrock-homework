// Storage: one SQLite file, opened by the service and by the admin command.
import { chmodSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

// Step n brings the file from version n to n + 1. Never change a released step.
const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     password_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE api_keys (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     key_hash TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER
   ) STRICT;
   CREATE TABLE tickets (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     external_id TEXT UNIQUE,
     batch_id TEXT,
     source TEXT NOT NULL,
     text TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     urgent INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
     attempts INTEGER NOT NULL DEFAULT 0,
     error TEXT,
     model TEXT,
     model_category TEXT,
     model_priority TEXT,
     confidence REAL,
     review_reasons TEXT NOT NULL DEFAULT '',
     classified_at INTEGER,
     category TEXT,
     priority TEXT,
     reviewed_at INTEGER,
     reviewed_by TEXT
   ) STRICT;
   CREATE INDEX tickets_queue ON tickets (urgent DESC, id) WHERE status = 'queued';
   CREATE INDEX tickets_batch ON tickets (batch_id);
   CREATE INDEX tickets_created ON tickets (created_at);`,
];
export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, 'triage.db');
  const db = new DatabaseSync(file, { timeout: 5000 });
  chmodSync(file, 0o600);
  // secure_delete overwrites deleted tickets instead of leaving them in free pages.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  transaction(db, () => {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > SCHEMA_VERSION) {
      throw new Error(`The database was written by a newer version of this program (schema ${version}, expected ${SCHEMA_VERSION}).`);
    }
    for (let step = version; step < SCHEMA_VERSION; step += 1) {
      db.exec(`${MIGRATIONS[step]} PRAGMA user_version = ${step + 1};`);
    }
  });
  return db;
}

export function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Throws if the file is damaged or is not a database of this program.
export function verify(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const { integrity_check: result } = db.prepare('PRAGMA integrity_check').get();
    if (result !== 'ok') throw new Error(`integrity check: ${result}`);
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version < 1 || version > SCHEMA_VERSION) throw new Error(`unknown schema version ${version}`);
    return db.prepare('SELECT count(*) AS tickets, count(reviewed_at) AS reviewed FROM tickets').get();
  } finally {
    db.close();
  }
}

const BACKUP = /^triage-\d{4}-\d\d-\d\dT[\d-]+Z\.db$/;
export const listBackups = (dataDir) => {
  try {
    return readdirSync(join(dataDir, 'backups')).filter((name) => BACKUP.test(name)).sort();
  } catch {
    return [];
  }
};

// A consistent copy while the service runs, checked before older ones are removed.
export async function makeBackup(db, dataDir, keep) {
  const folder = join(dataDir, 'backups');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, `triage-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  try {
    await backup(db, file);
    chmodSync(file, 0o600);
    verify(file);
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  } finally {
    // Checking a copy of a WAL database leaves these behind.
    for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
  }
  if (keep > 0) for (const name of listBackups(dataDir).slice(0, -keep)) rmSync(join(folder, name));
  return file;
}
