import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, createReadStream, createWriteStream } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA_DIR = resolve(process.env.DATA_DIR || fileURLToPath(new URL('../data', import.meta.url)));
mkdirSync(join(DATA_DIR, 'backups'), { recursive: true });

// A fresh install starts with the bundled catalogue (public metadata only, no accounts).
const seed = fileURLToPath(new URL('../seed/app.db.gz', import.meta.url));
const fresh = !existsSync(join(DATA_DIR, 'app.db')) && existsSync(seed) && process.env.NO_SEED !== '1';
if (fresh) { // unpacked in small pieces, to stay within the memory of a small server
  await pipeline(createReadStream(seed, { highWaterMark: 1 << 20 }), createGunzip({ chunkSize: 1 << 20 }), createWriteStream(join(DATA_DIR, 'app.db.part')));
  renameSync(join(DATA_DIR, 'app.db.part'), join(DATA_DIR, 'app.db'));
}

export const db = new DatabaseSync(join(DATA_DIR, 'app.db'));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT, google_sub TEXT UNIQUE,
  role TEXT NOT NULL DEFAULT 'user', blocked INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  profile_id INTEGER, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS resets(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  name TEXT NOT NULL, avatar TEXT, kids INTEGER NOT NULL DEFAULT 0, max_age INTEGER NOT NULL DEFAULT 99, pin TEXT);
CREATE TABLE IF NOT EXISTS titles(id INTEGER PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL, type TEXT NOT NULL,
  name TEXT NOT NULL, original_name TEXT, overview TEXT, poster TEXT, backdrop TEXT, release_date TEXT, year INTEGER,
  rating REAL, votes INTEGER, popularity REAL DEFAULT 0, language TEXT, countries TEXT, genres TEXT DEFAULT '[]',
  cast_names TEXT DEFAULT '', directors TEXT DEFAULT '', age INTEGER, certification TEXT, anime INTEGER DEFAULT 0,
  detail TEXT, detail_at INTEGER, hidden INTEGER DEFAULT 0, featured INTEGER DEFAULT 0, added INTEGER NOT NULL,
  UNIQUE(source, type, ext_id));
