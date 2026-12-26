// HTTP: the JSON API under /api/v1 and the web page. No framework.
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { Readable } from 'node:stream';
import { createLimiter, MIN_PASSWORD, SESSION_MS } from './auth.mjs';
import { csvLine, TEST_CASE_HEADER, testCaseLine } from './csv.mjs';
import { CATEGORIES, PRIORITIES } from './labels.mjs';
import { MAX_TEXT, PAGE, QueueFull } from './tickets.mjs';

const MAX_BODY = 8 * 1024 * 1024;
export const MAX_BATCH = 1000;
const MAX_WAIT = 120;
const COOKIE = 'triage_session';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    Object.assign(this, { status, code, headers });
  }
}
const invalid = (message) => new HttpError(400, 'invalid_request', message);

const page = (name, type) => ({ type, body: readFileSync(new URL(name, import.meta.url)) });
const JS = 'text/javascript; charset=utf-8';
const FILES = {
  '/': page('./public/index.html', 'text/html; charset=utf-8'),
  '/app.js': page('./public/app.js', JS),
  '/csv.mjs': page('./csv.mjs', JS),
  '/app.css': page('./public/app.css', 'text/css; charset=utf-8'),
  '/icon.svg': page('./public/icon.svg', 'image/svg+xml'),
};

async function readJson(request) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'unsupported_media_type', 'Send JSON with the header Content-Type: application/json.');
  }
  const tooLarge = new HttpError(413, 'too_large', `The request is larger than ${MAX_BODY / 1024 / 1024} MB. Send fewer tickets at once.`, { connection: 'close' });
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    // Read on for a while without keeping it: a client that is still sending
    // would see a broken connection instead of the answer.
    if (size > 8 * MAX_BODY) throw tooLarge;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) throw tooLarge;
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw invalid('The body is not valid JSON in UTF-8.');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid('The body must be a JSON object.');
  return body;
}

function only(object, names, where = 'the body') {
  const unknown = Object.keys(object).find((name) => !names.includes(name));
  if (unknown !== undefined) throw invalid(`Unknown field "${unknown.slice(0, 50)}" in ${where}. Allowed: ${names.join(', ')}.`);
}

function readTicket(item, where) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw invalid(`${where} must be an object with a "text".`);
  only(item, ['text', 'external_id', ...(where === 'the body' ? ['wait_seconds'] : [])], where);
  const { text, external_id: externalId } = item;
  if (typeof text !== 'string' || text.trim() === '') throw invalid(`${where}: "text" must be a string that is not empty.`);
  if (text.length > MAX_TEXT) throw invalid(`${where}: "text" has ${text.length} characters, the limit is ${MAX_TEXT}.`);
  if (externalId !== undefined && externalId !== null && (typeof externalId !== 'string' || !/^\S(.{0,198}\S)?$/u.test(externalId))) {
    throw invalid(`${where}: "external_id" must be a string of 1 to 200 characters without spaces around it.`);
  }
  // Lone surrogates cannot be stored as UTF-8.
  return { text: text.trim().toWellFormed(), externalId: externalId?.toWellFormed() };
}

const oneOf = (value, allowed, name) => {
  if (!allowed.includes(value)) throw invalid(`"${name}" must be one of: ${allowed.join(', ')}.`);
  return value;
};
const integer = (value, name, min, max, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw invalid(`"${name}" must be a whole number from ${min} to ${max}.`);
  return number;
};

function readFilter(query) {
  const names = ['view', 'status', 'category', 'priority', 'source', 'days', 'q', 'sort', 'offset', 'limit'];
  const unknown = [...query.keys()].find((name) => !names.includes(name));
  if (unknown !== undefined) throw invalid(`Unknown parameter "${unknown.slice(0, 50)}". Allowed: ${names.join(', ')}.`);
  const get = (name, allowed) => (query.get(name) ? oneOf(query.get(name), allowed, name) : undefined);
  return {
    filter: {
      view: get('view', ['all', 'review', 'reviewed', 'corrected', 'waiting']),
      status: get('status', ['queued', 'running', 'done', 'failed']),
      category: get('category', CATEGORIES),
      priority: get('priority', PRIORITIES),
      source: query.get('source') || undefined,
      days: integer(query.get('days'), 'days', 1, 3650),
      q: query.get('q')?.trim().slice(0, 200) || undefined,
    },
    sort: get('sort', ['newest', 'oldest', 'priority']),
    offset: integer(query.get('offset'), 'offset', 0, 1e9, 0),
    limit: integer(query.get('limit'), 'limit', 1, 200, PAGE),
  };
}

