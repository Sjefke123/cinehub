import { all, get, run, now, setting, log } from './db.js';
import * as auth from './auth.js';
import { fail } from './auth.js';
import * as catalog from './catalog.js';
import * as tmdb from './tmdb.js';
import * as open from './open.js';
import * as ext from './external.js';
import { checkSource, proxy, safeFetch, toVtt } from './media.js';
import { isUpload, sendFile } from './uploads.js';
import { sendMail, mailConfigured } from './mail.js';

export const routes = [];
// access: 'open' | 'user' | 'profile' | 'admin'
export function route(method, pattern, access, handler, raw = false) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, access, handler, raw }); // raw: the handler reads the body itself
}

export const day = (t = now()) => new Date(t).toISOString().slice(0, 10);
/* ---------- screen time ---------- */
export function screenTime(profile) {
  const used = get('SELECT seconds FROM usage WHERE profile_id=? AND day=?', profile.id, day())?.seconds || 0;
  return { limit: profile.daily_minutes, used: Math.round(used / 60), over: profile.daily_minutes > 0 && used >= profile.daily_minutes * 60 };
}
// Called while something plays. Only the time that really passed since the last sign of life counts.
export function countTime(profile) {
  const row = get('SELECT seconds,last FROM usage WHERE profile_id=? AND day=?', profile.id, day()), gap = row ? (now() - row.last) / 1000 : 0;
  run('INSERT INTO usage(profile_id,day,seconds,last) VALUES(?,?,?,?) ON CONFLICT(profile_id,day) DO UPDATE SET seconds=excluded.seconds,last=excluded.last', profile.id, day(), (row?.seconds || 0) + (gap < 60 ? gap : 0), now());
  if (screenTime(profile).over) throw fail(423, 'Screen time is over for today');
}
const publicProfile = p => p && { id: p.id, name: p.name, avatar: p.avatar, kids: !!p.kids, maxAge: p.max_age, hasPin: !!p.pin, dailyMinutes: p.daily_minutes, autostart: !!p.autostart, blocked: get('SELECT COUNT(*) n FROM blocked WHERE profile_id=?', p.id).n };
const myProfiles = u => all('SELECT * FROM profiles WHERE user_id=? ORDER BY id', u.id).map(publicProfile);
export const baseUrl = req => setting('public_url').replace(/\/$/, '') || `${auth.secure(req) ? 'https' : 'http'}://${req.headers.host}`;

/* ---------- accounts ---------- */
route('GET', '/api/me', 'open', ({ s }) => ({
  user: s?.user || null, profile: publicProfile(s?.profile) || null, profiles: s ? myProfiles(s.user) : [],
  site: setting('site_name'), google: !!(setting('google_client_id') && setting('google_client_secret')),
  registration: setting('registration') === 'open', time: s?.profile ? screenTime(s.profile) : null, mail: mailConfigured() && !!setting('public_url'), verified: s ? !!get('SELECT verified FROM users WHERE id=?', s.user.id)?.verified : false, catalogReady: !!get('SELECT 1 FROM titles LIMIT 1'),
  // Poster wall behind the sign-in form. Anyone can see it, so darker genres stay out.
  wall: s ? [] : all(`SELECT poster FROM titles WHERE hidden=0 AND poster IS NOT NULL AND (COALESCE(age,kids)<=12 OR (age IS NULL AND source='tvmaze' AND genres NOT LIKE '%Horror%' AND genres NOT LIKE '%Thriller%' AND genres NOT LIKE '%Crime%')) ORDER BY popularity DESC LIMIT 48`).map(t => t.poster)
}));

route('POST', '/api/register', 'open', async ({ req, res, body, ip }) => {
  if (setting('registration') !== 'open') throw fail(403, 'Registration is closed');
  auth.limit(`reg:${ip}`, 20);
  const email = auth.checkCredentials(body.email, body.password);
  const id = await auth.createUser(email, body.password);
  auth.startSession(req, res, id);
  sendVerification(req, id, email);
  return { ok: true };
});

