// The whole service as a real process, with a fake Ollama. No model needed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { parseCsv } from '../src/csv.mjs';
import { root } from '../scripts/lib.mjs';
import { byKeywords, startFakeOllama } from './fake-ollama.mjs';

const NODE = ['--disable-warning=ExperimentalWarning'];
const PASSWORD = 'a long password';
let ollama;
let folder;
let services = [];

const environment = (extra = {}) => ({
  PATH: process.env.PATH,
  OLLAMA_BASE_URL: ollama.url,
  TRIAGE_DATA_DIR: folder,
  TRIAGE_PORT: '0',
  TRIAGE_PASSWORD: PASSWORD,
  ...extra,
});
const admin = async (...args) =>
  (await promisify(execFile)(process.execPath, [...NODE, join(root, 'src/admin.mjs'), ...args], { env: environment() })).stdout.trim();

async function start(extra) {
  const child = spawn(process.execPath, [...NODE, join(root, 'src/main.mjs')], { env: environment(extra) });
  const service = { child, log: '', exited: new Promise((resolve) => child.on('exit', resolve)) };
  service.stop = (signal = 'SIGTERM') => {
    child.kill(signal);
    return service.exited;
  };
  child.stderr.on('data', (chunk) => (service.log += chunk));
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      service.log += chunk;
      const started = /"event":"started".*?"port":(\d+)/.exec(service.log);
      if (started) resolve(started[1]);
    });
    child.on('exit', () => reject(new Error(service.log)));
  });
  service.url = `http://127.0.0.1:${port}`;
  service.request = async (method, path, { key, cookie, body, headers = {} } = {}) => {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        ...(key && { authorization: `Bearer ${key}` }),
        ...(cookie && { cookie }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: /json/.test(response.headers.get('content-type')) ? JSON.parse(text) : null };
  };
  services.push(service);
  return service;
}
async function until(check) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('It did not happen within 10 s.');
}

before(async () => { ollama = await startFakeOllama(); });
after(() => ollama.close());
let key;
beforeEach(async () => {
  Object.assign(ollama, { reply: byKeywords, delay: 0 });
  ollama.requests.length = 0;
  folder = mkdtempSync(join(tmpdir(), 'triage-'));
  key = (await admin('key', 'add', 'helpdesk')).split(': ')[1];
});
afterEach(async () => {
  await Promise.all(services.map((service) => service.stop('SIGKILL')));
  services = [];
  rmSync(folder, { recursive: true, force: true });
});

test('one ticket is classified, stored and found again', async () => {
  const { request } = await start();
  const { status, body } = await request('POST', '/api/v1/classify', { key, body: { text: ' The invoice is wrong ', external_id: 'Z-1' } });
  assert.equal(status, 200);
  assert.deepEqual(
    { ...body, created_at: null, model: null },
    { id: 1, external_id: 'Z-1', text: 'The invoice is wrong', source: 'api:helpdesk', created_at: null, status: 'done', error: null,
      category: 'BILLING', priority: 'HIGH', needs_review: false, review_reasons: [], model: null, reviewed_at: null, reviewed_by: null },
  );
  assert.deepEqual((await request('GET', '/api/v1/tickets/1', { key })).body, body);
  // The same external_id again: no second ticket and no second question to the model.
  const again = await request('POST', '/api/v1/classify', { key, body: { text: 'Something else', external_id: 'Z-1' } });
  assert.equal(again.body.id, 1);
  assert.equal(ollama.requests.length, 1);
});

test('a slow model: the caller gets 202 and finds the answer later', async () => {
  ollama.delay = 1500;
  const { request } = await start();
  const { status, body } = await request('POST', '/api/v1/classify', { key, body: { text: 'slow', wait_seconds: 0 } });
  assert.equal(status, 202);
  assert.equal(body.category, null);
  await until(async () => (await request('GET', `/api/v1/tickets/${body.id}`, { key })).body.status === 'done');
});

test('a batch goes through the queue, single tickets overtake it, and it can be undone', async () => {
  ollama.delay = 50;
  const { request } = await start();
  const texts = Array.from({ length: 10 }, (_, i) => ({ text: `broken ${i}`, external_id: i < 2 ? 'same' : `id-${i}` }));
  const batch = await request('POST', '/api/v1/tickets', { key, body: { tickets: texts } });
  assert.equal(batch.status, 202);
  assert.equal(batch.body.created, 9);
  assert.equal(batch.body.tickets[1].id, batch.body.tickets[0].id);
  await request('POST', '/api/v1/classify', { key, body: { text: 'urgent one' } });
  assert.ok(ollama.requests.length < 5, 'the single ticket waited for the whole batch');
  await until(async () => (await request('GET', '/api/v1/status', { key })).body.waiting === 0);
  assert.equal((await request('GET', '/api/v1/tickets?limit=4&offset=8', { key })).body.tickets.length, 2);
  assert.deepEqual((await request('DELETE', `/api/v1/batches/${batch.body.batch}`, { key })).body, { deleted: 9 });
  assert.equal((await request('GET', '/api/v1/tickets', { key })).body.total, 1);
});