export function createServer({ config, db, auth, tickets, classifier, log }) {
  const byAddress = createLimiter(10, 15 * 60 * 1000);
  const byName = createLimiter(20, 15 * 60 * 1000);

  const address = (request) =>
    (config.trustProxy && request.headers['x-forwarded-for']?.split(',').at(-1).trim()) || request.socket.remoteAddress;

  const cookie = (value, seconds) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${config.secure ? '; Secure' : ''}`;
  const readCookie = (request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1];

  // Who sends the request: a program with an API key or a person with a session.
  function identify(request, headers) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (bearer !== undefined) {
      const key = auth.apiKey(bearer);
      if (!key) throw new HttpError(401, 'unauthorized', 'The API key is not valid.');
      return { name: key.name, source: `api:${key.name}` };
    }
    const token = readCookie(request);
    const session = token && auth.session(token);
    if (!session) {
      throw new HttpError(401, 'unauthorized', 'Sign in, or send an API key in the header Authorization: Bearer <key>.');
    }
    // Browsers send this header with every request that changes something.
    if (!['GET', 'HEAD'].includes(request.method) && !['same-origin', undefined].includes(request.headers['sec-fetch-site'])) {
      throw new HttpError(403, 'forbidden', 'This request came from another site.');
    }
    if (session.renewed) headers['set-cookie'] = cookie(token, SESSION_MS / 1000);
    return { name: session.name, source: 'web', user: session };
  }

  const ticketOr404 = (ticket) => {
    if (!ticket) throw new HttpError(404, 'not_found', 'There is no such ticket. It may have been deleted.');
    return ticket;
  };

  function add(items, options) {
    try {
      return tickets.add(items, options);
    } catch (error) {
      if (!(error instanceof QueueFull)) throw error;
      throw new HttpError(429, 'queue_full', `More than ${config.maxQueue} tickets would be waiting. Try again later.`, { 'retry-after': '60' });
    }
  }

  function* ticketsCsv(filter, sort) {
    yield '\uFEFF'; // Excel needs the mark to read UTF-8
    yield csvLine(['id', 'external_id', 'created_at', 'category', 'priority', 'status', 'needs_review', 'review_reasons',
      'model_category', 'model_priority', 'confidence', 'reviewed_by', 'reviewed_at', 'text']);
    for (const t of tickets.each(filter, sort)) {
      yield csvLine([t.id, t.external_id, t.created_at, t.category, t.priority, t.status, t.needs_review ? 'yes' : 'no',
        t.review_reasons.join(' '), t.model?.category, t.model?.priority, t.model?.confidence?.toFixed(3), t.reviewed_by, t.reviewed_at, t.text]);
    }
  }
  // Only what a person has decided. The same message is written once.
  function* testCases(filter) {
    yield TEST_CASE_HEADER;
    const seen = new Set();
    for (const ticket of tickets.each(filter)) {
      const line = testCaseLine(ticket);
      const message = line.slice(0, line.lastIndexOf('"'));
      if (!seen.has(message)) yield line;
      seen.add(message);
    }
  }
  const download = (name, rows) => ({
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"` },
    stream: Readable.from(rows, { objectMode: false }),
  });

  // [method, path, handler, open to everyone]. Path parameters are numbers or batch ids.
  const routes = [
    ['GET', '/healthz', () => ({ body: { status: 'ok', version } }), true],
    ['GET', '/readyz', async () => {
      db.prepare('SELECT 1').get();
      try {
        await classifier.check();
        return { body: { status: 'ready' } };
      } catch (error) {
        log('warn', 'not ready', { error: error.message });
        return { status: 503, body: { status: 'model_unavailable' } };
      }
    }, true],

    ['POST', '/api/v1/login', async ({ request, headers }) => {
      const body = await readJson(request);
      const { password } = body;
      if (typeof body.name !== 'string' || typeof password !== 'string' || body.name.length > 200 || password.length > 200) throw invalid('Send "name" and "password".');
      const name = body.name.trim(); // before it is counted: one limit for one user
      const keys = [[byAddress, address(request)], [byName, name.toLowerCase()]];
      const wait = Math.max(...keys.map(([limiter, key]) => limiter.wait(key)));
      if (wait > 0) {
        throw new HttpError(429, 'too_many_attempts', `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} min.`, { 'retry-after': String(wait) });
      }
      // Counted before the check, so that parallel attempts cannot slip through.
      for (const [limiter, key] of keys) limiter.fail(key);
      const session = await auth.logIn(name, password);
      if (!session) {
        log('warn', 'login failed', { address: address(request) });
        throw new HttpError(401, 'wrong_login', 'The name or the password is wrong.');
      }
      for (const [limiter, key] of keys) limiter.clear(key);
      headers['set-cookie'] = cookie(session.token, SESSION_MS / 1000);
      return { body: { name: session.name } };
    }, true],
    ['POST', '/api/v1/logout', ({ request, headers }) => {
      const token = readCookie(request);
      if (token) auth.logOut(token);
      headers['set-cookie'] = cookie('', 0);
      return { status: 204 };
    }, true],
    // The sign-in page tells the first visitor how to create a user.
    ['GET', '/api/v1/setup', () => ({ body: { has_users: auth.hasUsers() } }), true],

    ['POST', '/api/v1/password', async ({ request, headers, who }) => {
      if (!who.user) throw new HttpError(403, 'forbidden', 'Only a signed-in person has a password.');
      const { current, password } = await readJson(request);
      if (typeof current !== 'string' || typeof password !== 'string' || current.length > 200) throw invalid('Send "current" and "password".');
      if (password.length < MIN_PASSWORD || password.length > 200) throw invalid(`The new password must have ${MIN_PASSWORD} to 200 characters.`);
      const key = who.name.toLowerCase();
      if (byName.wait(key) > 0) throw new HttpError(429, 'too_many_attempts', 'Too many failed attempts. Try again later.');
      byName.fail(key);
      const checked = await auth.logIn(who.name, current);
      if (!checked) throw new HttpError(400, 'wrong_password', 'The current password is wrong.');
      byName.clear(key);
      await auth.setPassword(who.name, password); // ends all sessions, also on other devices
      headers['set-cookie'] = cookie((await auth.logIn(who.name, password)).token, SESSION_MS / 1000);
      return { status: 204 };
    }],

    ['GET', '/api/v1/status', ({ who }) => ({
      body: { version, user: who.name, retention_days: config.retentionDays, limits: { text: MAX_TEXT, batch: MAX_BATCH }, ...tickets.stats() },
    })],

    // One ticket, answered in the same request if the model is fast enough.
    ['POST', '/api/v1/classify', async ({ request, response, who }) => {
      const body = await readJson(request);
      const item = readTicket(body, 'the body');
      const seconds = integer(body.wait_seconds, 'wait_seconds', 0, MAX_WAIT, 60);
      const { tickets: [ticket] } = add([item], { source: who.source, urgent: true });
      const gone = new AbortController();
      response.on('close', () => gone.abort());
      const result = await tickets.wait(ticket.id, seconds * 1000, gone.signal);
      return { status: ['done', 'failed'].includes(result?.status) ? 200 : 202, body: ticketOr404(result) };
    }],
    ['POST', '/api/v1/tickets', async ({ request, who }) => {
      const body = await readJson(request);
      only(body, ['tickets']);
      const { tickets: items } = body;
      if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BATCH) throw invalid(`"tickets" must be a list of 1 to ${MAX_BATCH} tickets.`);
      const { batch, tickets: rows } = add(items.map((item, i) => readTicket(item, `tickets[${i}]`)), { source: who.source });
      return {
        status: 202,
        body: { batch, created: rows.filter(({ created }) => created).length, tickets: rows.map(({ id, external_id, status, created }) => ({ id, external_id, status, created })) },
      };
    }],
    ['GET', '/api/v1/tickets', ({ query }) => {
      const { filter, sort, offset, limit } = readFilter(query);
      return { body: { offset, limit, ...tickets.list(filter, { sort, offset, limit }) } };
    }],
    ['GET', '/api/v1/tickets.csv', ({ query }) => {
      const { filter, sort } = readFilter(query);
      return download('tickets', ticketsCsv(filter, sort));
    }],
    ['GET', '/api/v1/test-cases.csv', ({ query }) => {
      const only = query.get('only') ? oneOf(query.get('only'), ['corrected', 'reviewed'], 'only') : 'reviewed';
      return download('test-cases', testCases({ view: only }));
    }],
    ['GET', '/api/v1/tickets/:id', ({ id }) => ({ body: ticketOr404(tickets.get(id)) })],
    ['PATCH', '/api/v1/tickets/:id', async ({ request, id, who }) => {
      const body = await readJson(request);
      only(body, ['category', 'priority']);
      oneOf(body.category, CATEGORIES, 'category');
      oneOf(body.priority, PRIORITIES, 'priority');
      return { body: ticketOr404(tickets.review(id, body, who.name)) };
    }],
    ['DELETE', '/api/v1/tickets/:id/review', ({ id }) => ({ body: ticketOr404(tickets.unreview(id)) })],
    ['POST', '/api/v1/tickets/:id/retry', ({ id }) => {
      ticketOr404(tickets.get(id));
      if (!tickets.retry(id)) throw new HttpError(409, 'not_failed', 'Only a failed ticket can be classified again.');
      return { status: 202, body: tickets.get(id) };
    }],
    ['DELETE', '/api/v1/tickets/:id', ({ id }) => {
      if (!tickets.remove(id)) ticketOr404(null);
      return { status: 204 };
    }],
    ['DELETE', '/api/v1/batches/:id', ({ id }) => ({ body: { deleted: tickets.removeBatch(id) } })],
    ['POST', '/api/v1/queue/resume', () => {
      tickets.resume();
      return { status: 202, body: {} };
    }],
  ].map(([method, path, handle, open = false]) => ({
    method,
    path,
    handle,
    open,
    pattern: new RegExp(`^${path.replace('/batches/:id', '/batches/([0-9a-f-]{36})').replace(':id', '(\\d{1,15})')}$`),
  }));

  async function answer(request, headers, context) {
    const url = URL.parse(request.url, 'http://localhost');
    if (!url) throw invalid('The address is not valid.');
    if (['GET', 'HEAD'].includes(request.method) && Object.hasOwn(FILES, url.pathname)) {
      const { type, body } = FILES[url.pathname];
      headers['content-type'] = type;
      headers['cache-control'] = 'no-cache';
      context.route = url.pathname;
      return { body };
    }
    const found = routes.filter(({ pattern }) => pattern.test(url.pathname));
    if (found.length === 0) throw new HttpError(404, 'not_found', 'There is no such address.');
    const route = found.find(({ method }) => method === request.method);
    if (!route) throw new HttpError(405, 'method_not_allowed', 'This address does not support the method.', { allow: found.map(({ method }) => method).join(', ') });
    context.route = route.path;
    const who = route.open ? null : identify(request, headers);
    context.who = who?.source === 'web' ? who.name : who?.source;
    const id = route.pattern.exec(url.pathname)[1];
    return route.handle({ request, response: context.response, headers, who, query: url.searchParams, id: /^\d+$/.test(id) ? Number(id) : id });
  }

  const server = createHttpServer(async (request, response) => {
    const started = performance.now();
    const context = { response, route: 'unknown' };
    // No address, search text or body in the log: they can contain ticket text.
    response.on('close', () => {
      if (context.route === '/healthz') return;
      log('info', 'request', { method: request.method, route: context.route, status: response.statusCode, ms: Math.round(performance.now() - started), who: context.who });
    });
    const headers = {
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      ...(config.secure && { 'strict-transport-security': 'max-age=31536000' }),
    };
    try {
      const { status = 200, body, headers: more, stream } = await answer(request, headers, context);
      Object.assign(headers, more);
      if (stream) {
        response.writeHead(status, headers);
        stream.on('error', (error) => {
          log('error', 'download failed', { error: error.message });
          response.destroy();
        });
        response.on('close', () => stream.destroy());
        return void stream.pipe(response);
      }
      if (body !== undefined && !Buffer.isBuffer(body)) headers['content-type'] = 'application/json; charset=utf-8';
      response.writeHead(status, headers).end(body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    } catch (error) {
      if (response.destroyed) return;
      const known = error instanceof HttpError;
      if (!known) log('error', 'request failed', { route: context.route, error: error.stack });
      const { status, code, message } = known ? error : { status: 500, code: 'internal', message: 'Something went wrong. The server log has the details.' };
      response.writeHead(status, { ...headers, ...error.headers, 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: { code, message } }));
    }
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  return server;
}