route('POST', '/api/login', 'open', async ({ req, res, body, ip }) => {
  const email = String(body.email || '').trim().toLowerCase();
  auth.limit(`login:${ip}`, 50); auth.limit(`login:${email}`, 10);
  const u = get('SELECT * FROM users WHERE email=?', email);
  const good = await auth.verifyPassword(body.password, u?.pass);
  if (!u || !good) throw fail(401, 'Wrong email address or password');
  if (u.blocked) throw fail(403, 'This account is blocked');
  auth.startSession(req, res, u.id);
  return { ok: true };
});

route('POST', '/api/logout', 'user', ({ req, res, s }) => {
  run('DELETE FROM sessions WHERE token_hash=?', s.hash);
  res.setHeader('Set-Cookie', auth.cookie(req, 'sid', '', 0));
  return { ok: true };
});

export function sendVerification(req, userId, email) {
  if (!mailConfigured() || !setting('public_url')) return false;
  const t = auth.token();
  run('DELETE FROM verifications WHERE user_id=? OR expires<?', userId, now()); run('INSERT INTO verifications VALUES(?,?,?)', auth.sha(t), userId, now() + 2 * 864e5);
  sendMail(email, 'Confirm your email address', `Confirm your address within two days:\n${baseUrl(req)}/#/verify/${t}\n`).catch(e => log('error', 'mail', e.message));
  return true;
}
export function resetLink(req, userId) {
  const t = auth.token();
  run('DELETE FROM resets WHERE user_id=? OR expires<?', userId, now());
  run('INSERT INTO resets VALUES(?,?,?)', auth.sha(t), userId, now() + 3600e3);
  return `${baseUrl(req)}/#/reset/${t}`;
}

route('POST', '/api/forgot', 'open', async ({ req, body, ip }) => {
  auth.limit(`forgot:${ip}`, 5);
  if (!mailConfigured()) throw fail(503, 'Email is not set up. Ask the administrator for a reset link.');
  // Without a fixed public URL the Host header could be forged to steal the token.
  if (!setting('public_url')) throw fail(503, 'The administrator must set the public address first.');
  const u = get('SELECT * FROM users WHERE email=?', String(body.email || '').trim().toLowerCase());
  if (u && !u.blocked) sendMail(u.email, 'Reset your password', `Set a new password within one hour:\n${resetLink(req, u.id)}\n`)
    .catch(e => log('error', 'mail', e.message));
  return { ok: true };
});

route('POST', '/api/reset', 'open', async ({ body, ip }) => {
  auth.limit(`reset:${ip}`, 10);
  auth.checkCredentials('x@x.nl', body.password);
  const r = get('SELECT * FROM resets WHERE token_hash=? AND expires>?', auth.sha(String(body.token || '')), now());
  if (!r) throw fail(400, 'This reset link is invalid or has expired');
  run('UPDATE users SET pass=? WHERE id=?', await auth.hashPassword(body.password), r.user_id);
  run('DELETE FROM resets WHERE user_id=?', r.user_id);
  run('DELETE FROM sessions WHERE user_id=?', r.user_id);
  return { ok: true };
});

route('DELETE', '/api/account', 'user', async ({ s, body }) => {
  if (s.user.role === 'admin' && get(`SELECT COUNT(*) n FROM users WHERE role='admin'`).n === 1) throw fail(400, 'You are the only administrator');
  const u = get('SELECT * FROM users WHERE id=?', s.user.id);
  if (u.pass && !await auth.verifyPassword(body.password, u.pass)) throw fail(401, 'Wrong password');
  run('DELETE FROM users WHERE id=?', u.id);
  return { ok: true };
});

/* ---------- Google login (authorization code flow) ---------- */
const GOOGLE_AUTH = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';

