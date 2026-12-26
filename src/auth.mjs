// Users with passwords for the web page, API keys for programs. Only hashes are stored.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
export const SESSION_MS = 12 * 60 * 60 * 1000;
export const MIN_PASSWORD = 10;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await deriveKey(password.normalize('NFKC'), salt, 32, COST);
  return `${salt.toString('base64')}:${hash.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await deriveKey(password.normalize('NFKC'), salt, 32, COST), hash);
}

// Used when the user does not exist, so that the answer takes the same time.
const nobody = hashPassword(randomBytes(16).toString('hex'));

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._@-]{0,63}$/u;
export function checkName(name) {
  if (!NAME.test(name ?? '')) throw new Error('A name has 1 to 64 letters, digits, spaces or . _ @ - and starts with a letter or digit.');
  return name;
}

export function createAuth(db) {
  const endSessions = (userId) => db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return {
    hasUsers: () => db.prepare('SELECT 1 FROM users LIMIT 1').get() !== undefined,

    async logIn(name, password) {
      const user = db.prepare('SELECT * FROM users WHERE name = ?').get(name);
      const right = await checkPassword(password, user?.password_hash ?? (await nobody));
      if (!user || !right) return null;
      const token = randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha256(token), user.id, Date.now() + SESSION_MS);
      return { token, name: user.name };
    },
    logOut: (token) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token)),

    // The session is extended while it is used.
    session(token) {
      const now = Date.now();
      const found = db
        .prepare('SELECT u.id, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE token_hash = ? AND expires_at > ?')
        .get(sha256(token), now);
      if (!found) return null;
      const renewed = found.expires_at < now + SESSION_MS - 10 * 60 * 1000;
      if (renewed) db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(now + SESSION_MS, sha256(token));
      return { id: found.id, name: found.name, renewed };
    },

    // Changes the password and ends all sessions of the user.
    async setPassword(name, password) {
      const hash = await hashPassword(password);
      const { id } = db.prepare('SELECT id FROM users WHERE name = ?').get(name) ?? {};
      if (id === undefined) return false;
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
      endSessions(id);
      return true;
    },
    async addUser(name, password) {
      db.prepare('INSERT INTO users (name, password_hash, created_at) VALUES (?, ?, ?)').run(
        checkName(name),
        await hashPassword(password),
        Date.now(),
      );
    },
    removeUser: (name) => db.prepare('DELETE FROM users WHERE name = ?').run(name).changes > 0,
    users: () => db.prepare('SELECT name, created_at FROM users ORDER BY name').all(),

    addKey(name) {
      const key = `triage_${randomBytes(24).toString('base64url')}`;
      db.prepare('INSERT INTO api_keys (name, key_hash, created_at) VALUES (?, ?, ?)').run(checkName(name), sha256(key), Date.now());
      return key;
    },
    apiKey(key) {
      const found = db.prepare('SELECT id, name, last_used_at FROM api_keys WHERE key_hash = ?').get(sha256(key));
      if (!found) return null;
      // Once a minute is enough to see which keys are still in use.
      if ((found.last_used_at ?? 0) < Date.now() - 60_000) {
        db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), found.id);
      }
      return { name: found.name };
    },
    removeKey: (name) => db.prepare('DELETE FROM api_keys WHERE name = ?').run(name).changes > 0,
    keys: () => db.prepare('SELECT name, created_at, last_used_at FROM api_keys ORDER BY name').all(),
  };
}

// Counts failed logins in memory: at most `limit` per key within `windowMs`.
export function createLimiter(limit, windowMs) {
  const failures = new Map();
  const recent = (key) => (failures.get(key) ?? []).filter((time) => time > Date.now() - windowMs);
  return {
    // Seconds to wait, 0 if the attempt is allowed.
    wait(key) {
      const times = recent(key);
      return times.length < limit ? 0 : Math.ceil((times.at(-limit) + windowMs - Date.now()) / 1000);
    },
    fail(key) {
      if (failures.size > 10_000) for (const old of failures.keys()) if (recent(old).length === 0) failures.delete(old);
      failures.set(key, [...recent(key), Date.now()].slice(-limit));
    },
    clear: (key) => failures.delete(key),
  };
}
