// Prints accuracy and confusion tables from promptfoo's JSON output.
// Usage: npm run summary -- results/a.json [results/b.json ...]
import { CATEGORIES, isRight, PRIORITIES, readResults } from './lib.mjs';

const INVALID = 'invalid';

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => String(row[i]).length)));
  const line = (row) =>
    `| ${row.map((cell, i) => (i === 0 ? String(cell).padEnd(widths[i]) : String(cell).padStart(widths[i]))).join(' | ')} |`;
  const rule = `|${widths.map((width, i) => (i === 0 ? '-'.repeat(width + 2) : `${'-'.repeat(width + 1)}:`)).join('|')}|`;
  return [line(rows[0]), rule, ...rows.slice(1).map(line)].join('\n');
}

const share = (part, total) =>
  total === 0 ? '-' : `${part}/${total} (${Math.round((100 * part) / total)}%)`;

// Rows are the expected labels, columns are the model's answers.
function confusion(results, key, labels) {
  const rows = labels.map((expected) => {
    const group = results.filter((result) => result.expected[key] === expected);
    const count = (actual) => group.filter((result) => (result.actual?.[key] ?? INVALID) === actual).length;
    return [expected, ...[...labels, INVALID].map(count), share(count(expected), group.length)];
  });
  return table([['expected \\ answer', ...labels, INVALID, 'correct'], ...rows]);
}

function summarise(title, all) {
  // An answer that never came is not a wrong answer: count it separately.
  const results = all.filter((result) => !result.providerError);
  const errors = all.filter((result) => result.providerError);
  const right = (key) => results.filter(({ expected, actual }) => actual?.[key] === expected[key]);
  const both = results.filter(isRight);

  console.log(`\n## ${title}\n`);
  if (errors.length > 0) {
    console.log(`WARNING: ${errors.length} of ${all.length} requests failed and are not counted below.`);
    console.log(`First error: ${errors[0].providerError}\n`);
  }
  console.log(`Both labels correct: ${share(both.length, results.length)}`);
  console.log(`Category correct:    ${share(right('category').length, results.length)}`);
  console.log(`Priority correct:    ${share(right('priority').length, results.length)}`);
  console.log(`Invalid answers:     ${share(results.filter(({ actual }) => !actual).length, results.length)}`);
  console.log(`\nCategory\n\n${confusion(results, 'category', CATEGORIES)}`);
  console.log(`\nPriority\n\n${confusion(results, 'priority', PRIORITIES)}`);

  // Only the service's classifier says which answers a person should check.
  const wrong = results.filter((result) => !both.includes(result));
  if (results.some(({ review }) => review)) {
    const flagged = results.filter(({ review }) => review?.length > 0);
    const flaggedWrong = flagged.filter((result) => !both.includes(result)).length;
    const passed = results.length - flagged.length;
    console.log('\nReview\n');
    console.log(`Sent to a person:           ${share(flagged.length, results.length)}`);
    console.log(`Wrong answers caught there: ${share(flaggedWrong, wrong.length)}`);
    console.log(`Correct among the others:   ${share(passed - (wrong.length - flaggedWrong), passed)}`);
  }

  if (wrong.length > 0) console.log('\nWrong answers\n');
  for (const { message, expected, actual, invalid, review } of wrong) {
    const text = message.length > 90 ? `${message.slice(0, 89)}…` : message;
    const answer = actual ? `${actual.category}/${actual.priority}` : invalid;
    console.log(`- ${text}\n  expected ${expected.category}/${expected.priority}, got ${answer}${review?.length > 0 ? `, sent to review (${review.join(', ')})` : ''}`);
  }
  return errors.length;
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: npm run summary -- results/a.json [results/b.json ...]');
  process.exit(2);
}

let failedRequests = 0;
for (const file of files) {
  let groups;
  try {
    groups = readResults(file);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  for (const [name, group] of groups) {
    failedRequests += summarise(`${file}: ${name}`, group);
  }
}
process.exitCode = failedRequests > 0 ? 1 : 0;
