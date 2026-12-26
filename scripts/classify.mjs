// Classifies support tickets with the project's prompt. See USAGE.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkOllama, parseLabels, readProvider, root } from './lib.mjs';

const USAGE = `Usage:
  npm run -s classify -- "message"            one ticket
  npm run -s classify -- --file tickets.txt   one ticket per line
  cat tickets.txt | npm run -s classify       the same from stdin

Options:
  --provider ollama|bedrock   default: ollama (local, free). bedrock is a paid call per ticket.
  --prompt FILE               default: prompt-improved.txt for ollama, prompt.txt for bedrock`;

// The provider settings are the ones the evals use. The local default prompt did
// better on the held-out set (see README); on Bedrock only prompt.txt was measured.
const PROVIDERS = {
  ollama: { config: 'promptfooconfig.local.yaml', prompt: 'prompt-improved.txt' },
  bedrock: { config: 'promptfooconfig.yaml', prompt: 'prompt.txt' },
};

function fail(message) {
  console.error(message);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      provider: { type: 'string', default: 'ollama' },
      prompt: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`${error.message}\n\n${USAGE}`);
}
const { values, positionals } = args;
if (values.help) {
  console.log(USAGE);
  process.exit();
}
if (!Object.hasOwn(PROVIDERS, values.provider)) fail(`Unknown provider: ${values.provider}\n\n${USAGE}`);
if (positionals.length > 1) fail(`Put the message in quotes.\n\n${USAGE}`);
if (positionals.length === 1 && values.file) fail(`Give a message or --file, not both.\n\n${USAGE}`);
if (positionals.length === 0 && !values.file && process.stdin.isTTY) fail(USAGE);

const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    return fail(`Cannot read the input: ${error.message}`);
  }
};
const messages = (positionals.length === 1 ? positionals : read(values.file ?? 0).split(/\r?\n/))
  .map((message) => message.trim())
  .filter(Boolean);
if (messages.length === 0) fail('There is no message to classify.');

const defaults = PROVIDERS[values.provider];
const promptFile = values.prompt ?? `${root}/${defaults.prompt}`;
const template = read(promptFile);
if (!template.includes('{{user_message}}')) fail(`${promptFile} has no {{user_message}} placeholder.`);

const { id, config } = readProvider(defaults.config);
if (values.provider === 'ollama') await checkOllama(id).catch((error) => fail(error.message));
else console.error(`Sending ${messages.length} paid request(s) to ${id}`);

// Set before promptfoo loads. Tickets must not end up in its on-disk cache.
process.env.PROMPTFOO_DISABLE_TELEMETRY ??= '1';
process.env.PROMPTFOO_DISABLE_UPDATE ??= '1';
process.env.PROMPTFOO_CACHE_ENABLED = 'false';
const { loadApiProvider } = await import('promptfoo');
const provider = await loadApiProvider(id, { options: { config } });

let failed = 0;
for (const message of messages) {
  try {
    const { output, error } = await provider.callApi(
      template.replaceAll('{{user_message}}', () => message),
    );
    if (error) throw new Error(error);
    const labels = parseLabels(output);
    // Several tickets: one JSON object per line, with the message to tell them apart.
    console.log(JSON.stringify(positionals.length === 1 ? labels : { message, ...labels }));
  } catch (error) {
    failed += 1;
    console.error(`Not classified: ${JSON.stringify(message)}: ${error.message}`);
  }
}
// promptfoo may keep handles open, so do not wait for the event loop to empty.
process.exit(failed > 0 ? 1 : 0);
