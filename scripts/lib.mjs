// Shared by classify.mjs, eval-local.mjs and summary.mjs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

export const CATEGORIES = ['BUG', 'BILLING', 'FEATURE', 'QUESTION'];
export const PRIORITIES = ['CRITICAL', 'HIGH', 'LOW'];

export const root = fileURLToPath(new URL('..', import.meta.url));

// The provider (id and settings) of a promptfoo config in the project root.
export const readProvider = (config) =>
  load(readFileSync(`${root}/${config}`, 'utf8')).providers[0];

// Same rule as the is-json assertion in promptfooconfig.holdout.yaml: the whole
// output is JSON with exactly these two keys and allowed values. Throws otherwise.
export function parseLabels(output) {
  let labels = output;
  if (typeof output === 'string') {
    try {
      labels = JSON.parse(output);
    } catch {
      throw new Error(`the answer is not JSON: ${output}`);
    }
  }
  const valid =
    labels !== null &&
    typeof labels === 'object' &&
    Object.keys(labels).sort().join() === 'category,priority' &&
    CATEGORIES.includes(labels.category) &&
    PRIORITIES.includes(labels.priority);
  if (!valid) throw new Error(`the answer does not match the schema: ${JSON.stringify(labels)}`);
  return { category: labels.category, priority: labels.priority };
}

// Throws with a hint if Ollama is not running or the model is not downloaded.
export async function checkOllama(providerId) {
  const model = providerId.replace(/^ollama:chat:/, '');
  const url = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
  let models;
  try {
    const response = await fetch(`${url}/api/tags`);
    ({ models } = await response.json());
  } catch {
    throw new Error(
      `Ollama does not answer at ${url}. Start it with "ollama serve", or set OLLAMA_BASE_URL.`,
    );
  }
  if (!models?.some(({ name }) => name === model)) {
    throw new Error(`The model is not downloaded. Run: ollama pull ${model}`);
  }
}