route('GET', '/api/google/start', 'open', ({ req, res }) => {
  if (!setting('google_client_id')) throw fail(503, 'Google sign-in is not set up');
  const state = auth.token();
  const url = new URL(GOOGLE_AUTH());
  url.search = new URLSearchParams({ client_id: setting('google_client_id'), redirect_uri: `${baseUrl(req)}/api/google/callback`,
    response_type: 'code', scope: 'openid email', state });
  res.writeHead(302, { Location: url.toString(), 'Set-Cookie': auth.cookie(req, 'gstate', state, 600) }).end();
});

route('GET', '/api/google/callback', 'open', async ({ req, res, query }) => {
  if (!query.state || query.state !== auth.cookies(req).gstate) throw fail(400, 'Invalid sign-in attempt, please try again');
  const r = await fetch(GOOGLE_TOKEN(), { method: 'POST', body: new URLSearchParams({ code: query.code || '', grant_type: 'authorization_code',
    client_id: setting('google_client_id'), client_secret: setting('google_client_secret'), redirect_uri: `${baseUrl(req)}/api/google/callback` }) });
  if (!r.ok) throw fail(502, 'Google sign-in failed');
  // The ID token comes straight from Google's token endpoint over TLS, so its claims can be read directly.
  const claims = JSON.parse(Buffer.from((await r.json()).id_token.split('.')[1], 'base64url'));
  if (claims.aud !== setting('google_client_id') || !claims.email_verified) throw fail(403, 'Google account not verified');
  const email = claims.email.toLowerCase();
  let u = get('SELECT * FROM users WHERE google_sub=?', claims.sub);
  if (!u) {
    u = get('SELECT * FROM users WHERE email=?', email);
    if (u) {
      // Sign-up does not verify e-mail, so an existing password may belong to someone else: drop it and all sessions.
      run('UPDATE users SET google_sub=?, pass=NULL WHERE id=?', claims.sub, u.id);
      run('DELETE FROM sessions WHERE user_id=?', u.id);
    } else {
      if (setting('registration') !== 'open') throw fail(403, 'Registration is closed');
      u = { id: await auth.createUser(email, null, 'user', claims.sub) };
    }
  }
  if (u.blocked) throw fail(403, 'This account is blocked');
  run('UPDATE users SET verified=1 WHERE id=?', u.id);
  auth.startSession(req, res, u.id);
  res.writeHead(302, { Location: '/' }).end();
});

/* ---------- profiles ---------- */
function profileInput(body) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 20) throw fail(400, 'A profile name is 1 to 20 characters');
  const avatar = body.avatar ? String(body.avatar) : null;
  if (avatar && !(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar) && avatar.length < 200000) && !/^#[0-9a-f]{6}$/i.test(avatar))
    throw fail(400, 'Invalid profile photo (PNG, JPG or WebP, max 150 kB)');
  const kids = body.kids ? 1 : 0;
  let maxAge = [0, 6, 9, 12, 14, 16, 99].includes(+body.maxAge) ? +body.maxAge : 99;
  if (kids && maxAge > 12) maxAge = 12;
  if (body.pin && !/^\d{4}$/.test(body.pin)) throw fail(400, 'The PIN is 4 digits');
  const minutes = Math.min(1440, Math.max(0, Math.round(+body.dailyMinutes) || 0));
  return { name, avatar, kids, maxAge, minutes, autostart: body.autostart && (kids || maxAge < 99) ? 1 : 0 };
}
// Only one profile can open by itself after signing in.
const onlyAutostart = (s, id) => run('UPDATE profiles SET autostart=0 WHERE user_id=? AND id!=?', s.user.id, id);
export const owned = (s, id) => get('SELECT * FROM profiles WHERE id=? AND user_id=?', +id, s.user.id) || (() => { throw fail(404, 'Profile not found'); })();
export const restricted = p => p && (p.kids || p.max_age < 99);
export const adultsOnly = s => { if (restricted(s.profile)) throw fail(403, 'Not allowed in a kids profile'); };

