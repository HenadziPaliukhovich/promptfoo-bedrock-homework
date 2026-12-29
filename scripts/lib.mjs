// Shared by the scripts.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';
import { csvLine, parseCsv } from '../src/csv.mjs';
import { parseLabels } from '../src/labels.mjs';

export { CATEGORIES, parseLabels, PRIORITIES } from '../src/labels.mjs';

export const root = fileURLToPath(new URL('..', import.meta.url));

// The provider (id and settings) of a promptfoo config in the project root.
export const readProvider = (config) =>
  load(readFileSync(`${root}/${config}`, 'utf8')).providers[0];

// Throws with a hint if Ollama is not running or the model is not downloaded.
export const checkOllama = (providerId) =>
  createClassifier({ ...modelConfig(), model: providerId.replace(/^ollama:chat:/, '') }).check();

// promptfoo takes {{...}} in a test message for a template and file://... for a
// file. In a ticket both are just text, so tickets of customers travel encoded.
// Only the service's classifier (triage-provider.mjs) can read them.
const ENCODED = 'user_message_base64';
// promptfoo stores a long value of only base64 characters as "[REDACTED]", like a key.
const PREFIX = 'base64:';
export const messageOf = (vars) =>
  vars[ENCODED] === undefined ? vars.user_message : Buffer.from(vars[ENCODED].replace(PREFIX, ''), 'base64').toString();

const RUNS = /\{[{%#]|^\s*(file|package):/;
function refuseTemplates(file) {
  const line = parseCsv(readFileSync(resolve(root, file), 'utf8')).findIndex((row) => row.some((cell) => RUNS.test(cell)));
  if (line >= 0) throw new Error(`${file}: promptfoo would run the text of test ${line} instead of sending it. Use: npm run gate -- --tests ${file}`);
}

function encodeTests(file, output) {
  const [header = [], ...rows] = parseCsv(readFileSync(resolve(root, file), 'utf8'));
  const names = ['user_message', 'expected_category', 'expected_priority'];
  const [message, ...labels] = names.map((name) => header.findIndex((cell) => cell.trim() === name));
  if ([message, ...labels].includes(-1)) throw new Error(`${file} must have the columns ${names.join(', ')}.`);
  const encoded = rows.map((row) => [PREFIX + Buffer.from(row[message] ?? '').toString('base64'), ...labels.map((column) => row[column]?.trim())]);
  writeFileSync(output, [[ENCODED, ...names.slice(1)], ...encoded].map(csvLine).join(''), { mode: 0o600 });
}

// Runs promptfoo's eval. Wrong answers are the result here, not a failure of the command.
// customers: the tests are tickets of customers. They are not run as templates and
// not stored where "promptfoo view" finds them.
export function runEval(config, tests, output, { customers = false } = {}) {
  rmSync(resolve(root, output), { force: true }); // never read the results of an earlier run
  const folder = customers ? mkdtempSync(join(tmpdir(), 'triage-tests-')) : null;
  let file = tests;
  try {
    if (customers) encodeTests(tests, (file = join(folder, 'tests.csv')));
    else refuseTemplates(tests);
    run(config, file, output, customers);
  } finally {
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}
function run(config, tests, output, customers) {
  const { status } = spawnSync(
    process.execPath,
    ['node_modules/promptfoo/dist/src/entrypoint.js', 'eval', '-c', config, '-t', tests, '-o', output, '--no-cache', '--no-share', '--no-table', ...(customers ? ['--no-write'] : [])],
    { cwd: root, stdio: 'inherit', env: { PROMPTFOO_DISABLE_TELEMETRY: '1', PROMPTFOO_DISABLE_UPDATE: '1', ...process.env, PROMPTFOO_FAILED_TEST_EXIT_CODE: '0' } },
  );
  if (status !== 0) throw new Error(`promptfoo failed with exit code ${status}.`);
}

function toResult({ vars, response, error }) {
  const result = {
    message: messageOf(vars),
    expected: { category: vars.expected_category, priority: vars.expected_priority },
    review: response?.metadata?.review,
    confidence: response?.metadata?.confidence,
  };
  // A failed assertion also sets "error"; only a missing output means a failed request.
  if (response?.output === undefined || response.output === null) {
    return { ...result, providerError: response?.error ?? error ?? 'no output' };
  }
  try {
    return { ...result, actual: parseLabels(response.output) };
  } catch (parseError) {
    return { ...result, invalid: parseError.message };
  }
}

export const isRight = ({ expected, actual }) =>
  actual?.category === expected.category && actual.priority === expected.priority;

// The results of a promptfoo JSON output, one group per model and prompt.
export function readResults(file) {
  let rows;
  try {
    rows = JSON.parse(readFileSync(file, 'utf8')).results.results;
  } catch (error) {
    throw new Error(`${file} is not a promptfoo JSON output: ${error.message}`);
  }
  if (rows.length === 0) throw new Error(`${file} has no results, so there is nothing to measure.`);
  const groups = Map.groupBy(rows, ({ provider, prompt }) => `${provider.label || provider.id}, ${prompt.label.split(':')[0]}`);
  return new Map([...groups].map(([name, group]) => [name, group.map(toResult)]));
}
