// Classifies support tickets with the project's prompt. See USAGE.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createClassifier } from '../src/classifier.mjs';
import { modelConfig } from '../src/config.mjs';
import { checkOllama, parseLabels, readProvider, root } from './lib.mjs';

const USAGE = `Usage:
  npm run -s classify -- "message"            one ticket
  npm run -s classify -- --file tickets.txt   one ticket per line
  cat tickets.txt | npm run -s classify       the same from stdin

Options:
  --details                   also print the probability of the answer and the reasons for a review
  --provider ollama|bedrock   default: ollama (local, free). bedrock is a paid call per ticket.
  --prompt FILE               a prompt with {{user_message}} instead of the service's classifier;
                              default for bedrock: prompt.txt`;

// Used with --prompt and on Bedrock. The settings are the ones the evals use.
// Without these options the service's own classifier answers.
const PROVIDERS = {
  ollama: { config: 'promptfooconfig.local.yaml' },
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
      details: { type: 'boolean', default: false },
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

// The service's classifier: the same code, prompt and checks as in the service.
async function serviceClassifier() {
  const classifier = createClassifier(modelConfig());
  await classifier.check();
  return async (message) => {
    const { category, priority, confidence, review } = await classifier.classify(message);
    return { category, priority, ...(values.details && { confidence, review }) };
  };
}

// Any prompt file on a promptfoo provider.
async function promptClassifier({ config: configFile, prompt }) {
  const promptFile = values.prompt ?? `${root}/${prompt}`;
  const template = read(promptFile);
  if (!template.includes('{{user_message}}')) fail(`${promptFile} has no {{user_message}} placeholder.`);
  const { id, config } = readProvider(configFile);
  if (values.provider === 'ollama') await checkOllama(id);
  else console.error(`Sending ${messages.length} paid request(s) to ${id}`);

  // Set before promptfoo loads. Tickets must not end up in its on-disk cache.
  process.env.PROMPTFOO_DISABLE_TELEMETRY ??= '1';
  process.env.PROMPTFOO_DISABLE_UPDATE ??= '1';
  process.env.PROMPTFOO_CACHE_ENABLED = 'false';
  const { loadApiProvider } = await import('promptfoo');
  const provider = await loadApiProvider(id, { options: { config } });
  return async (message) => {
    const { output, error } = await provider.callApi(template.replaceAll('{{user_message}}', () => message));
    if (error) throw new Error(error);
    return parseLabels(output);
  };
}

const ownPrompt = values.prompt !== undefined || values.provider !== 'ollama';
if (values.details && ownPrompt) fail('--details works only with the default classifier.');
const classify = await (ownPrompt ? promptClassifier(PROVIDERS[values.provider]) : serviceClassifier()).catch((error) => fail(error.message));

let failed = 0;
for (const message of messages) {
  try {
    const labels = await classify(message);
    // Several tickets: one JSON object per line, with the message to tell them apart.
    console.log(JSON.stringify(positionals.length === 1 ? labels : { message, ...labels }));
  } catch (error) {
    failed += 1;
    console.error(`Not classified: ${JSON.stringify(message)}: ${error.message}`);
  }
}
// promptfoo may keep handles open, so do not wait for the event loop to empty.
process.exit(failed > 0 ? 1 : 0);