route('POST', '/api/profiles', 'user', async ({ s, body }) => {
  adultsOnly(s);
  if (myProfiles(s.user).length >= 5) throw fail(400, 'Up to 5 profiles');
  const p = profileInput(body);
  const { id } = get('INSERT INTO profiles(user_id,name,avatar,kids,max_age,pin,daily_minutes,autostart) VALUES(?,?,?,?,?,?,?,?) RETURNING id', s.user.id, p.name, p.avatar, p.kids, p.maxAge,
    body.pin ? await auth.hashPassword(body.pin) : null, p.minutes, p.autostart);
  if (p.autostart) onlyAutostart(s, id);
  return { profiles: myProfiles(s.user) };
});

route('PUT', '/api/profiles/:id', 'user', async ({ s, body, params }) => {
  adultsOnly(s);
  const old = owned(s, params.id);
  if (old.pin && old.id !== s.profile?.id && !await auth.verifyPassword(body.currentPin, old.pin)) throw fail(403, 'Wrong PIN');
  const p = profileInput(body);
  const pin = body.removePin ? null : body.pin ? await auth.hashPassword(body.pin) : old.pin;
  run('UPDATE profiles SET name=?,avatar=?,kids=?,max_age=?,pin=?,daily_minutes=?,autostart=? WHERE id=?', p.name, p.avatar, p.kids, p.maxAge, pin, p.minutes, p.autostart, old.id);
  if (p.autostart) onlyAutostart(s, old.id);
  return { profiles: myProfiles(s.user) };
});

route('DELETE', '/api/profiles/:id', 'user', ({ s, params }) => {
  adultsOnly(s);
  const p = owned(s, params.id);
  if (p.pin && p.id !== s.profile?.id) throw fail(403, 'Open this profile with its PIN first');
  if (myProfiles(s.user).length === 1) throw fail(400, 'You need at least one profile');
  run('DELETE FROM profiles WHERE id=?', p.id);
  return { profiles: myProfiles(s.user) };
});

route('POST', '/api/profiles/:id/select', 'user', async ({ s, body, params }) => {
  const p = owned(s, params.id);
  const needs = [];
  if (p.pin) needs.push(p.pin);
  // Leaving a restricted profile for an unrestricted one requires the target's PIN, or the account password.
  else if (restricted(s.profile) && !restricted(p)) {
    const u = get('SELECT pass FROM users WHERE id=?', s.user.id);
    if (u.pass) { auth.limit(`pin:${s.user.id}`, 10); if (!await auth.verifyPassword(body.password, u.pass)) throw fail(403, 'Enter your account password'); }
  }
  for (const hash of needs) { auth.limit(`pin:${s.user.id}`, 10); if (!await auth.verifyPassword(body.pin, hash)) throw fail(403, 'Enter the PIN'); }
  run('UPDATE sessions SET profile_id=? WHERE token_hash=?', p.id, s.hash);
  return { profile: publicProfile(p) };
});

/* ---------- catalogue ---------- */
route('GET', '/api/pages/:name', 'profile', ({ s, params }) => catalog.page(params.name, s.profile));
route('GET', '/api/search', 'profile', async ({ s, query }) => {
  let warning = null;
  if (query.q && query.q.length > 1 && !+query.offset && tmdb.configured()) {
    try { await tmdb.remoteSearch(query.q.slice(0, 100)); } catch (e) { log('warn', 'search', e.message); warning = 'Online search is unavailable right now; showing the local catalogue.'; }
  }
  if (query.q && query.q.length > 1 && !+query.offset && !tmdb.configured()) await open.mazeSearch(query.q.slice(0, 100)).catch(e => log('warn', 'search', e.message));
  const first = query.q && !+query.offset;
  // "netflix" on its own means: show what this service has.
  const service = first && get('SELECT name FROM providers WHERE enabled=1 AND LENGTH(?)>2 AND (name=? COLLATE NOCASE OR name LIKE ?) ORDER BY LENGTH(name) LIMIT 1', query.q.trim(), query.q.trim(), `%${query.q.trim().replace(/[%_]/g, '')}`)?.name;
  const results = catalog.search(query, s.profile, query.limit, query.offset);
  return { results, warning, service: service || null,
    // Titles that cannot be played here are kept apart from the ones that can.
    other: first && query.playable === 'here' ? catalog.search(service && !results.length ? { service, sort: 'popularity' } : { ...query, playable: 'other' }, s.profile, 40) : [],
    episodes: first && !['movie'].includes(query.type) ? catalog.episodes(query.q, s.profile) : [] };
});
route('GET', '/api/suggest', 'profile', ({ s, query }) => String(query.q || '').length < 2 ? [] :
  catalog.search({ q: query.q }, s.profile, 8).map(t => ({ id: t.id, name: t.name, year: t.year, type: t.type })));
