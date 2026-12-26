// Runs the real commands against a fake Ollama server: no model, no network.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { parseLabels, readProvider, root } from '../scripts/lib.mjs';

const MODEL = readProvider('promptfooconfig.local.yaml').id.replace('ollama:chat:', '');
const BUG = '{"category": "BUG", "priority": "HIGH"}';

const requests = [];
let answer = () => BUG;
let models = [{ name: MODEL }];
let server;
let env;
let home;

before(async () => {
  server = createServer(async (request, response) => {
    if (request.url === '/api/tags') return response.end(JSON.stringify({ models }));
    let body = '';
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body);
    requests.push(parsed);
    return response.end(
      `${JSON.stringify({ message: { role: 'assistant', content: answer(parsed.messages[0].content) }, done: true })}\n`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  home = mkdtempSync(join(tmpdir(), 'classifier-'));
  env = {
    ...process.env,
    OLLAMA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    PROMPTFOO_CONFIG_DIR: home,
    PROMPTFOO_DISABLE_TELEMETRY: '1',
    PROMPTFOO_DISABLE_UPDATE: '1',
  };
});

after(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
});

function run(script, args = [], { input = '', extraEnv = {} } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [join(root, script), ...args],
      { cwd: root, env: { ...env, ...extraEnv } },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
    child.stdin.on('error', () => {}); // the command may exit without reading stdin
    child.stdin.end(input);
  });
}
const classify = (args, options) => run('scripts/classify.mjs', args, options);

test('parseLabels accepts only the exact schema', () => {
  assert.deepEqual(parseLabels(BUG), { category: 'BUG', priority: 'HIGH' });
  for (const bad of [
    `\`\`\`json\n${BUG}\n\`\`\``,
    'BUG',
    'null',
    '{"category": "BUG"}',
    '{"category": "OTHER", "priority": "HIGH"}',
    '{"category": "BUG", "priority": "MEDIUM"}',
    '{"category": "BUG", "priority": "HIGH", "reason": "x"}',
  ]) {
    assert.throws(() => parseLabels(bad), undefined, bad);
  }
});

test('classify sends one message in the prompt and prints the labels', async () => {
  requests.length = 0;
  const message = "It costs $& and $' more";
  const { code, stdout } = await classify([message]);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout), { category: 'BUG', priority: 'HIGH' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, MODEL);
  assert.ok(requests[0].messages[0].content.includes(`Ticket: "${message}"\n`));
});

test('classify reads several messages from a file and from stdin', async () => {
  const file = join(home, 'tickets.txt');
  writeFileSync(file, 'first\r\n\nsecond\n');
  const expected = ['first', 'second'].map((message) => ({ message, category: 'BUG', priority: 'HIGH' }));
  for (const result of [await classify(['--file', file]), await classify([], { input: 'first\nsecond' })]) {
    assert.equal(result.code, 0);
    assert.deepEqual(result.stdout.trim().split('\n').map((line) => JSON.parse(line)), expected);
  }
});

test('classify uses another prompt when asked', async () => {
  requests.length = 0;
  assert.equal((await classify(['--prompt', 'prompt.txt', 'hello'])).code, 0);
  assert.ok(requests[0].messages[0].content.includes('User message: hello\n'));
});

test('classify reports an invalid answer and goes on', async () => {
  answer = (prompt) => (prompt.includes('Ticket: "first"') ? 'Sure! It is a bug.' : BUG);
  const { code, stdout, stderr } = await classify([], { input: 'first\nsecond' });
  answer = () => BUG;
  assert.equal(code, 1);
  assert.equal(JSON.parse(stdout).message, 'second');
  assert.match(stderr, /Not classified: "first": the answer is not JSON/);
});

test('classify explains a missing model, a missing server and wrong options', async () => {
  models = [];
  const noModel = await classify(['x']);
  models = [{ name: MODEL }];
  assert.equal(noModel.code, 2);
  assert.ok(noModel.stderr.includes(`ollama pull ${MODEL}`));

  const noServer = await classify(['x'], { extraEnv: { OLLAMA_BASE_URL: 'http://127.0.0.1:1' } });
  assert.equal(noServer.code, 2);
  assert.match(noServer.stderr, /ollama serve/);

  for (const args of [['--provider', 'other', 'x'], ['two', 'words'], ['--unknown'], ['--file', '/no/such/file']]) {
    assert.equal((await classify(args)).code, 2, args.join(' '));
  }
});

test('summary counts labels, invalid answers and failed requests', async () => {
  const { code, stdout } = await run('scripts/summary.mjs', ['test/fixtures/output.json']);
  assert.equal(code, 1); // one request failed
  assert.match(stdout, /WARNING: 1 of 4 requests failed/);
  assert.match(stdout, /Both labels correct: 1\/3 \(33%\)/);
  assert.match(stdout, /Category correct: {4}2\/3 \(67%\)/);
  assert.match(stdout, /Priority correct: {4}1\/3 \(33%\)/);
  assert.match(stdout, /Invalid answers: {5}1\/3 \(33%\)/);
  assert.match(stdout, /\| BUG +\| +2 \| +0 \| +0 \| +0 \| +0 \| 2\/2 \(100%\) \|/);
  assert.match(stdout, /\| BILLING +\| +0 \| +0 \| +0 \| +0 \| +1 \| +0\/1 \(0%\) \|/);
  assert.match(stdout, /\| HIGH +\| +1 \| +1 \| +0 \| +0 \| +1\/2 \(50%\) \|/);
  assert.match(stdout, /- b\n {2}expected BUG\/HIGH, got BUG\/CRITICAL/);
});

for (const [name, config] of [
  ['local', 'promptfooconfig.local.yaml'],
  ['local.improved', 'promptfooconfig.local.improved.yaml'],
]) {
  test(`eval-local runs both sets with ${config} and prints the summary`, async () => {
    requests.length = 0;
    const { code, stdout, stderr } = await run('scripts/eval-local.mjs', [config, home]);
    assert.equal(code, 0, stderr);
    assert.equal(requests.length, 80);
    // The fake model always answers BUG/HIGH.
    assert.ok(stdout.includes(join(home, `${name}-tests.json`)));
    assert.match(stdout, /Both labels correct: 15\/50 \(30%\)/);
    assert.match(stdout, /Both labels correct: 5\/30 \(17%\)/);
  });
}
