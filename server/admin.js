import { statSync, readdirSync, createReadStream, unlinkSync, copyFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { db, all, get, run, now, log, setting, setSetting, SETTING_DEFS, DATA_DIR } from './db.js';
import { fail } from './auth.js';
import { route, resetLink } from './routes.js';
import * as tmdb from './tmdb.js';
import * as ext from './external.js';
import { openSync, openState } from './open.js';
import { receive, removeFile } from './uploads.js';
import { checkSource, checkAll } from './media.js';
import { index } from './catalog.js';
import { mailConfigured } from './mail.js';
import { listAdapters, setEnabled, checkAdapter, syncAdapter, ADAPTERS } from './adapters.js';
import { clearPages } from './catalog.js';

const A = (m, p, h) => route(m, '/api/admin' + p, 'admin', h);
const count = sql => get(sql).n;

A('GET', '/stats', () => ({
  users: count('SELECT COUNT(*) n FROM users'), profiles: count('SELECT COUNT(*) n FROM profiles'),
  movies: count(`SELECT COUNT(*) n FROM titles WHERE type='movie'`), series: count(`SELECT COUNT(*) n FROM titles WHERE type='tv'`),
  anime: count('SELECT COUNT(*) n FROM titles WHERE anime=1'), sources: count('SELECT COUNT(*) n FROM sources WHERE active=1'),
  brokenSources: count(`SELECT COUNT(*) n FROM sources WHERE status='broken'`), pendingSources: count('SELECT COUNT(*) n FROM sources WHERE active=0'),
  downloads: count('SELECT COUNT(*) n FROM downloads'), hoursWatched: Math.round((get('SELECT SUM(position) n FROM progress').n || 0) / 3600),
  topWatched: all('SELECT t.name, COUNT(DISTINCT p.profile_id) viewers FROM progress p JOIN titles t ON t.id=p.title_id GROUP BY t.id ORDER BY viewers DESC LIMIT 10'),
  playableMovies: count(`SELECT COUNT(DISTINCT s.title_id) n FROM sources s JOIN titles t ON t.id=s.title_id WHERE t.type='movie' AND s.active=1 AND s.status!='broken'`),
  playableSeries: count(`SELECT COUNT(DISTINCT s.title_id) n FROM sources s JOIN titles t ON t.id=s.title_id WHERE t.type='tv' AND s.active=1 AND s.status!='broken'`),
  episodes: count(`SELECT COUNT(*) n FROM sources WHERE episode>0 AND active=1 AND status!='broken'`), trailers: count(`SELECT COUNT(*) n FROM titles WHERE json_extract(detail,'$.trailer') IS NOT NULL`),
  kidsTitles: count('SELECT COUNT(*) n FROM titles WHERE COALESCE(age,kids)<=12'), providers: count('SELECT COUNT(*) n FROM providers WHERE enabled=1'), adapters: ADAPTERS.length,
  activeWeek: get('SELECT COUNT(DISTINCT profile_id) n FROM progress WHERE updated>?', now() - 7 * 864e5).n, errorsToday: get(`SELECT COUNT(*) n FROM logs WHERE level='error' AND at>?`, now() - 864e5).n, reports: get(`SELECT COUNT(*) n FROM logs WHERE area='report' AND at>?`, now() - 7 * 864e5).n,
  database: get('PRAGMA quick_check').quick_check, uptime: Math.round(process.uptime()), memoryBytes: process.memoryUsage().rss, node: process.version,
  dbBytes: statSync(join(DATA_DIR, 'app.db')).size, sync: tmdb.syncState, open: openState
}));

A('GET', '/users', () => all('SELECT id,email,role,blocked,created,last_login, (SELECT COUNT(*) FROM profiles WHERE user_id=users.id) profiles FROM users ORDER BY id'));
const otherUser = (s, id) => {
  if (+id === s.user.id) throw fail(400, 'You cannot do this to your own account');
  return get('SELECT * FROM users WHERE id=?', +id) || (() => { throw fail(404, 'User not found'); })();
};
A('PUT', '/users/:id', ({ s, params, body }) => {
  const u = otherUser(s, params.id);
  if (body.blocked !== undefined) {
    run('UPDATE users SET blocked=? WHERE id=?', body.blocked ? 1 : 0, u.id);
    if (body.blocked) run('DELETE FROM sessions WHERE user_id=?', u.id);
  }
  if (['user', 'admin'].includes(body.role)) run('UPDATE users SET role=? WHERE id=?', body.role, u.id);
  log('info', 'admin', `${s.user.email} changed account ${u.id}`);
  return { ok: true };
});
A('DELETE', '/users/:id', ({ s, params }) => { run('DELETE FROM users WHERE id=?', otherUser(s, params.id).id); return { ok: true }; });
A('POST', '/users/:id/reset', ({ req, params }) => {
  const u = get('SELECT id FROM users WHERE id=?', +params.id);
  if (!u) throw fail(404, 'User not found');
  return { link: resetLink(req, u.id) };
});

A('GET', '/titles', ({ query }) => all(`SELECT id,source,type,name,year,hidden,featured,certification,kids,
  (SELECT COUNT(*) FROM sources WHERE title_id=titles.id) sources FROM titles WHERE name LIKE ? ORDER BY popularity DESC LIMIT 100`, `%${query.q || ''}%`));
A('POST', '/titles', ({ body }) => {
  if (!String(body.name || '').trim() || !['movie', 'tv'].includes(body.type)) throw fail(400, 'Name and type are required');
  const { id } = get(`INSERT INTO titles(source,ext_id,type,name,overview,year,poster,age,popularity,added) VALUES('manual',?,?,?,?,?,?,?,0,?) RETURNING id`,
    String(now()), body.type, body.name.trim(), body.overview || '', +body.year || null, /^https:\/\//.test(body.poster || '') ? body.poster : null,
    body.age === '' || body.age == null ? null : +body.age, now());
  index(id);
  return { id };
});
A('PUT', '/titles/:id', ({ params, body }) => {
  for (const k of ['hidden', 'featured']) if (body[k] !== undefined) run(`UPDATE titles SET ${k}=? WHERE id=?`, body[k] ? 1 : 0, +params.id);
  // "kids" is our own pick with a minimum age; the official rating stays untouched.
  if (body.kids !== undefined) run('UPDATE titles SET kids=? WHERE id=?', [0, 6, 9, 12].includes(body.kids) ? body.kids : null, +params.id);
  clearPages();
  return { ok: true };
});
A('POST', '/titles/:id/refresh', async ({ params }) => {
  const t = get(`SELECT * FROM titles WHERE id=? AND source='tmdb'`, +params.id);
  if (!t) throw fail(400, 'Only TMDB titles can be refreshed');
  run('DELETE FROM cache WHERE key LIKE ?', `%/${t.type}/${t.ext_id}?%`);
  await tmdb.detail(t.type, t.ext_id);
  return { ok: true };
});
A('DELETE', '/titles/:id', ({ params }) => { for (const s of all('SELECT url FROM sources WHERE title_id=?', +params.id)) removeFile(s.url); run('DELETE FROM titles WHERE id=?', +params.id); run('DELETE FROM titles_fts WHERE rowid=?', +params.id); return { ok: true }; });

A('GET', '/sources', () => all('SELECT s.*, t.name title FROM sources s JOIN titles t ON t.id=s.title_id ORDER BY s.active, s.id DESC LIMIT 500'));
function sourceInput(body) {
  if (!['mp4', 'hls', 'youtube'].includes(body.kind)) throw fail(400, 'Type must be mp4, hls or youtube');
  const license = String(body.license || '').trim();
  if (license.length < 3) throw fail(400, 'State the licence or permission that allows playing this');
  let url = String(body.url || '').trim();
  if (body.kind === 'youtube') { url = ext.youtubeId(url); if (!url) throw fail(400, 'Not a valid YouTube link'); }
  else if (!(url.startsWith('https://') || (process.env.ALLOW_LOCAL_SOURCES === '1' && url.startsWith('http://')))) throw fail(400, 'The source must be an https address');
  const subtitles = (Array.isArray(body.subtitles) ? body.subtitles : []).filter(t => /^https?:\/\//.test(t.url))
    .map(t => ({ lang: String(t.lang || 'und').slice(0, 8), label: String(t.label || t.lang || 'Subtitles').slice(0, 40), url: t.url }));
  const num = v => v === '' || v == null ? null : +v;
  return [+body.season | 0, +body.episode | 0, body.kind, url, String(body.label || '').slice(0, 60), String(body.quality || '').slice(0, 20),
    String(body.audio || '').slice(0, 60), JSON.stringify(subtitles), license, body.kind === 'mp4' && body.downloadable ? 1 : 0, num(body.introStart), num(body.introEnd)];
}
A('POST', '/sources', async ({ body }) => {
  if (!get('SELECT 1 FROM titles WHERE id=?', +body.titleId)) throw fail(404, 'Title not found');
  const values = sourceInput(body);
  const src = get(`INSERT INTO sources(season,episode,kind,url,label,quality,audio,subtitles,license,downloadable,intro_start,intro_end,title_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`, ...values, +body.titleId);
  return { id: src.id, status: await checkSource(src) };
});
A('PUT', '/sources/:id', ({ params, body }) => {
  for (const [k, col] of [['active', 'active'], ['downloadable', 'downloadable']])
    if (body[k] !== undefined) run(`UPDATE sources SET ${col}=? WHERE id=?`, body[k] ? 1 : 0, +params.id);
  return { ok: true };
});
route('POST', '/api/admin/upload', 'admin', ({ req, query }) => receive(req, query), true);
A('PUT', '/sources/:id/subtitles', ({ params, body }) => {
  const s = get('SELECT * FROM sources WHERE id=?', +params.id);
  if (!s || typeof body.text !== 'string' || !body.text.includes('-->')) throw fail(400, 'Choose an .srt or .vtt subtitle file');
  const lang = String(body.lang || 'en').slice(0, 8), label = String(body.label || lang).slice(0, 40);
  run('UPDATE sources SET subtitles=? WHERE id=?', JSON.stringify([...JSON.parse(s.subtitles || '[]').filter(t => t.label !== label), { lang, label, text: body.text }]), s.id);
  return { ok: true };
});
A('DELETE', '/sources/:id', ({ params }) => { const s = get('SELECT url FROM sources WHERE id=?', +params.id); if (s) removeFile(s.url); run('DELETE FROM sources WHERE id=?', +params.id); return { ok: true }; });
A('POST', '/sources/:id/check', async ({ params }) => {
  const s = get('SELECT * FROM sources WHERE id=?', +params.id);
  if (!s) throw fail(404, 'Source not found');
  return { status: await checkSource(s) };
});
A('POST', '/check-all', () => checkAll());

A('GET', '/archive', ({ query }) => ext.archiveSearch(query.q, +query.page || 1));
A('POST', '/archive', ({ body }) => ext.archiveImport(String(body.identifier || ''), +body.titleId || null));

A('GET', '/providers', () => all('SELECT p.*, (SELECT COUNT(DISTINCT title_id) FROM availability WHERE provider_id=p.id) titles FROM providers p ORDER BY name'));
A('POST', '/providers', ({ body }) => {
  if (!String(body.name || '').trim() || !/^https:\/\//.test(body.website || '')) throw fail(400, 'Name and https website are required');
  run('INSERT INTO providers(name,website) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET website=excluded.website', body.name.trim(), body.website);
  return { ok: true };
});
A('PUT', '/providers/:id', ({ params, body }) => { run('UPDATE providers SET enabled=? WHERE id=?', body.enabled ? 1 : 0, +params.id); return { ok: true }; });
A('POST', '/availability', ({ body }) => {
  if (!['free', 'ads', 'subscription', 'rent', 'buy'].includes(body.kind) || !/^https:\/\//.test(body.link || '')) throw fail(400, 'Kind and https link are required');
  if (!get('SELECT 1 FROM titles WHERE id=?', +body.titleId) || !get('SELECT 1 FROM providers WHERE id=?', +body.providerId)) throw fail(404, 'Title or service not found');
  run('INSERT OR REPLACE INTO availability VALUES(?,?,?,?,?,?)', +body.titleId, +body.providerId, body.kind, setting('region'), body.link, now());
  return { ok: true };
});

/* ---------- outside sources ---------- */
A('GET', '/adapters', () => listAdapters());
A('PUT', '/adapters/:id', ({ params, body }) => { setEnabled(params.id, !!body.enabled); return { ok: true }; });
A('POST', '/adapters/:id/check', ({ params }) => checkAdapter(params.id));
A('POST', '/adapters/:id/sync', ({ params }) => { syncAdapter(params.id); return { ok: true }; });

A('GET', '/rows', () => all('SELECT * FROM rows ORDER BY page,position,id'));
const edited = () => run(`INSERT OR REPLACE INTO cache VALUES('rows:edited','1',?)`, 9e15);
function rowInput(body) {
  let q;
  try { q = typeof body.query === 'string' ? JSON.parse(body.query) : body.query; } catch { throw fail(400, 'Filter is not valid JSON'); }
  if (!String(body.title || '').trim() || !['home', 'movie', 'tv', 'anime', 'kids', 'more'].includes(body.page) || !q || typeof q !== 'object') throw fail(400, 'Title, page and filter are required');
  return [body.title.trim(), body.page, JSON.stringify(q), +body.position || 0, body.enabled === false ? 0 : 1];
}
A('POST', '/rows', ({ body }) => { edited(); run('INSERT INTO rows(title,page,query,position,enabled) VALUES(?,?,?,?,?)', ...rowInput(body)); return { ok: true }; });
A('PUT', '/rows/:id', ({ params, body }) => { edited(); run('UPDATE rows SET title=?,page=?,query=?,position=?,enabled=? WHERE id=?', ...rowInput(body), +params.id); return { ok: true }; });
A('DELETE', '/rows/:id', ({ params }) => { edited(); run('DELETE FROM rows WHERE id=?', +params.id); return { ok: true }; });

A('GET', '/settings', () => Object.fromEntries(Object.entries(SETTING_DEFS).map(([k, d]) =>
  [k, d.secret ? { secret: true, set: !!setting(k) } : { value: setting(k) }])));
A('PUT', '/settings', ({ s, body }) => {
  for (const [k, v] of Object.entries(body)) {
    if (!(k in SETTING_DEFS)) throw fail(400, 'Unknown setting');
    setSetting(k, String(v).trim());
    log('info', 'admin', `${s.user.email} changed setting ${k}`);
  }
  if ('language' in body || 'tmdb_key' in body) run(`DELETE FROM cache WHERE key NOT LIKE 'rows:%' AND key NOT LIKE 'job:%' AND key!='calendar'`);
  return { ok: true };
});

export async function apiStatus() {
  const probe = async (name, url) => {
    const start = now();
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      await r.body?.cancel();
      return { name, ok: r.ok, detail: `status ${r.status}`, ms: now() - start };
    } catch (e) { return { name, ok: false, detail: e.cause?.code || e.message, ms: now() - start }; }
  };
  const tm = async () => {
    if (!tmdb.configured()) return { name: 'TMDB', ok: false, detail: 'not set up (optional)' };
    const start = now();
    try { run(`DELETE FROM cache WHERE key LIKE '%/configuration?%'`); await tmdb.tmdb('/configuration'); return { name: 'TMDB', ok: true, detail: 'key accepted', ms: now() - start }; }
    catch (e) { return { name: 'TMDB', ok: false, detail: e.cause?.code || e.message, ms: now() - start }; }
  };
  return Promise.all([tm(),
    probe('Internet Archive', `${process.env.ARCHIVE_BASE || 'https://archive.org'}/metadata/__status__`),
    probe('YouTube', `${process.env.YOUTUBE_BASE || 'https://www.youtube.com'}/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DaqzKE5sdS8s`),
    probe('Jikan (anime)', `${process.env.JIKAN_BASE || 'https://api.jikan.moe/v4'}/seasons/now?limit=1`),
    { name: 'Google sign-in', ok: !!(setting('google_client_id') && setting('google_client_secret')), detail: setting('google_client_id') ? 'set' : 'not set: enter client ID and secret' },
    { name: 'Email (SMTP)', ok: mailConfigured(), detail: mailConfigured() ? 'set, not tested' : 'not set' }]);
}
A('GET', '/status', () => apiStatus());
A('POST', '/sync', ({ body }) => {
  if (!body.tmdbOnly) openSync();
  if (tmdb.configured()) tmdb.sync();
  return { ok: true };
});

A('GET', '/logs', ({ query }) => all(`SELECT * FROM logs WHERE (?='' OR level=?) ORDER BY id DESC LIMIT 300`, query.level || '', query.level || ''));
A('GET', '/downloads', () => all(`SELECT d.id,d.created,u.email,p.name profile,t.name title,s.quality FROM downloads d
  JOIN profiles p ON p.id=d.profile_id JOIN users u ON u.id=p.user_id JOIN sources s ON s.id=d.source_id JOIN titles t ON t.id=s.title_id ORDER BY d.id DESC LIMIT 200`));

const BACKUPS = join(DATA_DIR, 'backups');
export function backup() {
  const name = `app-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  db.prepare('VACUUM INTO ?').run(join(BACKUPS, name));
  for (const old of readdirSync(BACKUPS).filter(f => f.endsWith('.db')).sort().slice(0, -14)) unlinkSync(join(BACKUPS, old));
  log('info', 'backup', `Backup created: ${name}`);
  return name;
}
A('GET', '/backups', () => readdirSync(BACKUPS).filter(f => f.endsWith('.db')).sort().reverse().map(name => ({ name, size: statSync(join(BACKUPS, name)).size })));
// The chosen backup takes effect when the server starts again; the present database is kept as a file.
A('POST', '/backups/:name/restore', ({ s, params }) => {
  if (!/^app-[\w-]+\.db$/.test(params.name) || !readdirSync(BACKUPS).includes(params.name)) throw fail(404, 'Not found');
  const test = new DatabaseSync(join(BACKUPS, params.name), { readOnly: true });
  const good = test.prepare('PRAGMA quick_check').get().quick_check === 'ok'; test.close();
  if (!good) throw fail(400, 'This backup is damaged');
  copyFileSync(join(BACKUPS, params.name), join(DATA_DIR, 'restore.db'));
  log('warn', 'backup', `${s.user.email} chose ${params.name} to be restored at the next start`);
  return { ok: true };
});
A('POST', '/backups', () => ({ name: backup() }));
A('GET', '/backups/:name', ({ res, params }) => {
  if (!/^app-[\w-]+\.db$/.test(params.name)) throw fail(404, 'Not found');
  const path = join(BACKUPS, params.name);
  const { size } = statSync(path);
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Content-Disposition': `attachment; filename="${params.name}"` });
  createReadStream(path).pipe(res);
});
