import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvLine, parseCsv } from '../src/csv.mjs';

test('reads what spreadsheets and helpdesks write', () => {
  assert.deepEqual(parseCsv('\uFEFFid,text\r\n1,"Hello, ""you""\r\nsecond line"\r\n\r\n2,x'), [['id', 'text'], ['1', 'Hello, "you"\r\nsecond line'], ['2', 'x']]);
  assert.deepEqual(parseCsv('id;text\n1;a, b, c, d\n'), [['id', 'text'], ['1', 'a, b, c, d']]);
  assert.deepEqual(parseCsv('id\ttext\r1\t5" screen'), [['id', 'text'], ['1', '5" screen']]);
  assert.deepEqual(parseCsv('text\njust one, really; one column'), [['text'], ['just one, really; one column']]);
  assert.deepEqual(parseCsv(',,\n \n'), []);
  assert.throws(() => parseCsv('a,"b\nc'), /cut off/);
});

test('what it writes, it reads', () => {
  const row = ['a "b"', 'c\nd', ';', 'ü', ''];
  assert.deepEqual(parseCsv(csvLine(row), ','), [row]);
  for (const formula of ['=1', '+1', '-1', '@x']) assert.equal(parseCsv(csvLine([formula, 'x']))[0][0], `'${formula}`);
});
