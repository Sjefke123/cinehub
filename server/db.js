import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, rmSync, createReadStream, createWriteStream } from 'node:fs';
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

// A backup chosen under Admin replaces the database at the next start; the current one is kept beside the backups.
const restore = join(DATA_DIR, 'restore.db');
if (existsSync(restore)) {
  const live = join(DATA_DIR, 'app.db');
  if (existsSync(live)) { const old = new DatabaseSync(live); old.exec('PRAGMA wal_checkpoint(TRUNCATE)'); old.close(); renameSync(live, join(DATA_DIR, 'backups', `before-restore-${Date.now()}.db`)); }
  for (const x of ['-wal', '-shm']) rmSync(live + x, { force: true });
  renameSync(restore, live);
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
CREATE INDEX IF NOT EXISTS titles_trailer ON titles(popularity DESC) WHERE json_extract(detail,'$.trailer') IS NOT NULL;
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
CREATE TABLE IF NOT EXISTS blocked(profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE, PRIMARY KEY(profile_id, title_id));
CREATE TABLE IF NOT EXISTS usage(profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, day TEXT NOT NULL, seconds REAL NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(profile_id, day));
CREATE TABLE IF NOT EXISTS follows(profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(profile_id, kind, name));
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY, profile_id INTEGER NOT NULL REFERENCES profiles ON DELETE CASCADE, title_id INTEGER NOT NULL REFERENCES titles ON DELETE CASCADE,
  stars INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, UNIQUE(profile_id, title_id));
CREATE TABLE IF NOT EXISTS verifications(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS adapters(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, health TEXT NOT NULL DEFAULT 'not checked', detail TEXT, ms INTEGER, checked INTEGER, synced INTEGER, items INTEGER);
CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(name, title_id UNINDEXED, season UNINDEXED, episode UNINDEXED, tokenize="unicode61 remove_diacritics 2");
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, secret INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, area TEXT NOT NULL, message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL);
`);

// Columns added after the first release. Existing rows keep their data.
for (const [table, column, type] of [['titles', 'kids', 'INTEGER'], ['sources', 'content', 'TEXT'], ['profiles', 'daily_minutes', 'INTEGER NOT NULL DEFAULT 0'], ['profiles', 'autostart', 'INTEGER NOT NULL DEFAULT 0'], ['users', 'verified', 'INTEGER NOT NULL DEFAULT 0']])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name=?`).get(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);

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

