// Shared by the scripts.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';
import { parseLabels } from '../src/labels.mjs';

export { CATEGORIES, parseLabels, PRIORITIES } from '../src/labels.mjs';

export const root = fileURLToPath(new URL('..', import.meta.url));

// The provider (id and settings) of a promptfoo config in the project root.
export const readProvider = (config) =>
  load(readFileSync(`${root}/${config}`, 'utf8')).providers[0];

// Throws with a hint if Ollama is not running or the model is not downloaded.
export const checkOllama = (providerId) =>
  createClassifier({ ...modelConfig(), model: providerId.replace(/^ollama:chat:/, '') }).check();

// Runs promptfoo's eval. Wrong answers are the result here, not a failure of the command.
// keep: also store the results where "promptfoo view" finds them.
export function runEval(config, tests, output, { keep = true } = {}) {
  const { status } = spawnSync(
    process.execPath,
    ['node_modules/promptfoo/dist/src/entrypoint.js', 'eval', '-c', config, '-t', tests, '-o', output, '--no-cache', '--no-share', '--no-table', ...(keep ? [] : ['--no-write'])],
    { cwd: root, stdio: 'inherit', env: { PROMPTFOO_DISABLE_TELEMETRY: '1', PROMPTFOO_DISABLE_UPDATE: '1', ...process.env, PROMPTFOO_FAILED_TEST_EXIT_CODE: '0' } },
  );
  if (status !== 0) process.exit(status ?? 1);
}

function toResult({ vars, response, error }) {
  const result = {
    message: vars.user_message,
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
  const groups = Map.groupBy(rows, ({ provider, prompt }) => `${provider.label || provider.id}, ${prompt.label.split(':')[0]}`);
  return new Map([...groups].map(([name, group]) => [name, group.map(toResult)]));
}
