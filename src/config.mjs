// All settings of the service come from the environment. A wrong value stops the
// start with a clear message instead of being replaced silently.
const number = (env, name, fallback, min, max) => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, not "${raw}".`);
  }
  return value;
};

const flag = (env, name) => {
  const raw = env[name] || '0';
  if (!['0', '1'].includes(raw)) throw new Error(`${name} must be 0 or 1, not "${raw}".`);
  return raw === '1';
};

const url = (env, name, fallback) => {
  const raw = env[name] || fallback;
  if (!/^https?:\/\/[^/]+/.test(raw)) throw new Error(`${name} must start with http:// or https://, not "${raw}".`);
  return raw.replace(/\/+$/, '');
};

export const DEFAULT_MODEL = 'qwen3:4b-instruct-2507-q4_K_M';

// Shared with the classify command and the evaluation.
export const modelConfig = (env = process.env) => ({
  baseUrl: url(env, 'OLLAMA_BASE_URL', 'http://localhost:11434'),
  model: env.TRIAGE_MODEL || DEFAULT_MODEL,
  // 0 lets Ollama decide. Fewer threads than cores is faster on a busy machine.
  threads: number(env, 'TRIAGE_MODEL_THREADS', 0, 0, 256),
  timeoutMs: number(env, 'TRIAGE_MODEL_TIMEOUT_SECONDS', 180, 1, 3600) * 1000,
  // Answers with a lower probability than this percentage go to a person. High,
  // because small models are too sure of themselves (measured on tests-dev.csv).
  reviewBelow: number(env, 'TRIAGE_REVIEW_BELOW_PERCENT', 99, 0, 100) / 100,
});

export const serviceConfig = (env = process.env) => ({
  ...modelConfig(env),
  host: env.TRIAGE_HOST || '127.0.0.1',
  port: number(env, 'TRIAGE_PORT', 8080, 0, 65535),
  dataDir: env.TRIAGE_DATA_DIR || './data',
  // Behind HTTPS: cookies are marked Secure and HSTS is sent.
  secure: flag(env, 'TRIAGE_HTTPS'),
  // Take the client address from the last X-Forwarded-For entry (reverse proxy).
  trustProxy: flag(env, 'TRIAGE_TRUST_PROXY'),
  retentionDays: number(env, 'TRIAGE_RETENTION_DAYS', 90, 0, 3650),
  keepBackups: number(env, 'TRIAGE_KEEP_BACKUPS', 7, 0, 365),
  maxQueue: number(env, 'TRIAGE_MAX_QUEUE', 10000, 1, 1000000),
});