let filters = null; // the lists rarely change and take a full pass over the catalogue
route('GET', '/api/filters', 'profile', () => (filters?.until > now() ? filters.data : (filters = { until: now() + (process.env.NO_SEED ? 0 : 60 * 60e3), data: {
  genres: all(`SELECT DISTINCT j.value g FROM titles, json_each(titles.genres) j ORDER BY g`).map(r => r.g),
  languages: all(`SELECT DISTINCT language l FROM titles WHERE language IS NOT NULL ORDER BY l`).map(r => r.l),
  providers: all(`SELECT DISTINCT p.id,p.name FROM providers p JOIN availability a ON a.provider_id=p.id WHERE p.enabled=1 AND a.region=? ORDER BY p.name`, setting('region'))
} }).data));

export function visibleTitle(id, profile) {
  const vis = catalog.visibility(profile);
  const t = get(`SELECT t.* FROM titles t WHERE t.id=? AND ${vis.sql}`, +id, ...vis.params);
  if (!t) throw fail(404, 'Title not found');
  return t;
}

export const publicSource = s => ({ id: s.id, content: s.content || (s.season || s.episode ? 'episode' : 'film'), season: s.season, episode: s.episode, kind: s.kind, url: isUpload(s.url) ? `/api/stream/${s.id}` : s.url, label: s.label, quality: s.quality,
  audio: s.audio, license: s.license, downloadable: !!s.downloadable, introStart: s.intro_start, introEnd: s.intro_end, size: s.size,
  subtitles: JSON.parse(s.subtitles || '[]').map((t, i) => ({ lang: t.lang, label: t.label, src: `/api/subtitles/${s.id}/${i}` })) });

