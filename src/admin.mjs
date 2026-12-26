// Users, API keys and backups. Runs next to the service on the same data folder.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAuth, MIN_PASSWORD } from './auth.mjs';
import { serviceConfig } from './config.mjs';
import { listBackups, makeBackup, openDb, verify } from './db.mjs';

const USAGE = `Usage: node src/admin.mjs COMMAND

  user add NAME          create a user, prints the password once
  user reset NAME        new password, signs the user out everywhere
  user remove NAME
  user list
  key add NAME           create an API key, prints it once
  key remove NAME
  key list
  backup                 write a backup now
  backup list
  restore FILE           replace the database with a backup; stop the service first

The data folder is TRIAGE_DATA_DIR. To choose a password yourself, set TRIAGE_PASSWORD
for "user add" or "user reset".`;

const { dataDir, keepBackups } = serviceConfig();
const [subject, action, name, ...rest] = process.argv.slice(2);
const command = `${subject ?? ''} ${action ?? ''}`.trim();

function fail(message) {
  console.error(message);
  process.exit(1);
}
function newPassword() {
  const chosen = process.env.TRIAGE_PASSWORD;
  if (chosen && chosen.length < MIN_PASSWORD) fail(`The password must have at least ${MIN_PASSWORD} characters.`);
  return chosen || randomBytes(12).toString('base64url');
}
const showPassword = (password) => console.log(process.env.TRIAGE_PASSWORD ? 'Password: as set in TRIAGE_PASSWORD' : `Password: ${password}`);
const date = (time) => (time ? new Date(time).toISOString().slice(0, 16).replace('T', ' ') : 'never');

// An exclusive lock is refused while another process has the database open. A
// damaged database cannot be locked either, but that one may be replaced.
function inUse(file) {
  let db;
  try {
    db = new DatabaseSync(file, { timeout: 500 });
    db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    return false;
  } catch (error) {
    return /locked|busy/i.test(error.message);
  } finally {
    db?.close();
  }
}

function restore(file) {
  const folder = join(dataDir, 'backups');
  const source = [file, join(folder, basename(file))].find((candidate) => existsSync(candidate));
  if (!source) fail(`There is no file ${file}. Backups: ${listBackups(dataDir).join(', ') || 'none'}`);
  let content;
  try {
    content = verify(source);
  } catch (error) {
    fail(`${source} cannot be restored: ${error.message}`);
  }
  const target = join(dataDir, 'triage.db');
  if (resolve(source) === resolve(target)) fail('This is the current database.');
  if (existsSync(target) && inUse(target)) fail('The database is in use. Stop the service first.');

  // Copied completely before the current database is touched: the disk may be full.
  const copy = `${target}.new`;
  try {
    copyFileSync(source, copy);
  } catch (error) {
    rmSync(copy, { force: true });
    fail(`${source} cannot be copied, nothing was changed: ${error.message}`);
  }

  if (existsSync(target)) {
    const old = `${target}.before-restore-${Date.now()}`;
    // The -wal file belongs to the database: after a crash it holds the last changes.
    for (const suffix of ['', '-wal']) if (existsSync(target + suffix)) renameSync(target + suffix, old + suffix);
    rmSync(`${target}-shm`, { force: true });
    console.log(`The previous database is now ${old}. Delete it when you do not need it any more.`);
  }
  renameSync(copy, target);
  openDb(dataDir).close(); // sets the file mode and runs migrations
  console.log(`Restored ${source}: ${content.tickets} tickets, ${content.reviewed} reviewed.`);
}

async function main() {
  if (subject === 'restore' && action && !name) return restore(action);
  if (!['user add', 'user reset', 'user remove', 'user list', 'key add', 'key remove', 'key list', 'backup', 'backup list'].includes(command)) {
    console.error(USAGE);
    process.exit(subject === undefined || subject === 'help' || subject === '--help' ? 0 : 2);
  }
  const needsName = /add|reset|remove/.test(action ?? '');
  if (needsName !== (name !== undefined) || rest.length > 0) fail(USAGE);

  if (command === 'backup list') return console.log(listBackups(dataDir).join('\n') || 'There is no backup yet.');
  const db = openDb(dataDir);
  const auth = createAuth(db);
  const password = /add|reset/.test(action ?? '') && subject === 'user' ? newPassword() : null;
  try {
    if (command === 'user add') {
      await auth.addUser(name, password);
      console.log(`User ${name} created.`);
      showPassword(password);
    } else if (command === 'user reset') {
      if (!(await auth.setPassword(name, password))) fail(`There is no user ${name}.`);
      showPassword(password);
    } else if (command === 'key add') {
      console.log(`API key for ${name}: ${auth.addKey(name)}`);
    } else if (command === 'user remove' || command === 'key remove') {
      const removed = subject === 'user' ? auth.removeUser(name) : auth.removeKey(name);
      if (!removed) fail(`There is no ${subject === 'user' ? 'user' : 'API key'} ${name}.`);
      console.log(`Removed ${name}.`);
    } else if (command === 'user list') {
      for (const user of auth.users()) console.log(`${user.name}  created ${date(user.created_at)}`);
    } else if (command === 'key list') {
      for (const key of auth.keys()) console.log(`${key.name}  created ${date(key.created_at)}  last used ${date(key.last_used_at)}`);
    } else {
      console.log(await makeBackup(db, dataDir, keepBackups));
    }
  } catch (error) {
    fail(/UNIQUE/.test(error.message) ? `There is already a ${subject} with the name ${name}.` : error.message);
  } finally {
    db.close();
  }
}
await main();