test('wrong requests are refused with a reason', async () => {
  const { request } = await start({ TRIAGE_MAX_QUEUE: '3' });
  const post = (path, body, options) => request('POST', path, { key, body, ...options });
  const cases = [
    [await post('/api/v1/classify', '{'), 400, /not valid JSON/],
    [await post('/api/v1/classify', '[]'), 400, /must be a JSON object/],
    [await post('/api/v1/classify', {}), 400, /"text"/],
    [await post('/api/v1/classify', { text: '  ' }), 400, /"text"/],
    [await post('/api/v1/classify', { text: 'a'.repeat(20_001) }), 400, /limit is 20000/],
    [await post('/api/v1/classify', { text: 'a', txt: 'b' }), 400, /Unknown field "txt"/],
    [await post('/api/v1/classify', { text: 'a', external_id: 5 }), 400, /external_id/],
    [await post('/api/v1/classify', { text: 'a', wait_seconds: 1000 }), 400, /wait_seconds/],
    [await post('/api/v1/tickets', { tickets: [] }), 400, /1 to 1000/],
    [await post('/api/v1/tickets', { tickets: Array(1001).fill({ text: 'a' }) }), 400, /1 to 1000/],
    [await post('/api/v1/tickets', { tickets: [{ text: 'a' }, { text: '' }] }), 400, /tickets\[1\]/],
    [await post('/api/v1/tickets', { tickets: Array(9).fill({ text: 'a' }) }), 429, /waiting/],
    [await post('/api/v1/tickets', JSON.stringify({ tickets: [{ text: 'a'.repeat(9 * 1024 * 1024) }] })), 413, /8 MB/],
    [await post('/api/v1/classify', { text: 'a' }, { headers: { 'content-type': 'text/plain' } }), 415, /application\/json/],
    [await request('GET', '/api/v1/tickets?priority=URGENT', { key }), 400, /priority/],
    [await request('GET', '/api/v1/tickets?limit=1e9', { key }), 400, /limit/],
    [await request('GET', '/api/v1/tickets/99', { key }), 404, /no such ticket/],
    [await request('PATCH', '/api/v1/tickets/99', { key, body: { category: 'BUG', priority: 'LOW' } }), 404, /no such ticket/],
    [await request('PATCH', '/api/v1/tickets/99', { key, body: { category: 'SPAM', priority: 'LOW' } }), 400, /category/],
    [await request('GET', '/api/v1/other', { key }), 404, /no such address/],
    [await request('PUT', '/api/v1/tickets/1', { key }), 405, /method/],
  ];
  for (const [response, status, message] of cases) {
    assert.equal(response.status, status, response.text);
    assert.match(response.body.error.message, message);
  }
  assert.equal((await request('GET', '/api/v1/tickets', { key })).body.total, 0, 'a refused batch leaves nothing behind');
});

test('nothing is open without a key or a session', async () => {
  const { request } = await start();
  for (const [method, path] of [
    ['GET', '/api/v1/status'], ['GET', '/api/v1/tickets'], ['GET', '/api/v1/tickets.csv'], ['GET', '/api/v1/test-cases.csv'],
    ['GET', '/api/v1/tickets/1'], ['PATCH', '/api/v1/tickets/1'], ['DELETE', '/api/v1/tickets/1'], ['POST', '/api/v1/tickets/1/retry'],
    ['DELETE', '/api/v1/tickets/1/review'], ['DELETE', '/api/v1/batches/00000000-0000-0000-0000-000000000000'],
    ['POST', '/api/v1/classify'], ['POST', '/api/v1/tickets'], ['POST', '/api/v1/password'], ['POST', '/api/v1/queue/resume'],
  ]) {
    assert.equal((await request(method, path)).status, 401, path);
    assert.equal((await request(method, path, { key: 'triage_wrong' })).status, 401, path);
    assert.equal((await request(method, path, { cookie: 'triage_session=wrong' })).status, 401, path);
  }
  await admin('key', 'remove', 'helpdesk');
  assert.equal((await request('GET', '/api/v1/status', { key })).status, 401, 'a removed key works no longer');
});

