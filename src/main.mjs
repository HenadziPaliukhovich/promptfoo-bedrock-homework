// Starts the service. All settings are in config.mjs, see docs/OPERATIONS.md.
import { join } from 'node:path';
import { createAuth } from './auth.mjs';
import { createClassifier } from './classifier.mjs';
import { serviceConfig } from './config.mjs';
import { listBackups, makeBackup, openDb } from './db.mjs';
import { createServer } from './server.mjs';
import { createTickets } from './tickets.mjs';

const log = (level, event, details) =>
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, event, ...details })}\n`);

let config;
let db;
try {
  config = serviceConfig();
  db = openDb(config.dataDir);
} catch (error) {
  log('error', 'cannot start', { error: error.message });
  process.exit(1);
}
const auth = createAuth(db);
const classifier = createClassifier(config);
const tickets = createTickets(db, { classifier, maxQueue: config.maxQueue, log });
const server = createServer({ config, db, auth, tickets, classifier, log });

const HOUR = 60 * 60 * 1000;
let housekeeping = Promise.resolve();
async function keepHouse() {
  try {
    if (config.retentionDays > 0) {
      const deleted = tickets.removeOlderThan(config.retentionDays);
      if (deleted > 0) log('info', 'old tickets deleted', { deleted, days: config.retentionDays });
    }
    // The name of a backup starts with its date: one a day.
    const today = `triage-${new Date().toISOString().slice(0, 10)}`;
    if (config.keepBackups > 0 && !listBackups(config.dataDir).at(-1)?.startsWith(today)) {
      log('info', 'backup written', { file: await makeBackup(db, config.dataDir, config.keepBackups) });
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (error) {
    log('error', 'housekeeping failed', { error: error.message });
  }
}

server.on('error', (error) => {
  log('error', 'cannot listen', { error: error.message });
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  const { address, port } = server.address();
  log('info', 'started', { address, port, model: config.model, ollama: config.baseUrl, data: join(config.dataDir, 'triage.db') });
  if (!auth.hasUsers()) log('warn', 'there is no user yet, create one with: node src/admin.mjs user add NAME');
  tickets.start();
  housekeeping = keepHouse();
});
const timer = setInterval(() => (housekeeping = keepHouse()), HOUR);

let stopping = false;
async function stop(signal) {
  if (stopping) return;
  stopping = true;
  log('info', 'stopping', { signal });
  clearInterval(timer);
  const closed = new Promise((resolve) => server.close(resolve)); // also closes idle connections
  await Promise.all([tickets.stop(), housekeeping]);
  // Requests that wait for the model would hold the process for minutes.
  setTimeout(() => server.closeAllConnections(), 2000).unref();
  await closed;
  db.close();
  log('info', 'stopped');
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
