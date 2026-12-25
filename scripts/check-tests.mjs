// Offline check of tests.csv: row shape, allowed labels, no duplicate messages.
// Makes no model calls. Usage: node scripts/check-tests.mjs [file]
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'tests.csv';
const [header, ...rows] = readFileSync(file, 'utf8').trimEnd().split(/\r?\n/);
const ROW = /^"((?:[^"]|"")+)" ?,(BUG|BILLING|FEATURE|QUESTION),(CRITICAL|HIGH|LOW)$/;
const errors = [];
const seen = new Set();
const counts = {};

if (header !== 'user_message,expected_category,expected_priority') {
  errors.push(`unexpected header: ${header}`);
}
if (rows.length === 0) errors.push('no test rows');

rows.forEach((row, i) => {
  const line = i + 2;
  const match = ROW.exec(row);
  if (!match) return errors.push(`line ${line}: malformed row: ${row}`);
  const [, message, category, priority] = match;
  if (category === 'FEATURE' && priority !== 'LOW') {
    errors.push(`line ${line}: feature requests must be LOW`);
  }
  if (seen.has(message)) errors.push(`line ${line}: duplicate message`);
  seen.add(message);
  for (const label of [category, priority]) counts[label] = (counts[label] ?? 0) + 1;
});

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`${file}: ${rows.length} tests OK`, counts);
