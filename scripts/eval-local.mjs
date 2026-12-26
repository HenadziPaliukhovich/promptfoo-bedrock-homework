// Runs both test sets on the local model and prints the summary. No paid calls.
// Usage: node scripts/eval-local.mjs [promptfoo config] [output folder]
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { checkOllama, readProvider, root } from './lib.mjs';

const [config = 'promptfooconfig.local.yaml', folder = 'results'] = process.argv.slice(2);
const { id } = readProvider('promptfooconfig.local.yaml');

function run(script, args) {
  const { status } = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    stdio: 'inherit',
    // Wrong answers are the result here, not a failure of the command.
    env: { ...process.env, PROMPTFOO_FAILED_TEST_EXIT_CODE: '0' },
  });
  if (status !== 0) process.exit(status ?? 1);
}

try {
  await checkOllama(id);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const name = basename(config, '.yaml').replace('promptfooconfig.', '');
const outputs = ['tests.csv', 'tests-holdout.csv'].map((tests) => {
  const output = `${folder}/${name}-${basename(tests, '.csv')}.json`;
  run('node_modules/promptfoo/dist/src/entrypoint.js', [
    'eval', '-c', config, '-t', tests, '-o', output, '--no-cache', '--no-share', '--no-table',
  ]);
  return output;
});
run('scripts/summary.mjs', outputs);
