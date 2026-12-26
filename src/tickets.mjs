// Tickets: storing, listing, correcting, and the queue in front of the model.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { transaction } from './db.mjs';
import { ALWAYS_LOW } from './labels.mjs';

export const MAX_TEXT = 20_000;
export const PAGE = 50;
const MAX_ATTEMPTS = 3;
const DAY = 24 * 60 * 60 * 1000;

const RANK = "CASE t.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'LOW' THEN 2 ELSE 3 END";
// A person should look at it: the model failed or gave a reason, and nobody has decided yet.
const NEEDS_REVIEW = "t.reviewed_at IS NULL AND (t.status = 'failed' OR t.review_reasons <> '')";
const SORT = { priority: `${RANK}, t.id DESC`, newest: 't.id DESC', oldest: 't.id' };

const toTicket = (row) => ({
  id: row.id,
  external_id: row.external_id,
  text: row.text,
  source: row.source,
  created_at: new Date(row.created_at).toISOString(),
  status: row.status,
  error: row.error,
  category: row.category,
  priority: row.priority,
  needs_review: row.reviewed_at === null && (row.status === 'failed' || row.review_reasons !== ''),
  review_reasons: row.review_reasons === '' ? [] : row.review_reasons.split(','),
  model: row.model && {
    name: row.model,
    category: row.model_category,
    priority: row.model_priority,
    confidence: row.confidence,
  },
  reviewed_at: row.reviewed_at && new Date(row.reviewed_at).toISOString(),
  reviewed_by: row.reviewed_by,
});

export class QueueFull extends Error {}

