// Offline check of the test sets: row shape, allowed labels, no duplicate
// messages, and leakage (messages that already appear in a prompt).
// tests.csv in prompt.txt is known and only reported; any other test message in
// any prompt fails, and so does a message that is in two sets.
// Makes no model calls. Usage: node scripts/check-tests.mjs
import { readFileSync } from 'node:fs';

const ROW = /^"((?:[^"]|"")+)" ?,(BUG|BILLING|FEATURE|QUESTION),(CRITICAL|HIGH|LOW)$/;
const errors = [];

// Ignore case, punctuation and spacing. Padded so that only whole words match.
const normalise = (text) =>
  ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

// A message made only of punctuation ("...") is compared as is. A message of one
// word ("Crash") is in every text about crashes, so it counts only as an example of
// its own: in quotes, in tags or as a whole line.
function isIn(prompt, message) {
  const words = normalise(message);
  if (!words.trim()) return prompt.includes(message);
  if (words.trim().includes(' ')) return normalise(prompt).includes(words);
  return prompt.split(/["<>\n]|: /).some((part) => normalise(part) === words);
}

const prompt = readFileSync('prompt.txt', 'utf8');
const cleanPrompts = ['prompt-improved.txt', 'prompt-triage.txt'].map((file) => [file, readFileSync(file, 'utf8')]);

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
    for (const [name, text] of cleanPrompts) {
      if (isIn(text, message)) errors.push(`${where}: message appears in ${name}`);
    }
  }
  const leaked = messages.filter(({ message }) => isIn(prompt, message));
  console.log(`${file}: ${rows.length} tests, ${leaked.length} also in prompt.txt`, counts);
  return { file, seen, messages, leaked };
}

const main = check('tests.csv');
const others = ['tests-holdout.csv', 'tests-dev.csv', 'tests-holdout-2.csv'].map(check);

const files = new Map([...main.seen].map((key) => [key, 'tests.csv']));
for (const { file, leaked, messages } of others) {
  for (const { where } of leaked) errors.push(`${where}: message appears in prompt.txt`);
  for (const { where, key } of messages) {
    if ((files.get(key) ?? file) !== file) errors.push(`${where}: message appears in ${files.get(key)}`);
    files.set(key, file);
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
