// The web page in a real browser: sign in, import a CSV, correct, export.
// Needs Chrome or Chromium: CHROME_PATH, or an installed Google Chrome (as in CI).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { root } from '../scripts/lib.mjs';
import { byKeywords, startFakeOllama } from './fake-ollama.mjs';

const chrome = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const skip = existsSync(chrome) ? false : `no browser at ${chrome}, set CHROME_PATH`;
if (skip && process.env.CI) throw new Error(skip);

let folder;
let ollama;
let service;
let browser;
let page;
const faults = [];

before(async () => {
  if (skip) return;
  folder = mkdtempSync(join(tmpdir(), 'triage-page-'));
  ollama = await startFakeOllama({ reply: (text) => ({ answer: byKeywords(text), sure: text.includes('odd') ? 0.5 : 0.999 }) });
  const env = { PATH: process.env.PATH, OLLAMA_BASE_URL: ollama.url, TRIAGE_DATA_DIR: folder, TRIAGE_PORT: '0', TRIAGE_PASSWORD: 'a long password' };
  execFileSync(process.execPath, [join(root, 'src/admin.mjs'), 'user', 'add', 'anna'], { env, stdio: 'ignore' });
  service = spawn(process.execPath, [join(root, 'src/main.mjs')], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  const port = await new Promise((resolve) => {
    service.stdout.on('data', (chunk) => {
      const started = /"started".*?"port":(\d+)/.exec(chunk);
      if (started) resolve(started[1]);
    });
  });
  browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  page = await browser.newPage({ baseURL: `http://127.0.0.1:${port}`, viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (error) => faults.push(error.message));
  page.on('console', (message) => { if (/Content Security Policy/.test(message.text())) faults.push(message.text()); });
});
after(async () => {
  if (skip) return;
  await browser.close();
  service.kill();
  await ollama.close();
  rmSync(folder, { recursive: true, force: true });
});
const rows = () => page.locator('.row');
const text = (selector) => page.locator(selector).innerText();

test('from sign-in to exported test cases', { skip }, async () => {
  await page.goto('/');
  await page.getByLabel('Name', { exact: true }).fill('anna');
  await page.getByLabel('Password', { exact: true }).fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('The name or the password is wrong.').waitFor();
  await page.getByLabel('Password', { exact: true }).fill('a long password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('Add your first tickets').waitFor();

  // A semicolon CSV with a quoted line break, HTML, a row without text and a repeated ID.
  const file = join(folder, 'export.csv');
  writeFileSync(file, '\uFEFFTicket ID;Subject;Description\r\n1;Odd;"this is odd\r\nreally; broken"\r\n2;Pay;the invoice is wrong <img src=x onerror=alert(1)>\r\n3;;\r\n2;Pay;again\r\n');
  await page.keyboard.press('i');
  await page.getByRole('button', { name: 'CSV file' }).click();
  await page.locator('#file').setInputFiles(file);
  await page.locator('#preview').getByText('3 tickets').waitFor();
  assert.match(await text('#preview'), /3 tickets[\s\S]*1 row without text[\s\S]*same ticket ID/);
  await page.getByRole('button', { name: 'Add 3 tickets' }).click();
  await page.getByText('2 tickets added. 1 already known by ID.').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.row .pill.HIGH').length === 2);
  assert.equal(await page.locator('.row img').count(), 0, 'ticket text is not HTML');

  // The unsure one waits for review; correct it with the keyboard.
  await page.getByRole('button', { name: /^Needs review/ }).click();
  await page.getByText('The model was not sure (50%).').waitFor();
  assert.equal(await rows().count(), 1);
  await page.keyboard.press('3');
  await page.getByText('Features and questions are always Low.').waitFor();
  await page.keyboard.press('Enter');
  await page.getByText('All caught up').waitFor();
  assert.equal(await text('#accuracy'), 'The model was right in 0 of the 1 tickets that people have reviewed.');

  // Undo brings it back; then correct it again.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await rows().first().waitFor();
  await page.keyboard.press('2');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await page.getByText('All caught up').waitFor();

  await page.getByRole('button', { name: 'Export' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Corrected tickets as test cases' }).click()]);
  assert.equal(readFileSync(await download.path(), 'utf8'), 'user_message,expected_category,expected_priority\n"Odd this is odd really; broken",BILLING,HIGH\n');
});

test('filters stay after a reload, and an import can be undone', { skip }, async () => {
  await page.goto('/#view=all&category=BILLING&q=INVOICE');
  await page.reload();
  await rows().first().waitFor();
  assert.equal(await rows().count(), 1);
  assert.equal(await page.locator('#category').inputValue(), 'BILLING');
  await page.locator('#q').fill('no such words');
  await page.getByText('No tickets match').waitFor();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 2);

  await page.getByRole('button', { name: 'Add tickets' }).click();
  await page.getByRole('button', { name: 'Paste text' }).click();
  await page.locator('#paste').fill('one\n\ntwo\n');
  await page.getByLabel('Each line is a separate ticket').check();
  await page.getByRole('button', { name: 'Add 2 tickets' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 4);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 2);
});

test('a wrong filter in the address does not lock the page', { skip }, async () => {
  await page.goto('/#sort=other');
  await page.reload();
  await page.getByText('"sort" must be one of').waitFor();
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: /^Needs review/ }).waitFor({ timeout: 5000 });
});

test('two people: a decision or a deletion of a colleague shows up in the open ticket', { skip }, async () => {
  const other = page.context().request;
  const send = async (texts) => (await (await other.post('/api/v1/tickets', { data: { tickets: texts.map((text) => ({ text })) } })).json()).tickets.map(({ id }) => id);
  const [first, second] = await send(['the first odd ticket', 'the second odd ticket']);
  await page.goto('/#q=odd%20ticket&sort=oldest');
  await page.reload();
  await page.locator('.row[aria-current]', { hasText: 'the first odd' }).waitFor();
  await page.getByText('The model was not sure').waitFor();

  await other.patch(`/api/v1/tickets/${first}`, { data: { category: 'QUESTION', priority: 'LOW' } });
  const look = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // instead of waiting for the timer
  await look();
  await page.getByText('Corrected by anna').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#save').count(), 0, 'nothing to confirm any more');

  await rows().first().click();
  await page.locator('.message', { hasText: 'the second odd' }).waitFor();
  await other.delete(`/api/v1/tickets/${second}`);
  await look();
  await page.getByText('Somebody has deleted this ticket.').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.message').count(), 0);
  await other.delete(`/api/v1/tickets/${first}`);
});

test('undoing a second decision brings the first one back', { skip }, async () => {
  await page.goto('/#view=reviewed');
  await page.reload();
  await page.getByText(/^Corrected by anna/).waitFor();
  const labels = () => page.locator('.row[aria-current]').innerText();
  const before = await labels();
  assert.match(before, /High[\s\S]*Billing/);
  await page.keyboard.press('l');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.row .pill.LOW'));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.row .pill.HIGH, .empty h2'));
  assert.equal(await labels(), before);
});