// Default rows. A new version of this list replaces rows the administrator never changed.
const P = { playable: '1' }, M = { ...P, type: 'movie' }, T = { ...P, type: 'tv' }, A = { anime: '1' }, K = { ...P, kids: '1' };
const ROWS = {
  home: [['Popular Movies', M], ['Popular Series', T], ['Popular Anime', { ...P, ...A }], ['Kids & Family', K], ['Recently Added', { ...P, sort: 'added' }], ['Famous Movies: Trailers', { trailer: '1', type: 'movie' }],
    ['Best Action', { ...P, genre: 'Action' }], ['Best Animation', { ...M, genre: 'Animation' }], ['Science Fiction', { ...P, genre: 'Science Fiction' }], ['Horror', { ...P, genre: 'Horror' }],
    ['Popular Documentaries', { ...M, genre: 'Documentary' }], ['Nature', { ...P, genre: 'Nature' }], ['Famous Series: Trailers', { trailer: '1', type: 'tv' }], ['Drama', { ...P, genre: 'Drama' }], ['Comedy', { ...P, genre: 'Comedy' }],
    ['Technology and Space', { ...P, genre: 'Technology' }], ['Sport', { ...P, genre: 'Sport' }], ['Music', { ...P, genre: 'Music' }], ['Games', { ...P, genre: 'Gaming' }], ['Hidden Gems', { ...M, gems: '1' }], ['Coming Soon', { soon: '1' }], ['Top Rated on Other Services', { sort: 'rating', yearFrom: '2000' }]],
  movie: [['Full Length Movies', { ...M, long: '1' }], ['Famous Movies: Trailers', { trailer: '1', type: 'movie' }], ['Animation', { ...M, genre: 'Animation' }], ['Science Fiction', { ...M, genre: 'Science Fiction' }], ['Horror', { ...M, genre: 'Horror' }], ['Drama', { ...M, genre: 'Drama' }],
    ['Documentaries', { ...M, genre: 'Documentary' }], ['Nature', { ...M, genre: 'Nature' }], ['Thriller', { ...M, genre: 'Thriller' }], ['Action', { ...M, genre: 'Action' }], ['Comedy', { ...M, genre: 'Comedy' }], ['Newest', { ...M, sort: 'newest' }],
    ['Superhero Trailers', { trailer: '1', type: 'movie', genre: 'Superhero' }], ['Animated Movies: Trailers', { trailer: '1', type: 'movie', genre: 'Animation' }], ['Coming Soon', { soon: '1', type: 'movie' }]],
  tv: [['Watch Now', T], ['Famous Series: Trailers', { trailer: '1', type: 'tv' }], ['Cartoons', { ...T, genre: 'Animation' }], ['Science and Discovery', { ...T, genre: 'Documentary' }], ['Learn Something', { ...T, genre: 'Education' }], ['Comedy', { ...T, genre: 'Comedy' }],
    ['Action and Adventure', { ...T, genre: 'Action' }], ['Technology and Space', { ...T, genre: 'Technology' }], ['Sport', { ...T, genre: 'Sport' }], ['Music', { ...T, genre: 'Music' }], ['For the Family', { ...T, genre: 'Family' }], ['Coming Soon', { soon: '1', type: 'tv' }]],
  anime: [['Watch Now', { ...P, ...A }], ['English Dub', { ...P, ...A, audio: 'dub' }], ['Subtitled', { ...P, ...A, audio: 'sub' }], ['Trailers', { ...A, trailer: '1' }], ['Popular Series on Other Services', { ...A, type: 'tv', playable: 'other' }], ['Anime Movies', { ...A, type: 'movie', sort: 'popularity' }],
    ['On Netflix', { ...A, service: 'Netflix' }], ['On Crunchyroll', { ...A, service: 'Crunchyroll' }], ['Coming Soon', { ...A, soon: '1' }]],
  kids: [['Watch Now', { ...K, type: 'tv' }], ['Pokémon and Anime', { ...K, ...A }], ['Cartoons', { ...K, type: 'tv', genre: 'Animation' }], ['Learn and Discover', { ...K, genre: 'Education' }], ['Animals', { ...K, genre: 'Animals' }], ['Adventures', { ...K, genre: 'Adventure' }], ['Songs', { ...K, genre: 'Music' }],
    ['Movies and Shorts', { ...K, type: 'movie' }], ['Movie Trailers', { kids: '1', trailer: '1' }]],
  more: [['Trending Movies', { type: 'movie', sort: 'popularity', yearFrom: '2000' }], ['Popular Series', { type: 'tv', sort: 'popularity' }], ['On Netflix', { service: 'Netflix', sort: 'popularity', yearFrom: '2000' }], ['New Releases', { sort: 'newest' }], ['Top Rated', { sort: 'rating', yearFrom: '2000' }],
    ['Popular Anime', { ...A, sort: 'popularity' }], ['On Disney Plus', { service: 'Disney Plus', yearFrom: '2000' }], ['On Prime Video', { service: 'Amazon Prime Video' }], ['On Apple TV', { service: 'Apple TV', yearFrom: '2000' }], ['On HBO Max', { service: 'HBO Max' }], ['On Videoland', { service: 'Videoland' }],
    ['Netflix Series', { type: 'tv', service: 'Netflix' }], ['Top Rated Series', { type: 'tv', sort: 'rating' }], ['Drama Series', { type: 'tv', genre: 'Drama' }], ['Comedy Series', { type: 'tv', genre: 'Comedy' }], ['Crime Series', { type: 'tv', genre: 'Crime' }], ['Korean Series', { type: 'tv', language: 'ko' }], ['Dutch Series', { type: 'tv', language: 'nl' }],
    ['Anime on Netflix', { ...A, service: 'Netflix' }], ['Anime on Crunchyroll', { ...A, service: 'Crunchyroll' }]]
};
const VERSION = 'rows:3';
if (!get('SELECT 1 FROM cache WHERE key=?', VERSION)) {
  if (!get(`SELECT 1 FROM cache WHERE key='rows:edited'`)) {
    run('DELETE FROM rows');
    for (const [page, list] of Object.entries(ROWS)) list.forEach(([title, q], i) => run('INSERT INTO rows(page,title,query,position) VALUES(?,?,?,?)', page, title, JSON.stringify(q), i));
  }
  run('INSERT INTO cache VALUES(?,?,?)', VERSION, '1', 9e15);
}

// A fresh install has nothing to back up yet; the first backup follows a day later.
if (fresh) run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', 'job:backup', String(now()), now() + 400 * 864e5);