test('people sign in, change the password and sign out', async () => {
  await admin('user', 'add', 'Anna');
  const { request } = await start({ TRIAGE_HTTPS: '1' });
  const logIn = (password) => request('POST', '/api/v1/login', { body: { name: 'anna', password } });
  assert.equal((await logIn('wrong')).status, 401);
  const first = await logIn(PASSWORD);
  assert.match(first.headers.get('set-cookie'), /^triage_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure$/);
  assert.match(first.headers.get('strict-transport-security'), /max-age/);
  assert.match(first.headers.get('content-security-policy'), /default-src 'none'/);
  const cookie = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('GET', '/api/v1/status', { cookie })).body.user, 'Anna');
  const foreign = await request('POST', '/api/v1/classify', { cookie, body: { text: 'x' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(foreign.status, 403);

  const change = (current, password) => request('POST', '/api/v1/password', { cookie, body: { current, password } });
  assert.equal((await change('wrong', 'another password')).status, 400);
  assert.equal((await change(PASSWORD, 'short')).status, 400);
  const changed = await change(PASSWORD, 'another password');
  assert.equal(changed.status, 204);
  assert.equal((await request('GET', '/api/v1/status', { cookie })).status, 401, 'the old session has ended');
  const renewed = changed.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('GET', '/api/v1/status', { cookie: renewed })).status, 200);
  await request('POST', '/api/v1/logout', { cookie: renewed });
  assert.equal((await request('GET', '/api/v1/status', { cookie: renewed })).status, 401);

  const parallel = await Promise.all(Array.from({ length: 15 }, () => logIn('wrong')));
  assert.equal(parallel.filter(({ status }) => status === 401).length, 10);
  const blocked = await logIn('another password');
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('spaces around a name do not give more attempts', async () => {
  await admin('user', 'add', 'anna');
  const { request } = await start({ TRIAGE_TRUST_PROXY: '1' });
  const statuses = [];
  for (let i = 0; i < 24; i += 1) {
    const name = `${' '.repeat(i)}anna`;
    statuses.push((await request('POST', '/api/v1/login', { body: { name, password: 'wrong' }, headers: { 'x-forwarded-for': `10.0.0.${i}` } })).status);
  }
  assert.deepEqual(statuses, [...Array(20).fill(401), ...Array(4).fill(429)]);
});

test('a person corrects tickets, and the corrections become test cases', async () => {
  const { request } = await start();
  const add = async (text) => (await request('POST', '/api/v1/classify', { key, body: { text } })).body;
  const review = (id, category, priority) => request('PATCH', `/api/v1/tickets/${id}`, { key, body: { category, priority } });
  const wrong = await add('My "payment"\nis broken');
  const right = await add('=1+1 There is a typo');
  await add('Not reviewed');
  const { body } = await review(wrong.id, 'FEATURE', 'CRITICAL');
  assert.equal(body.priority, 'LOW', 'feature requests are always LOW');
  assert.equal(body.reviewed_by, 'helpdesk');
  assert.equal(body.model.category, 'BILLING', 'the answer of the model is kept');
  await review(right.id, 'BUG', 'LOW');

  assert.deepEqual((await request('GET', '/api/v1/status', { key })).body.reviewed, { total: 2, checked_model_answers: 2, model_was_right: 1 });
  const cases = await request('GET', '/api/v1/test-cases.csv', { key });
  assert.equal(cases.text, 'user_message,expected_category,expected_priority\n"My ""payment"" is broken",FEATURE,LOW\n"=1+1 There is a typo",BUG,LOW\n');
  assert.equal((await request('GET', '/api/v1/test-cases.csv?only=corrected', { key })).text.split('\n').length, 3);

  const rows = parseCsv((await request('GET', '/api/v1/tickets.csv?view=reviewed', { key })).text);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].at(-1), 'My "payment"\nis broken');
  assert.equal(rows[2].at(-1), "'=1+1 There is a typo", 'a spreadsheet must not run it as a formula');

  const undone = await request('DELETE', `/api/v1/tickets/${wrong.id}/review`, { key });
  assert.equal(undone.body.category, 'BILLING');
  assert.equal(undone.body.reviewed_at, null);
});

test('lists are filtered, searched in any language and sorted by priority', async () => {
  const { request } = await start();
  for (const text of ['a typo here', 'ОПЛАТА не проходит', 'everyone is blocked', 'where is it?']) await request('POST', '/api/v1/classify', { key, body: { text } });
  const list = async (query) => (await request('GET', `/api/v1/tickets?${query}`, { key })).body.tickets.map(({ text }) => text);
  assert.deepEqual(await list('sort=priority'), ['everyone is blocked', 'ОПЛАТА не проходит', 'where is it?', 'a typo here']);
  assert.deepEqual(await list(`q=${encodeURIComponent('оплата')}`), ['ОПЛАТА не проходит']);
  assert.deepEqual(await list('category=BUG&priority=LOW'), ['a typo here']);
  assert.deepEqual(await list('q=%25'), []);
});