test('the next page starts at its top', { skip }, async () => {
  const other = page.context().request;
  const { batch } = await (await other.post('/api/v1/tickets', { data: { tickets: Array.from({ length: 80 }, (_, i) => ({ text: `page ${i}` })) } })).json();
  await page.goto('/#view=all&q=page');
  await page.reload();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByText('51–80 of 80').waitFor();
  assert.equal(await page.locator('.list').evaluate((list) => list.scrollTop), 0);
  await other.delete(`/api/v1/batches/${batch}`);
});

test('the page says that the model is missing, and why', { skip }, async () => {
  const other = page.context().request;
  const reply = ollama.reply;
  ollama.reply = () => ({ status: 503 });
  const { tickets: [{ id }] } = await (await other.post('/api/v1/tickets', { data: { tickets: [{ text: 'one more' }] } })).json();
  await page.goto('/#view=all');
  await page.reload();
  await page.getByText('Ollama answered with status 503. 1 ticket waiting').waitFor();
  ollama.reply = () => ({ status: 404 });
  await page.getByRole('button', { name: 'Try now' }).click();
  await page.getByText(/the model \S+ is not downloaded yet\. 1 ticket waiting/).waitFor({ timeout: 10_000 });
  ollama.reply = reply;
  await page.getByRole('button', { name: 'Try now' }).click();
  await page.locator('#banner').waitFor({ state: 'hidden' });
  await other.delete(`/api/v1/tickets/${id}`);
});

test('a warning of the import is readable to its end', { skip }, async () => {
  await page.goto('/');
  await page.keyboard.press('i');
  await page.getByRole('button', { name: 'CSV file' }).click();
  await page.locator('#file').setInputFiles({ name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('id,text\n1,one\n1,two\n') });
  const warning = page.locator('#preview .error');
  await warning.getByText('Is this the right column?').waitFor();
  assert.equal(await warning.evaluate((node) => node.scrollWidth > node.clientWidth), false);
  await page.getByRole('button', { name: 'Cancel' }).click();
});

test('on a phone the list and the ticket are separate, nothing overflows', { skip }, async () => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto('/#view=all');
  await page.reload();
  await rows().first().click();
  await page.getByRole('button', { name: 'Back to the list' }).click();
  await rows().first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  assert.equal(await page.evaluate(() => document.querySelector('.split').scrollWidth), 375);
});

test('a lost session leads to the sign-in page, and nothing failed on the page', { skip }, async () => {
  await page.getByRole('button', { name: 'Add tickets' }).click();
  await page.getByRole('button', { name: 'Paste text' }).click();
  await page.locator('#paste').fill('a long message');
  await page.context().clearCookies();
  await page.locator('#import-send').click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
  // The text is still there after signing in again, without the old error.
  await page.getByLabel('Name', { exact: true }).fill('anna');
  await page.getByLabel('Password', { exact: true }).fill('a long password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Add tickets' }).click();
  assert.equal(await page.locator('#paste').inputValue(), 'a long message');
  assert.equal(await page.locator('#import .error[role=alert]').isVisible(), false);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.context().clearCookies();
  await page.reload();
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
  assert.deepEqual(faults, []);
});
