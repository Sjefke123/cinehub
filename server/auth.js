import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { get, run, now, setting } from './db.js';

const kdf = promisify(scrypt);
export const sha = s => createHash('sha256').update(s).digest('hex');
export const token = () => randomBytes(32).toString('base64url');

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(pw, salt, 64)).toString('hex')}`;
}
export async function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '00:00').split(':');
  const actual = await kdf(String(pw), Buffer.from(salt, 'hex'), 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export const fail = (status, message) => Object.assign(new Error(message), { status });

export function checkCredentials(email, password) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || email.length > 200) throw fail(400, 'Enter a valid email address');
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(400, 'The password must be 8 to 200 characters');
  return email;
}

export async function createUser(email, password, role = 'user', googleSub = null) {
  if (get('SELECT 1 FROM users WHERE email=?', email)) throw fail(409, 'An account with this email address already exists');
  const pass = password ? await hashPassword(password) : null;
  const { id } = get('INSERT INTO users(email,pass,role,google_sub,created) VALUES(?,?,?,?,?) RETURNING id', email, pass, role, googleSub, now());
  run('INSERT INTO profiles(user_id,name) VALUES(?,?)', id, email.split('@')[0].slice(0, 20));
  return id;
}

const MONTH = 30 * 864e5;
export const secure = req => req.headers['x-forwarded-proto'] === 'https' || setting('public_url').startsWith('https:');
export const cookie = (req, name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;
export const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(c => c[1]));

export function startSession(req, res, userId) {
  const t = token();
  // A profile that parents set to open by itself (a kids profile) is chosen at once.
  const auto = get('SELECT id FROM profiles WHERE user_id=? AND autostart=1', userId)?.id || null;
  run('INSERT INTO sessions(token_hash,user_id,expires,profile_id) VALUES(?,?,?,?)', sha(t), userId, now() + MONTH, auto);
  run('UPDATE users SET last_login=? WHERE id=?', now(), userId);
  run('DELETE FROM sessions WHERE expires<?', now());
  res.setHeader('Set-Cookie', cookie(req, 'sid', t, MONTH / 1000));
}

export function session(req) {
  const t = cookies(req).sid;
  if (!t) return null;
  const s = get(`SELECT s.token_hash, s.profile_id, u.id, u.email, u.role FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires>? AND u.blocked=0`, sha(t), now());
  if (!s) return null;
  const profile = s.profile_id ? get('SELECT * FROM profiles WHERE id=? AND user_id=?', s.profile_id, s.id) : null;
  return { hash: s.token_hash, user: { id: s.id, email: s.email, role: s.role }, profile };
}

// Fixed-window limiter for credential endpoints.
const hits = new Map();
export function limit(key, max = 10, windowMs = 15 * 60e3) {
  const e = hits.get(key);
  if (!e || e.reset < now()) { hits.set(key, { n: 1, reset: now() + windowMs }); if (hits.size > 10000) hits.clear(); return; }
  if (++e.n > max) throw fail(429, 'Too many attempts. Try again later.');
}