test('the queue survives a missing model, a crash and a restart', async () => {
  ollama.models = [];
  ollama.reply = () => ({ status: 404 });
  let service = await start();
  assert.equal((await service.request('GET', '/healthz')).status, 200);
  assert.equal((await service.request('GET', '/readyz')).status, 503);
  const { body } = await service.request('POST', '/api/v1/tickets', { key, body: { tickets: [{ text: 'one' }, { text: 'two' }] } });
  await until(async () => !(await service.request('GET', '/api/v1/status', { key })).body.model.available);
  assert.equal((await service.request('GET', '/api/v1/status', { key })).body.waiting, 2);

  // The model comes back, and the process is killed in the middle of a ticket.
  Object.assign(ollama, { reply: byKeywords, delay: 1000 });
  await service.request('POST', '/api/v1/queue/resume', { key });
  await until(async () => (await service.request('GET', `/api/v1/tickets/${body.tickets[0].id}`, { key })).body.status === 'running');
  await service.stop('SIGKILL');

  service = await start();
  await until(() => ollama.requests.length > 0);
  assert.equal(await service.stop('SIGTERM'), 0, 'stops cleanly while the model works');
  ollama.delay = 0;
  service = await start();
  await until(async () => (await service.request('GET', '/api/v1/status', { key })).body.waiting === 0);
  assert.equal((await service.request('GET', '/api/v1/tickets?status=done', { key })).body.total, 2);
  ollama.models = [{ name: ollama.requests[0].model }];
});

test('a ticket that the model cannot answer does not block the others', async () => {
  ollama.reply = (text) => (text === 'poison' ? { status: 500 } : 'BUG/LOW');
  const { request } = await start();
  await request('POST', '/api/v1/tickets', { key, body: { tickets: [{ text: 'poison' }, { text: 'fine' }] } });
  await until(async () => (await request('GET', '/api/v1/status', { key })).body.waiting === 0);
  assert.equal(ollama.requests.length, 4, 'three attempts and the other ticket');
  const { tickets } = (await request('GET', '/api/v1/tickets?view=review', { key })).body;
  assert.deepEqual(tickets.map(({ text, status }) => [text, status]), [['poison', 'failed']]);
  ollama.reply = byKeywords;
  assert.equal((await request('POST', `/api/v1/tickets/${tickets[0].id}/retry`, { key })).status, 202);
  await until(async () => (await request('GET', '/api/v1/tickets/1', { key })).body.status === 'done');
  assert.equal((await request('POST', '/api/v1/tickets/1/retry', { key })).status, 409);
});

test('a model that fails on everything stops the queue instead of failing every ticket', async () => {
  ollama.reply = () => ({ status: 500 });
  const { request } = await start();
  await request('POST', '/api/v1/tickets', { key, body: { tickets: Array.from({ length: 20 }, (_, i) => ({ text: `ticket ${i}` })) } });
  const status = async () => (await request('GET', '/api/v1/status', { key })).body;
  await until(async () => !(await status()).model.available);
  const { failed, waiting, model } = await status();
  assert.deepEqual({ failed, waiting }, { failed: 1, waiting: 19 });
  assert.match(model.reason, /status 500/);
  ollama.reply = byKeywords;
  await request('POST', '/api/v1/queue/resume', { key });
  await until(async () => (await status()).waiting === 0);
  assert.equal((await status()).failed, 1);
  assert.equal((await status()).model.available, true);
});

test('several bad tickets in a row do not stop the queue', async () => {
  ollama.reply = (text) => (text.startsWith('poison') ? { status: 400 } : 'BUG/LOW');
  const { request } = await start();
  await request('POST', '/api/v1/tickets', { key, body: { tickets: ['poison 1', 'poison 2', 'poison 3', 'fine'].map((text) => ({ text })) } });
  await until(async () => (await request('GET', '/api/v1/status', { key })).body.waiting === 0);
  assert.equal((await request('GET', '/api/v1/tickets?status=failed', { key })).body.total, 3);
  assert.equal((await request('GET', '/api/v1/status', { key })).body.model.available, true);
});