route('GET', '/api/titles/:id', 'profile', async ({ s, params }) => {
  let row = get('SELECT * FROM titles WHERE id=?', +params.id);
  let warning = null;
  if (row?.source === 'tmdb' && tmdb.configured() && !(row.detail_at > now() - 864e5)) {
    try { await tmdb.detail(row.type, row.ext_id); } catch (e) { log('warn', 'detail', e.message); warning = 'Details could not be refreshed.'; }
  }
  if (row?.source === 'tvmaze' && !(row.detail_at > now() - 7 * 864e5)) {
    try { await open.mazeDetail(row.ext_id); } catch (e) { log('warn', 'detail', e.message); if (!row.detail_at) warning = 'Episodes could not be loaded.'; }
  }
  const t = visibleTitle(params.id, s.profile);
  const d = JSON.parse(t.detail || '{}');
  const vis = catalog.visibility(s.profile);
  let similar = (d.similar || []).length ? all(`SELECT t.* FROM titles t WHERE t.source='tmdb' AND t.type=? AND t.ext_id IN (${d.similar.map(() => '?')}) AND ${vis.sql}`,
    t.type, ...d.similar, ...vis.params).map(catalog.card) : [];
  const genre = JSON.parse(t.genres || '[]')[0];
  // Suggest something that can be watched right here.
  if (genre) similar = [...catalog.search({ genre, playable: '1' }, s.profile, 18).filter(x => x.id !== t.id && !similar.some(y => y.id === x.id)), ...similar];
  if (!similar.length && genre) similar = catalog.search({ genre, type: t.type }, s.profile, 12).filter(x => x.id !== t.id);
  return {
    ...catalog.card(t), originalName: t.original_name, releaseDate: t.release_date, language: t.language, countries: t.countries,
    directors: t.directors, cast: d.cast || [], trailer: d.trailer || null, photos: d.photos || [], tagline: d.tagline || null,
    facts: { status: d.status, budget: d.budget, revenue: d.revenue, studios: d.studios || [], networks: d.networks || [], writers: d.writers || [], music: d.music || [] },
    votes: t.votes, runtime: d.runtime || null, spoken: d.spoken || [],
    translations: d.translations || [], seasons: d.seasons || [], similar, warning, credit: d.credit || null, searchLinks: open.searchLinks(t), region: setting('region'),
    providers: all(`SELECT p.id,p.name,p.logo,p.website,a.kind,a.link,a.checked FROM availability a JOIN providers p ON p.id=a.provider_id
      WHERE a.title_id=? AND a.region=? AND p.enabled=1 ORDER BY CASE a.kind WHEN 'free' THEN 0 WHEN 'ads' THEN 1 WHEN 'subscription' THEN 2 ELSE 3 END, p.name`, t.id, setting('region')).filter((p, _, list) => p.kind !== 'page' || !list.some(x => x.name === p.name && x.kind !== 'page')),
    sources: all(`SELECT * FROM sources WHERE title_id=? AND active=1 AND status!='broken' ORDER BY season,episode,CAST(quality AS INTEGER) DESC`, t.id).map(publicSource),
    lists: all('SELECT list FROM lists WHERE profile_id=? AND title_id=?', s.profile.id, t.id).map(r => r.list),
    progress: all('SELECT season,episode,position,duration,updated FROM progress WHERE profile_id=? AND title_id=? ORDER BY updated DESC', s.profile.id, t.id)
  };
});

route('GET', '/api/titles/:id/seasons/:n', 'profile', async ({ s, params }) => {
  const t = visibleTitle(params.id, s.profile);
  const n = +params.n | 0;
  if (t.source === 'tmdb' && tmdb.configured()) return tmdb.season(t.ext_id, n);
  const known = JSON.parse(t.detail || '{}').episodes;
  if (known) return known.filter(e => e.season === n);
  return all('SELECT DISTINCT episode FROM sources WHERE title_id=? AND season=? AND active=1 ORDER BY episode', t.id, n)
    .map(r => ({ number: r.episode, name: `Episode ${r.episode}` }));
});

route('GET', '/api/anime/season', 'profile', ({ s }) => ext.animeSeason(s.profile));
route('GET', '/api/anime/match', 'profile', async ({ s, query }) => ({ title: await ext.matchAnime(String(query.name || '').slice(0, 100), s.profile) }));

