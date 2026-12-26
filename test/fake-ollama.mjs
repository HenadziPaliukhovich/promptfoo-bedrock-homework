// A stand-in for Ollama: answers by keywords, no model needed. Used by the tests;
// "node test/fake-ollama.mjs [port] [delay ms]" runs it for work on the web page.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODEL } from '../src/config.mjs';

export const byKeywords = (text) => {
  const has = (pattern) => pattern.test(text);
  if (has(/how (do|can)|where|which|what|\?\s*$/i)) return 'QUESTION/LOW';
  if (has(/please add|would be|feature/i)) return 'FEATURE/LOW';
  const category = has(/invoice|charge|pay|refund|billing/i) ? 'BILLING' : 'BUG';
  if (has(/everyone|nobody|gone|other customer/i)) return `${category}/CRITICAL`;
  return `${category}/${has(/typo|colou?r|pixel|spelling/i) ? 'LOW' : 'HIGH'}`;
};

// The answers of the triage prompt, written as the labels they stand for.
const CODES = { BUG: 'FAULT/OTHER/', BILLING: 'FAULT/MONEY/', FEATURE: 'WISH', QUESTION: 'QUESTION' };
const encode = (labels) => {
  const [category, priority] = labels.split('/');
  return CODES[category] + (CODES[category].endsWith('/') ? priority : '');
};

// reply(ticket, format) returns "CATEGORY/PRIORITY", or { answer, sure }, or { status }.
// "raw" replaces the content of the message, "body" the whole answer of the server.
export async function startFakeOllama({ port = 0, delay = 0, reply = byKeywords } = {}) {
  const fake = { requests: [], models: [{ name: DEFAULT_MODEL }], reply, delay };
  const server = createServer(async (request, response) => {
    if (request.url === '/api/tags') return response.end(JSON.stringify({ models: fake.models }));
    let body = '';
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body);
    fake.requests.push(parsed);
    const ticket = /^<ticket>([\s\S]*)<\/ticket>\n/.exec(parsed.messages.at(-1).content)[1];
    if (fake.delay > 0) await new Promise((resolve) => setTimeout(resolve, fake.delay));
    let result = fake.reply(ticket, parsed.format);
    if (typeof result === 'string') result = { answer: result, sure: 0.999 };
    if (result.status) return response.writeHead(result.status).end(JSON.stringify({ error: `about ${ticket}` }));
    if (result.body !== undefined) return response.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
    // With a format the answer is JSON, as from the real Ollama.
    const content = result.raw ?? (parsed.format ? JSON.stringify(encode(result.answer)) : encode(result.answer));
    return response.end(
      JSON.stringify({
        message: { role: 'assistant', content },
        done: true,
        logprobs: [{ token: content.slice(0, 5), logprob: 0 }, { token: content.slice(5), logprob: Math.log(result.sure) }],
      }),
    );
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return fake;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [port = 11435, delay = 300] = process.argv.slice(2).map(Number);
  // Some answers are unsure, so that there is something to review.
  const reply = (text) => ({ answer: byKeywords(text), sure: text.length % 6 === 0 ? 0.55 : 0.999 });
  console.log(`Fake Ollama at ${(await startFakeOllama({ port, delay, reply })).url}`);
}
