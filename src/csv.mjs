// CSV reading and writing. Used by the server, the scripts and the browser.

// The most frequent separator in the first record, outside quotes. A first record
// without any means that the file has a single column: nothing is split then.
export function detectSeparator(text) {
  const found = new Map([[',', 0], [';', 0], ['\t', 0]]);
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && found.has(char)) found.set(char, found.get(char) + 1);
  }
  const [separator, count] = [...found].sort((a, b) => b[1] - a[1])[0];
  return count > 0 ? separator : null;
}

// RFC 4180, plus other separators, a byte order mark and any line ending.
// Returns rows of strings; lines without any content are skipped.
export function parseCsv(input, separator) {
  const text = input.replace(/^\uFEFF/, '');
  const by = separator ?? detectSeparator(text.trimStart());
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === by) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
    } else cell += char;
  }
  if (quoted) throw new Error('The file ends inside a quoted value. It may be cut off.');
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

const quote = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;

// A spreadsheet runs a cell that starts with one of these as a formula. Tickets
// come from strangers, so such cells get a leading apostrophe.
const guard = (value) => (typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

export const csvLine = (values) => `${values.map((value) => quote(guard(value))).join(',')}\r\n`;

// One line in the format of tests.csv: single-line message, bare labels, not guarded.
export const testCaseLine = ({ text, category, priority }) =>
  `${quote(text.replace(/\s+/g, ' ').trim())},${category},${priority}\n`;
export const TEST_CASE_HEADER = 'user_message,expected_category,expected_priority\n';
