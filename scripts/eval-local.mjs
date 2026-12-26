// Runs test sets on the local model and prints the summary. No paid calls.
// Usage: node scripts/eval-local.mjs [promptfoo config] [output folder] [test sets]
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { checkOllama, readProvider, root, runEval } from './lib.mjs';

const [config = 'promptfooconfig.local.yaml', folder = 'results', ...sets] = process.argv.slice(2);
const { id } = readProvider('promptfooconfig.local.yaml');

try {
  await checkOllama(id);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const name = basename(config, '.yaml').replace('promptfooconfig.', '');
const outputs = (sets.length > 0 ? sets : ['tests.csv', 'tests-holdout.csv']).map((tests) => {
  const output = `${folder}/${name}-${basename(tests, '.csv')}.json`;
  try {
    runEval(config, tests, output);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  return output;
});
const { status } = spawnSync(process.execPath, ['scripts/summary.mjs', ...outputs], { cwd: root, stdio: 'inherit' });
process.exitCode = status ?? 1;