CREATE INDEX IF NOT EXISTS titles_pop ON titles(popularity DESC);
CREATE INDEX IF NOT EXISTS titles_type ON titles(type, popularity DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS titles_fts USING fts5(name, original_name, cast_names, directors, tokenize="unicode61 remove_diacritics 2");
CREATE TABLE IF NOT EXISTS providers(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, logo TEXT, website TEXT, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS availability(title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE, provider_id INTEGER NOT NULL REFERENCES providers ON DELETE CASCADE,
  kind TEXT NOT NULL, region TEXT NOT NULL, link TEXT, checked INTEGER NOT NULL, PRIMARY KEY(title_id, provider_id, kind, region));
CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
  season INTEGER NOT NULL DEFAULT 0, episode INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, url TEXT NOT NULL, label TEXT,
  quality TEXT, audio TEXT, subtitles TEXT DEFAULT '[]', license TEXT NOT NULL, downloadable INTEGER DEFAULT 0,
  intro_start REAL, intro_end REAL, active INTEGER DEFAULT 1, status TEXT DEFAULT 'unchecked', checked INTEGER, size INTEGER);
CREATE INDEX IF NOT EXISTS sources_title ON sources(title_id);
CREATE TABLE IF NOT EXISTS progress(profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
  season INTEGER NOT NULL DEFAULT 0, episode INTEGER NOT NULL DEFAULT 0, position REAL NOT NULL, duration REAL NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY(profile_id, title_id, season, episode));
CREATE TABLE IF NOT EXISTS lists(profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
  list TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY(profile_id, title_id, list));
CREATE TABLE IF NOT EXISTS downloads(id INTEGER PRIMARY KEY, profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources ON DELETE CASCADE, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rows(id INTEGER PRIMARY KEY, title TEXT NOT NULL, page TEXT NOT NULL DEFAULT 'home', query TEXT NOT NULL, position INTEGER NOT NULL, enabled INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, secret INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, area TEXT NOT NULL, message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL);
`);

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);
export const now = () => Date.now();

export function log(level, area, message) {
  run('INSERT INTO logs(at,level,area,message) VALUES(?,?,?,?)', now(), level, area, String(message).slice(0, 2000));
  if (level === 'error') console.error(`[${area}] ${message}`);
}

// Secrets in settings are encrypted at rest with a key kept outside the database.
const keyFile = join(DATA_DIR, 'secret.key');
if (!process.env.SECRET_KEY && !existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 });
const KEY = Buffer.from(process.env.SECRET_KEY || readFileSync(keyFile, 'utf8').trim(), 'hex');

export const SETTING_DEFS = {
  tmdb_key: { secret: true, env: 'TMDB_KEY' }, google_client_id: { env: 'GOOGLE_CLIENT_ID' },
  google_client_secret: { secret: true, env: 'GOOGLE_CLIENT_SECRET' }, smtp_host: { env: 'SMTP_HOST' },
  smtp_port: { env: 'SMTP_PORT', def: '465' }, smtp_user: { env: 'SMTP_USER' }, smtp_pass: { secret: true, env: 'SMTP_PASS' },
  smtp_from: { env: 'SMTP_FROM' }, public_url: { env: 'PUBLIC_URL' }, region: { def: 'NL' }, language: { def: 'en-US' },
  registration: { def: 'open' }, upscale_to: { def: '1080' }, sync_pages: { def: '20' }, sync_hours: { def: '24' }, site_name: { def: 'CineHub' }
};

export function setting(key) {
  const def = SETTING_DEFS[key] || {};
  const row = get('SELECT value,secret FROM settings WHERE key=?', key);
  if (!row) return (def.env && process.env[def.env]) || def.def || '';
  if (!row.secret) return row.value;
  const b = Buffer.from(row.value, 'base64');
  const d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export function setSetting(key, value) {
  if (!(key in SETTING_DEFS)) throw new Error('Unknown setting');
  if (value === '') return run('DELETE FROM settings WHERE key=?', key);
  let stored = String(value);
  const secret = SETTING_DEFS[key].secret ? 1 : 0;
  if (secret) {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', KEY, iv);
    const enc = Buffer.concat([c.update(stored, 'utf8'), c.final()]);
    stored = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
  }
  run('INSERT INTO settings(key,value,secret) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, stored, secret);
}

if (!get('SELECT 1 FROM rows')) {
  const defaults = [
    ['more', 'Trending Movies', { type: 'movie', sort: 'popularity' }],
    ['more', 'Popular Series', { type: 'tv', sort: 'popularity' }],
    ['more', 'On Netflix', { service: 'Netflix', sort: 'popularity' }],
    ['more', 'New Releases', { sort: 'newest' }],
    ['more', 'Top Rated', { sort: 'rating' }],
    ['more', 'Popular Anime', { anime: '1', sort: 'popularity' }],
    ['more', 'On Disney Plus', { service: 'Disney Plus' }],
    ['more', 'On Prime Video', { service: 'Amazon Prime Video' }],
    ['more', 'On Apple TV', { service: 'Apple TV' }],
    ['more', 'On HBO Max', { service: 'HBO Max' }],
    ['more', 'Recently Added', { sort: 'added' }],
    ['movie', 'Action Movies', { playable: '1', type: 'movie', genre: 'Action' }],
    ['movie', 'Adventure Movies', { playable: '1', type: 'movie', genre: 'Adventure' }],
    ['movie', 'Horror Movies', { playable: '1', type: 'movie', genre: 'Horror' }],
    ['movie', 'Thriller Movies', { playable: '1', type: 'movie', genre: 'Thriller' }],
    ['movie', 'Mystery Movies', { playable: '1', type: 'movie', genre: 'Mystery' }],
    ['movie', 'Science Fiction Movies', { playable: '1', type: 'movie', genre: 'Science Fiction' }],
    ['movie', 'Fantasy Movies', { playable: '1', type: 'movie', genre: 'Fantasy' }],
    ['movie', 'Comedy Movies', { playable: '1', type: 'movie', genre: 'Comedy' }],
    ['movie', 'Romance Movies', { playable: '1', type: 'movie', genre: 'Romance' }],
    ['movie', 'Crime Movies', { playable: '1', type: 'movie', genre: 'Crime' }],
    ['movie', 'Documentaries', { playable: '1', type: 'movie', genre: 'Documentary' }],
    ['movie', 'Animation Movies', { playable: '1', type: 'movie', genre: 'Animation' }],
    ['movie', 'Family Movies', { playable: '1', type: 'movie', genre: 'Family' }],
    ['movie', 'War Movies', { playable: '1', type: 'movie', genre: 'War' }],
    ['movie', 'Western Movies', { playable: '1', type: 'movie', genre: 'Western' }],
    ['movie', 'Music Movies', { playable: '1', type: 'movie', genre: 'Music' }],
    ['movie', 'History Movies', { playable: '1', type: 'movie', genre: 'History' }],
    ['movie', 'Classics', { playable: '1', type: 'movie', yearTo: '1989' }],
    ['movie', 'Korean Movies', { playable: '1', type: 'movie', language: 'ko' }],
    ['movie', 'Japanese Movies', { playable: '1', type: 'movie', language: 'ja' }],
    ['movie', 'Dutch Movies', { playable: '1', type: 'movie', language: 'nl' }],
    // Series and Anime show what plays in the app; what plays elsewhere is listed on the page of other services.
    ['tv', 'Watch Now', { playable: '1', type: 'tv' }],
    ['tv', 'Science and Discovery', { playable: '1', type: 'tv', genre: 'Documentary' }],
    ['tv', 'History', { playable: '1', type: 'tv', genre: 'History' }],
    ['tv', 'For the Family', { playable: '1', type: 'tv', genre: 'Family' }],
    ['tv', 'Cartoons', { playable: '1', type: 'tv', genre: 'Animation' }],
    ['tv', 'More Cartoons and Shorts', { playable: '1', type: 'movie', genre: 'Animation' }],
    ['anime', 'Watch Now', { playable: '1', anime: '1' }],
    ['anime', 'Newest', { playable: '1', anime: '1', sort: 'newest' }],
    ['anime', 'Oldest', { playable: '1', anime: '1', sort: 'oldest' }],
    ['anime', 'More Animation', { playable: '1', genre: 'Animation' }],
    ['more', 'Netflix Series', { type: 'tv', service: 'Netflix' }],
    ['more', 'Top Rated Series', { type: 'tv', sort: 'rating' }],
    ['more', 'Drama Series', { type: 'tv', genre: 'Drama' }],
    ['more', 'Comedy Series', { type: 'tv', genre: 'Comedy' }],
    ['more', 'Crime Series', { type: 'tv', genre: 'Crime' }],
    ['more', 'Korean Series', { type: 'tv', language: 'ko' }],
    ['more', 'Dutch Series', { type: 'tv', language: 'nl' }],
    ['more', 'Anime Movies', { anime: '1', type: 'movie' }],
    ['more', 'Anime on Netflix', { anime: '1', service: 'Netflix' }],
    ['more', 'Anime on Crunchyroll', { anime: '1', service: 'Crunchyroll' }]
  ];
  defaults.forEach(([page, title, q], i) => run('INSERT INTO rows(page,title,query,position) VALUES(?,?,?,?)', page, title, JSON.stringify(q), i));
}

// The home page: complete films that play inside the app.
if (!get(`SELECT 1 FROM rows WHERE page='home'`)) {
  [['Popular Now', {}], ['Series', { type: 'tv' }], ['Comedy', { genre: 'Comedy' }], ['Horror', { genre: 'Horror' }], ['Science Fiction', { genre: 'Science Fiction' }], ['Crime', { genre: 'Crime' }], ['Thriller', { genre: 'Thriller' }],
    ['Western', { genre: 'Western' }], ['Animation', { genre: 'Animation' }], ['Adventure', { genre: 'Adventure' }], ['Romance', { genre: 'Romance' }], ['Drama', { genre: 'Drama' }], ['War', { genre: 'War' }],
    ['Documentaries', { genre: 'Documentary' }], ['Music', { genre: 'Music' }], ['Newer Free Films', { yearFrom: '1970' }], ['The 1930s to 1960s', { yearFrom: '1930', yearTo: '1969' }], ['Silent Era', { yearTo: '1929' }]]
    .forEach(([title, q], i) => run('INSERT INTO rows(page,title,query,position) VALUES(?,?,?,?)', 'home', title, JSON.stringify({ playable: '1', ...q }), i));
}

// A fresh install has nothing to back up yet; the first backup follows a day later.
if (fresh) run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', 'job:backup', String(now()), now() + 400 * 864e5);