/* ---------- personal state ---------- */
route('PUT', '/api/lists/:list/:id', 'profile', ({ s, params }) => {
  // Own collections are lists whose name starts with "c:".
  if (!['watchlist', 'favorites'].includes(params.list) && !/^c:\S.{0,29}$/u.test(params.list)) throw fail(404, 'Unknown list');
  if (params.list.startsWith('c:') && !get('SELECT 1 FROM lists WHERE profile_id=? AND list=?', s.profile.id, params.list) && get(`SELECT COUNT(DISTINCT list) n FROM lists WHERE profile_id=? AND list LIKE 'c:%'`, s.profile.id).n >= 50) throw fail(400, 'Up to 50 collections');
  const t = visibleTitle(params.id, s.profile);
  run('INSERT OR IGNORE INTO lists VALUES(?,?,?,?)', s.profile.id, t.id, params.list, now());
  return { ok: true };
});
route('DELETE', '/api/lists/:list/:id', 'profile', ({ s, params }) => {
  run('DELETE FROM lists WHERE profile_id=? AND title_id=? AND list=?', s.profile.id, +params.id, params.list);
  return { ok: true };
});
route('GET', '/api/library', 'profile', ({ s }) => ({
  continue: catalog.continueWatching(s.profile), watchlist: catalog.listOf(s.profile, 'watchlist'), favorites: catalog.listOf(s.profile, 'favorites'),
  collections: all(`SELECT DISTINCT list FROM lists WHERE profile_id=? AND list LIKE 'c:%' ORDER BY list`, s.profile.id).map(r => ({ name: r.list.slice(2), items: catalog.listOf(s.profile, r.list) })), new: catalog.newEpisodes(s.profile),
  history: all(`SELECT t.*, MAX(p.updated) seen FROM progress p JOIN titles t ON t.id=p.title_id WHERE p.profile_id=? AND t.hidden=0 GROUP BY t.id ORDER BY seen DESC LIMIT 100`, s.profile.id)
    .filter(t => !restricted(s.profile) || ((t.age ?? t.kids) !== null && (t.age ?? t.kids) <= s.profile.max_age)).map(catalog.card)
}));
route('DELETE', '/api/history', 'profile', ({ s }) => { run('DELETE FROM progress WHERE profile_id=?', s.profile.id); return { ok: true }; });
route('PUT', '/api/progress', 'profile', ({ s, body }) => {
  const t = visibleTitle(body.titleId, s.profile);
  const position = +body.position, duration = +body.duration;
  if (!(duration > 0) || !(position >= 0) || position > duration + 1) throw fail(400, 'Invalid position');
  run(`INSERT INTO progress VALUES(?,?,?,?,?,?,?) ON CONFLICT(profile_id,title_id,season,episode) DO UPDATE SET position=excluded.position,duration=excluded.duration,updated=excluded.updated`,
    s.profile.id, t.id, +body.season | 0, +body.episode | 0, position, duration, now());
  countTime(s.profile);
  return { ok: true };
});

/* ---------- media ---------- */
function visibleSource(id, profile) {
  const src = get('SELECT * FROM sources WHERE id=? AND active=1', +id);
  if (!src) throw fail(404, 'Source not available');
  visibleTitle(src.title_id, profile);
  return src;
}
route('GET', '/api/subtitles/:source/:n', 'profile', async ({ res, s, params }) => {
  const track = JSON.parse(visibleSource(params.source, s.profile).subtitles || '[]')[+params.n];
  if (!track) throw fail(404, 'Subtitles not found');
  if (track.text) return void res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' }).end(toVtt(track.text));
  const r = await safeFetch(track.url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok || +r.headers.get('content-length') > 2e6) throw fail(502, 'Subtitles not available');
  res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' }).end(toVtt(await r.text()));
});
route('GET', '/api/download/:source', 'profile', async ({ req, res, s, params }) => {
  const src = visibleSource(params.source, s.profile);
  if (!src.downloadable || src.kind !== 'mp4') throw fail(403, 'Downloading is not allowed for this source');
  if (!req.headers.range || req.headers.range.startsWith('bytes=0-')) run('INSERT INTO downloads(profile_id,source_id,created) VALUES(?,?,?)', s.profile.id, src.id, now());
  if (isUpload(src.url)) return void sendFile(req, res, src.url, `video-${src.id}.mp4`);
  await proxy(req, res, src.url, `video-${src.id}.${/\.webm$/i.test(src.url) ? 'webm' : 'mp4'}`);
});
// Same-origin playback, needed for uploads and for upscaling (browsers only allow reading pixels of same-origin video).
route('GET', '/api/stream/:source', 'profile', async ({ req, res, s, params }) => {
  const src = visibleSource(params.source, s.profile);
  if (src.kind !== 'mp4') throw fail(400, 'Not available for this source');
  if (screenTime(s.profile).over) throw fail(423, 'Screen time is over for today');
  if (isUpload(src.url)) return void sendFile(req, res, src.url);
  await proxy(req, res, src.url);
});
route('POST', '/api/report/:source', 'profile', async ({ s, params }) => {
  auth.limit(`report:${s.user.id}`, 10);
  const src = visibleSource(params.source, s.profile);
  log('warn', 'links', `Playback problem reported for source ${src.id}`);
  return { status: await checkSource(src) };
});
