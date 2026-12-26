// Quality gate: runs the service's classifier on the development set and fails if
// a value is worse than in quality-gate.json. Local and free.
// Usage: node scripts/gate.mjs [--from results.json] [--tests more.csv] [--output results.json]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';
import { CATEGORIES, isRight, PRIORITIES, readResults, root, runEval } from './lib.mjs';

const { values } = parseArgs({ options: { from: { type: 'string' }, tests: { type: 'string', default: 'tests-dev.csv' }, output: { type: 'string', default: 'results/gate.json' } } });
const limits = JSON.parse(readFileSync(`${root}/quality-gate.json`, 'utf8'));

const file = values.from ?? values.output;
let results;
try {
  if (!values.from) {
    await createClassifier(modelConfig()).check();
    // Tickets of real customers do not belong into promptfoo's own database.
    runEval('promptfooconfig.triage.yaml', values.tests, file, { keep: values.tests === 'tests-dev.csv' });
  }
  results = [...readResults(file).values()].flat();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const percent = (rows, good) => (rows.length === 0 ? null : (100 * rows.filter(good).length) / rows.length);
const answered = results.filter(({ providerError }) => !providerError);
const flagged = ({ review }) => review?.length > 0;
const unflagged = answered.filter((result) => !flagged(result));
const rightLabel = (key) => ({ expected, actual }) => actual?.[key] === expected[key];

const measured = {
  'answered': [percent(results, ({ actual }) => actual), 'min'],
  'both labels correct': [percent(answered, isRight), 'min'],
  'both labels correct, not sent to review': [percent(unflagged, isRight), 'min'],
  'sent to review': [percent(answered, flagged), 'max'],
  // A prompt can get better on average and still lose one label.
  ...Object.fromEntries(CATEGORIES.map((label) => [`category ${label} found`, [percent(answered.filter(({ expected }) => expected.category === label), rightLabel('category')), 'min']])),
  ...Object.fromEntries(PRIORITIES.map((label) => [`priority ${label} found`, [percent(answered.filter(({ expected }) => expected.priority === label), rightLabel('priority')), 'min']])),
};

const unknown = Object.keys(limits).filter((name) => !Object.hasOwn(measured, name));
if (unknown.length > 0) {
  console.error(`quality-gate.json has unknown names: ${unknown.join(', ')}`);
  process.exit(2);
}

let failed = 0;
console.log(`\n${results.length} tickets\n`);
for (const [name, limit] of Object.entries(limits)) {
  const [value, kind] = measured[name];
  if (value === null) {
    console.log(`-    ${name}: no such tickets in this set`);
    continue;
  }
  const good = kind === 'min' ? value >= limit : value <= limit;
  if (!good) failed += 1;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${name}: ${value.toFixed(1)}% (${kind === 'min' ? 'at least' : 'at most'} ${limit}%)`);
}
console.log(failed > 0 ? `\nThe quality gate failed: ${failed} of ${Object.keys(limits).length} limits.` : '\nThe quality gate passed.');
process.exitCode = failed > 0 ? 1 : 0;
