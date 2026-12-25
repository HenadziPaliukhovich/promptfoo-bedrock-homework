// Offline check of the test sets: row shape, allowed labels, no duplicate
// messages, and leakage (messages that already appear in prompt.txt).
// Leakage fails the held-out set; in tests.csv it is known and only reported.
// Makes no model calls. Usage: node scripts/check-tests.mjs
import { readFileSync } from 'node:fs';

const ROW = /^"((?:[^"]|"")+)" ?,(BUG|BILLING|FEATURE|QUESTION),(CRITICAL|HIGH|LOW)$/;
const errors = [];

// Ignore case, punctuation and spacing. Padded so that only whole words match.
const normalise = (text) =>
  ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

const prompt = readFileSync('prompt.txt', 'utf8');
const normalisedPrompt = normalise(prompt);
// A message made only of punctuation ("...") is compared as is.
const isInPrompt = (message) =>
  normalise(message).trim()
    ? normalisedPrompt.includes(normalise(message))
    : prompt.includes(message);

function check(file) {
  const [header, ...rows] = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
  const messages = [];
  const seen = new Set();
  const counts = {};

  if (header !== 'user_message,expected_category,expected_priority') {
    errors.push(`${file}: unexpected header: ${header}`);
  }
  if (rows.length === 0) errors.push(`${file}: no test rows`);

  rows.forEach((row, i) => {
    const where = `${file} line ${i + 2}`;
    const match = ROW.exec(row);
    if (!match) return errors.push(`${where}: malformed row: ${row}`);
    const [, quoted, category, priority] = match;
    const message = quoted.replaceAll('""', '"');
    if (category === 'FEATURE' && priority !== 'LOW') {
      errors.push(`${where}: feature requests must be LOW`);
    }
    const key = normalise(message);
    if (seen.has(key)) errors.push(`${where}: duplicate message`);
    seen.add(key);
    messages.push({ where, message, key });
    for (const label of [category, priority]) counts[label] = (counts[label] ?? 0) + 1;
  });

  const leaked = messages.filter(({ message }) => isInPrompt(message));
  console.log(`${file}: ${rows.length} tests, ${leaked.length} also in prompt.txt`, counts);
  return { seen, messages, leaked };
}

const main = check('tests.csv');
const holdout = check('tests-holdout.csv');

for (const { where } of holdout.leaked) errors.push(`${where}: message appears in prompt.txt`);
for (const { where, key } of holdout.messages) {
  if (main.seen.has(key)) errors.push(`${where}: message appears in tests.csv`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