export function createTickets(db, { classifier, maxQueue, concurrency = 1, log }) {
  const finished = new EventEmitter().setMaxListeners(0);
  const running = new Set();
  const stopping = new AbortController();
  const statements = {
    get: db.prepare('SELECT * FROM tickets WHERE id = ?'),
    byExternalId: db.prepare('SELECT * FROM tickets WHERE external_id = ?'),
    insert: db.prepare(
      `INSERT INTO tickets (external_id, batch_id, source, text, created_at, urgent) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    ),
    waiting: db.prepare("SELECT count(*) AS n FROM tickets WHERE status IN ('queued', 'running')"),
    claim: db.prepare(
      `UPDATE tickets SET status = 'running', attempts = attempts + 1
       WHERE id = (SELECT id FROM tickets WHERE status = 'queued' ORDER BY urgent DESC, id LIMIT 1) RETURNING *`,
    ),
    // A person may have decided while the model was still working: keep that decision.
    done: db.prepare(
      `UPDATE tickets SET status = 'done', error = NULL, model = :model, model_category = :category,
         model_priority = :priority, confidence = :confidence, review_reasons = :reasons, classified_at = :now,
         category = iif(reviewed_at IS NULL, :category, category),
         priority = iif(reviewed_at IS NULL, :priority, priority)
       WHERE id = :id`,
    ),
    release: db.prepare("UPDATE tickets SET status = 'queued', attempts = attempts - 1 WHERE id = ?"),
    again: db.prepare("UPDATE tickets SET status = 'queued', error = ? WHERE id = ?"),
    failed: db.prepare("UPDATE tickets SET status = 'failed', error = ? WHERE id = ?"),
    review: db.prepare('UPDATE tickets SET category = ?, priority = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ? RETURNING *'),
    remove: db.prepare('DELETE FROM tickets WHERE id = ?'),
    removeBatch: db.prepare('DELETE FROM tickets WHERE batch_id = ?'),
  };

  let offlineSince = null;
  let offlineReason = null;
  let pause = null; // timer of the next try while Ollama is away
  let delay = 0;
  let secondsPerTicket = null;
  let failedBefore = false; // the last ticket that left the queue has failed

  function work() {
    while (!stopping.signal.aborted && pause === null && running.size < concurrency) {
      const row = statements.claim.get();
      if (!row) return;
      const job = run(row).finally(() => {
        running.delete(job);
        work();
      });
      running.add(job);
    }
  }

  // Keeps the ticket and tries again later, more and more slowly.
  function hold(row, reason) {
    statements.release.run(row.id);
    offlineSince ??= Date.now();
    offlineReason = reason;
    delay = Math.min(Math.max(2 * delay, 2000), 60_000);
    pause ??= setTimeout(resume, delay);
  }

  // Asks the model something simple. Returns what is wrong with it, or null.
  async function modelProblem() {
    try {
      await classifier.classify('Hello', { signal: stopping.signal });
      offlineSince = null;
      delay = 0;
      return null;
    } catch (error) {
      return error.message;
    }
  }

  async function run(row) {
    const started = Date.now();
    try {
      const { category, priority, confidence, review } = await classifier.classify(row.text, { signal: stopping.signal });
      statements.done.run({ id: row.id, model: classifier.model, category, priority, confidence, reasons: review.join(), now: Date.now() });
      const seconds = (Date.now() - started) / 1000;
      secondsPerTicket = secondsPerTicket === null ? seconds : 0.8 * secondsPerTicket + 0.2 * seconds;
      offlineSince = null;
      delay = 0;
      failedBefore = false;
      log('info', 'classified', { ticket: row.id, ms: Date.now() - started, category, priority, review });
    } catch (error) {
      if (stopping.signal.aborted) return void statements.release.run(row.id);
      const kind = error.kind ?? 'error';
      log('warn', 'not classified', { ticket: row.id, attempt: row.attempts, kind, error: error.message });
      if (kind === 'offline') return void hold(row, error.message); // not the ticket's fault
      if (kind !== 'rejected' && row.attempts < MAX_ATTEMPTS) return void statements.again.run(error.message, row.id);
      // Two failed tickets in a row: if the model fails on anything, for example
      // because it does not fit into memory, the queue has to wait, not to fail.
      const problem = failedBefore ? await modelProblem() : null;
      if (stopping.signal.aborted) return void statements.release.run(row.id);
      if (problem) return void hold(row, problem);
      failedBefore = true;
      statements.failed.run(error.message, row.id);
    }
    finished.emit(String(row.id));
  }

  function resume() {
    clearTimeout(pause);
    pause = null;
    work();
  }

  function where({ view = 'all', status, category, priority, source, days, q }) {
    const conditions = [];
    const values = [];
    const add = (condition, ...more) => {
      conditions.push(condition);
      values.push(...more);
    };
    if (view === 'review') add(NEEDS_REVIEW);
    if (view === 'reviewed') add('t.reviewed_at IS NOT NULL');
    if (view === 'corrected') add('t.reviewed_at IS NOT NULL AND (t.category IS NOT t.model_category OR t.priority IS NOT t.model_priority)');
    if (view === 'waiting') add("t.status IN ('queued', 'running')");
    if (status) add('t.status = ?', status);
    if (category) add('t.category = ?', category);
    if (priority) add('t.priority = ?', priority);
    if (source) add('t.source = ?', source);
    if (days) add('t.created_at >= ?', Date.now() - days * DAY);
    if (q) add('(contains(t.text, ?) OR contains(t.external_id, ?))', q, q);
    return { sql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', values };
  }
  // LIKE ignores case for ASCII letters only; tickets come in every language.
  db.function('contains', { deterministic: true }, (text, part) =>
    text !== null && text.toLowerCase().includes(part.toLowerCase()) ? 1 : 0,
  );

  return {
    start() {
      // A ticket that was running when the process died is tried again, unless
      // it has used up its attempts: it may be what brought the process down.
      db.prepare("UPDATE tickets SET status = iif(attempts < ?, 'queued', 'failed'), error = 'interrupted' WHERE status = 'running'").run(MAX_ATTEMPTS);
      work();
    },
    // Waits until the running tickets are back in the queue.
    async stop() {
      stopping.abort();
      clearTimeout(pause);
      await Promise.all(running);
    },

    // items: [{ text, externalId }]. A known externalId returns the existing ticket.
    add(items, { source, urgent = false }) {
      const batch = items.length > 1 ? randomUUID() : null;
      const result = transaction(db, () => {
        const rows = items.map(({ text, externalId = null }) => {
          const existing = externalId === null ? undefined : statements.byExternalId.get(externalId);
          if (existing) return { ...toTicket(existing), created: false };
          return { ...toTicket(statements.insert.get(externalId, batch, source, text, Date.now(), Number(urgent))), created: true };
        });
        if (rows.some(({ created }) => created) && statements.waiting.get().n > maxQueue) throw new QueueFull();
        return rows;
      });
      work();
      return { batch, tickets: result };
    },

    // Resolves with the ticket when it is classified or failed, or after `ms`.
    async wait(id, ms, signal) {
      const current = statements.get.get(id);
      if (current && ['queued', 'running'].includes(current.status)) {
        await new Promise((resolve) => {
          const end = () => {
            clearTimeout(timer);
            finished.off(String(id), end);
            signal.removeEventListener('abort', end);
            resolve();
          };
          const timer = setTimeout(end, ms);
          finished.once(String(id), end);
          signal.addEventListener('abort', end);
        });
      }
      return this.get(id);
    },

    get(id) {
      const row = statements.get.get(id);
      return row ? toTicket(row) : null;
    },

    list(filter, { sort = 'newest', offset = 0, limit = PAGE } = {}) {
      const { sql, values } = where(filter);
      const { n: total } = db.prepare(`SELECT count(*) AS n FROM tickets t ${sql}`).get(...values);
      const rows = db.prepare(`SELECT * FROM tickets t ${sql} ORDER BY ${SORT[sort]} LIMIT ? OFFSET ?`).all(...values, limit, offset);
      return { total, tickets: rows.map(toTicket) };
    },
    // Row by row, for exports of any size.
    *each(filter, sort = 'oldest') {
      const { sql, values } = where(filter);
      const ids = db.prepare(`SELECT t.id FROM tickets t ${sql} ORDER BY ${SORT[sort]}`).all(...values);
      for (const { id } of ids) {
        const row = statements.get.get(id);
        if (row) yield toTicket(row);
      }
    },

    // A person confirms or corrects the labels.
    review(id, { category, priority }, name) {
      const row = statements.review.get(category, ALWAYS_LOW.includes(category) ? 'LOW' : priority, Date.now(), name, id);
      return row ? toTicket(row) : null;
    },
    // Takes the person's decision back; the model's answer counts again.
    unreview(id) {
      const row = db
        .prepare('UPDATE tickets SET category = model_category, priority = model_priority, reviewed_at = NULL, reviewed_by = NULL WHERE id = ? RETURNING *')
        .get(id);
      return row ? toTicket(row) : null;
    },
    retry(id) {
      const { changes } = db.prepare("UPDATE tickets SET status = 'queued', attempts = 0, error = NULL, urgent = 1 WHERE id = ? AND status = 'failed'").run(id);
      work();
      return changes > 0;
    },
    remove: (id) => statements.remove.run(id).changes > 0,
    removeBatch: (batch) => statements.removeBatch.run(batch).changes,
    removeOlderThan: (days) => db.prepare('DELETE FROM tickets WHERE created_at < ?').run(Date.now() - days * DAY).changes,

    // Runs waiting tickets at once instead of after the pause.
    resume,

    stats() {
      const count = (sql) => db.prepare(`SELECT count(*) AS n FROM tickets t WHERE ${sql}`).get().n;
      const waiting = statements.waiting.get().n;
      const checked = 't.reviewed_at IS NOT NULL AND t.model_category IS NOT NULL';
      const same = 't.category = t.model_category AND t.priority = t.model_priority';
      return {
        total: count('1'),
        needs_review: count(NEEDS_REVIEW),
        waiting,
        failed: count("t.status = 'failed' AND t.reviewed_at IS NULL"),
        seconds_left: secondsPerTicket === null ? null : Math.ceil((waiting * secondsPerTicket) / concurrency),
        model: {
          name: classifier.model,
          available: offlineSince === null,
          offline_since: offlineSince && new Date(offlineSince).toISOString(),
          reason: offlineSince && offlineReason,
        },
        reviewed: {
          total: count('t.reviewed_at IS NOT NULL'),
          checked_model_answers: count(checked),
          model_was_right: count(`${checked} AND ${same}`),
        },
      };
    },
  };
}
