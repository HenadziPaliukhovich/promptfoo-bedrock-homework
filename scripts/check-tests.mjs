// Offline check of the test sets: row shape, allowed labels, no duplicate
// messages, and leakage (messages that already appear in a prompt).
// Leakage fails the held-out set; tests.csv in prompt.txt is known and only
// reported, and prompt-improved.txt must contain no test message at all.
// Makes no model calls. Usage: node scripts/check-tests.mjs
import { readFileSync } from 'node:fs';

const ROW = /^"((?:[^"]|"")+)" ?,(BUG|BILLING|FEATURE|QUESTION),(CRITICAL|HIGH|LOW)$/;
const errors = [];

// Ignore case, punctuation and spacing. Padded so that only whole words match.
const normalise = (text) =>
  ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

// A message made only of punctuation ("...") is compared as is.
const isIn = (prompt, message) =>
  normalise(message).trim()
    ? normalise(prompt).includes(normalise(message))
    : prompt.includes(message);

const prompt = readFileSync('prompt.txt', 'utf8');
const improvedPrompt = readFileSync('prompt-improved.txt', 'utf8');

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

  for (const { where, message } of messages) {
    if (isIn(improvedPrompt, message)) errors.push(`${where}: message appears in prompt-improved.txt`);
  }
  const leaked = messages.filter(({ message }) => isIn(prompt, message));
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