test('a decision made while the model works is kept', async () => {
  ollama.delay = 500;
  const { request } = await start();
  await request('POST', '/api/v1/tickets', { key, body: { tickets: [{ text: 'broken' }] } });
  await request('PATCH', '/api/v1/tickets/1', { key, body: { category: 'QUESTION', priority: 'LOW' } });
  await until(async () => (await request('GET', '/api/v1/tickets/1', { key })).body.status === 'done');
  const { body } = await request('GET', '/api/v1/tickets/1', { key });
  assert.equal(body.category, 'QUESTION');
  assert.equal(body.model.category, 'BUG');
});

test('ticket text, search words and secrets never reach the log', async () => {
  await admin('user', 'add', 'anna');
  ollama.reply = (text) => (text.includes('fail') ? { status: 500 } : 'BUG/LOW');
  const service = await start();
  const { request } = service;
  await request('POST', '/api/v1/classify', { key, body: { text: 'geheim1 fail', external_id: 'geheim1' } });
  await request('GET', '/api/v1/tickets?q=geheim2', { key });
  await request('GET', '/api/v1/geheim3', { key });
  await request('POST', '/api/v1/login', { body: { name: 'geheim4', password: 'geheim5' } });
  await request('POST', '/api/v1/classify', { key, body: '{"text": "geheim6' });
  await service.stop();
  assert.match(service.log, /"event":"not classified"/);
  assert.doesNotMatch(service.log, /geheim/);
  assert.ok(!service.log.includes(key) && !service.log.includes(PASSWORD));
  for (const line of service.log.trim().split('\n')) JSON.parse(line);
});

test('old tickets are deleted, and also from the file', async () => {
  let service = await start();
  for (const text of ['ancient words', 'fresh words']) await service.request('POST', '/api/v1/classify', { key, body: { text } });
  await service.stop();
  const db = new DatabaseSync(join(folder, 'triage.db'));
  db.prepare("UPDATE tickets SET created_at = ? WHERE text LIKE 'ancient%'").run(Date.now() - 31 * 24 * 60 * 60 * 1000);
  db.close();
  service = await start({ TRIAGE_RETENTION_DAYS: '30' });
  await until(() => service.log.includes('old tickets deleted'));
  await service.stop();
  const content = readFileSync(join(folder, 'triage.db'), 'latin1');
  assert.ok(content.includes('fresh words') && !content.includes('ancient words'));
});

test('backup and restore', async () => {
  let service = await start();
  await until(() => service.log.includes('backup written'));
  await service.request('POST', '/api/v1/classify', { key, body: { text: 'before the backup' } });
  const file = await admin('backup');
  await service.request('POST', '/api/v1/classify', { key, body: { text: 'after the backup' } });
  await assert.rejects(admin('restore', file), /in use/);
  await service.stop();
  writeFileSync(join(folder, 'broken.db'), 'not a database');
  await assert.rejects(admin('restore', join(folder, 'broken.db')), /cannot be restored/);
  // A destroyed database must not stand in the way of a restore.
  writeFileSync(join(folder, 'triage.db'), 'destroyed'.repeat(1000));
  assert.match(await admin('restore', file), /1 tickets, 0 reviewed/);
  assert.ok(readdirSync(folder).some((name) => name.includes('before-restore')));
  service = await start();
  const { tickets } = (await service.request('GET', '/api/v1/tickets', { key })).body;
  assert.deepEqual(tickets.map(({ text }) => text), ['before the backup']);
});

test('a restore that fails half-way keeps the current database', async () => {
  const service = await start();
  await service.request('POST', '/api/v1/tickets', { key, body: { tickets: Array(100).fill({ text: 'a'.repeat(20_000) }) } });
  const file = await admin('backup');
  await service.request('POST', '/api/v1/tickets', { key, body: { tickets: [{ text: 'newest' }] } });
  await service.stop();
  // The largest file that the process may write is 500 KB: like a full disk.
  const command = `ulimit -f 500; trap '' XFSZ; exec "$0" "$@"`;
  await assert.rejects(
    promisify(execFile)('bash', ['-c', command, process.execPath, ...NODE, join(root, 'src/admin.mjs'), 'restore', file], { env: environment() }),
    /nothing was changed/,
  );
  const db = new DatabaseSync(join(folder, 'triage.db'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM tickets').get().n, 101);
  db.close();
  assert.ok(!existsSync(join(folder, 'triage.db.new')));
});

test('a wrong setting or a database of a newer version stops the start', async () => {
  await assert.rejects(start({ TRIAGE_PORT: 'http' }), /TRIAGE_PORT must be a whole number/);
  const db = new DatabaseSync(join(folder, 'triage.db'));
  db.exec('PRAGMA user_version = 99');
  db.close();
  await assert.rejects(start(), /newer version/);
});
