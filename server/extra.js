// Kids controls, playback choice, reviews, calendar, watch parties and the anime hub.
import { all, get, run, now, setting, log } from './db.js';
import * as auth from './auth.js';
import { fail } from './auth.js';
import { route, visibleTitle, publicSource, owned, adultsOnly, restricted, day, screenTime, countTime, sendVerification } from './routes.js';
import * as catalog from './catalog.js';
import { checkSource } from './media.js';
import { request } from './open.js';

/* ---------- screen time ---------- */
route('POST', '/api/watching', 'profile', ({ s }) => { countTime(s.profile); return { ok: true }; });

/* ---------- parents ---------- */
route('GET', '/api/profiles/:id/activity', 'user', ({ s, params }) => {
  adultsOnly(s); const p = owned(s, params.id);
  return { name: p.name, time: screenTime(p), days: all('SELECT day, ROUND(seconds/60) minutes FROM usage WHERE profile_id=? ORDER BY day DESC LIMIT 7', p.id),
    history: all('SELECT t.id,t.name,t.type,t.year,MAX(p.updated) seen FROM progress p JOIN titles t ON t.id=p.title_id WHERE p.profile_id=? GROUP BY t.id ORDER BY seen DESC LIMIT 100', p.id),
    blocked: all('SELECT t.id,t.name FROM blocked b JOIN titles t ON t.id=b.title_id WHERE b.profile_id=? ORDER BY t.name', p.id) };
});
route('PUT', '/api/profiles/:id/block/:title', 'user', ({ s, params }) => {
  adultsOnly(s); const p = owned(s, params.id);
  if (!get('SELECT 1 FROM titles WHERE id=?', +params.title)) throw fail(404, 'Title not found');
  run('INSERT OR IGNORE INTO blocked VALUES(?,?)', p.id, +params.title); catalog.clearPages(); return { ok: true };
});
route('DELETE', '/api/profiles/:id/block/:title', 'user', ({ s, params }) => { adultsOnly(s); run('DELETE FROM blocked WHERE profile_id=? AND title_id=?', owned(s, params.id).id, +params.title); catalog.clearPages(); return { ok: true }; });

/* ---------- playback: the best source that really works ---------- */
const quality = s => { const q = parseInt(s.quality) || (s.kind === 'youtube' ? 1080 : 480); return q > 1080 ? 1000 : q; };
route('POST', '/api/play', 'profile', async ({ s, body }) => {
  const t = visibleTitle(body.titleId, s.profile);
  if (screenTime(s.profile).over) throw fail(423, 'Screen time is over for today');
  const skip = Array.isArray(body.skip) ? body.skip.map(Number) : [];
  const list = all(`SELECT * FROM sources WHERE title_id=? AND season=? AND episode=? AND active=1 AND status NOT IN ('broken','processing') AND license!=''`, t.id, +body.season | 0, +body.episode | 0)
    .filter(x => !skip.includes(x.id)).sort((a, b) => (b.id === +body.sourceId) - (a.id === +body.sourceId) || quality(b) - quality(a));
  for (const src of list) {
    // A source checked today is trusted; otherwise it is checked now, for at most four seconds.
    const status = src.checked > now() - 864e5 && src.status === 'ok' ? 'ok' : await Promise.race([checkSource(src), new Promise(r => setTimeout(r, 4000, 'ok').unref())]);
    if (status !== 'broken') return { source: publicSource(src) };
  }
  return { source: null, message: skip.length ? 'This video cannot be played in your country or on this device.' : 'This video is not available right now.', links: all(`SELECT p.name,a.link FROM availability a JOIN providers p ON p.id=a.provider_id WHERE a.title_id=? AND p.enabled=1 AND a.region=?`, t.id, setting('region')) };
});

/* ---------- reviews, reports, follows ---------- */
route('PUT', '/api/reviews/:title', 'profile', ({ s, params, body }) => {
  const t = visibleTitle(params.title, s.profile), stars = +body.stars, text = String(body.text || '').trim().slice(0, 1000);
  if (![1, 2, 3, 4, 5].includes(stars)) throw fail(400, 'Choose 1 to 5 stars');
  if (text && restricted(s.profile)) throw fail(403, 'Kids profiles can give stars, not text');
  run('INSERT INTO reviews(profile_id,title_id,stars,text,created) VALUES(?,?,?,?,?) ON CONFLICT(profile_id,title_id) DO UPDATE SET stars=excluded.stars,text=excluded.text,created=excluded.created', s.profile.id, t.id, stars, text, now());
  return reviewsOf(t.id, s.profile);
});
route('DELETE', '/api/reviews/:title', 'profile', ({ s, params }) => { run('DELETE FROM reviews WHERE profile_id=? AND title_id=?', s.profile.id, +params.title); return reviewsOf(+params.title, s.profile); });
route('GET', '/api/reviews/:title', 'profile', ({ s, params }) => reviewsOf(visibleTitle(params.title, s.profile).id, s.profile));
function reviewsOf(id, profile) {
  const { n, stars } = get('SELECT COUNT(*) n, AVG(stars) stars FROM reviews WHERE title_id=?', id);
  return { count: n, average: stars ? Math.round(stars * 10) / 10 : null, mine: get('SELECT stars,text FROM reviews WHERE title_id=? AND profile_id=?', id, profile.id) || null,
    list: restricted(profile) ? [] : all(`SELECT r.stars,r.text,r.created,p.name FROM reviews r JOIN profiles p ON p.id=r.profile_id WHERE r.title_id=? AND r.text!='' ORDER BY r.created DESC LIMIT 30`, id) };
}
route('POST', '/api/titles/:id/report', 'profile', ({ s, params, body }) => {
  auth.limit(`report:${s.user.id}`, 10); const t = visibleTitle(params.id, s.profile);
  log('warn', 'report', `${t.name} (${t.id}): ${String(body.reason || 'no reason given').slice(0, 300)}`); return { ok: true };
});
route('GET', '/api/follows', 'profile', ({ s }) => all('SELECT kind,name FROM follows WHERE profile_id=? ORDER BY kind,name', s.profile.id));
route('PUT', '/api/follows', 'profile', ({ s, body }) => {
  const name = String(body.name || '').trim().slice(0, 80);
  if (!['actor', 'genre'].includes(body.kind) || !name) throw fail(400, 'Choose an actor or genre');
  run(body.on ? 'INSERT OR IGNORE INTO follows VALUES(?,?,?)' : 'DELETE FROM follows WHERE profile_id=? AND kind=? AND name=?', s.profile.id, body.kind, name); return { ok: true };
});

/* ---------- pick for me, calendar ---------- */
route('GET', '/api/random', 'profile', ({ s, query }) => {
  const list = catalog.search({ playable: '1', type: ['movie', 'tv'].includes(query.type) ? query.type : 'movie', genre: query.genre }, s.profile, 100, Math.floor(Math.random() * 2) * 100).filter(t => !t.clips);
  return { title: (list.length ? list : catalog.search({ playable: '1', genre: query.genre }, s.profile, 100))[Math.floor(Math.random() * (list.length || 1))] || null };
});
// New episodes of the coming week, from TVmaze. Kept in the database, so viewers never wait for it.
export async function importCalendar(days = 7) {
  const found = [];
  for (let i = 0; i < days; i++) for (const path of ['/schedule/web?date=', `/schedule?country=${setting('region')}&date=`, '/schedule?country=US&date=']) {
    const date = day(now() + i * 864e5), list = await request(`${process.env.TVMAZE_BASE || 'https://api.tvmaze.com'}${path}${date}`, {}, 1).catch(() => null);
    for (const e of list || []) { const show = e._embedded?.show || e.show, t = show && get(`SELECT id,popularity FROM titles WHERE source='tvmaze' AND ext_id=?`, String(show.id));
      if (t && t.popularity >= 80 && /^(Scripted|Animation|Documentary)$/.test(show.type) && !found.some(x => x.id === t.id && x.season === e.season && x.episode === e.number)) found.push({ id: t.id, date, season: e.season, episode: e.number, name: e.name }); }
    if (!process.env.TVMAZE_BASE) await new Promise(r => setTimeout(r, 550));
  }
  if (found.length) run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', 'calendar', JSON.stringify(found), now() + 10 * 864e5);
  return found.length;
}
route('GET', '/api/calendar', 'profile', ({ s }) => {
  const vis = catalog.visibility(s.profile), mine = new Set(all('SELECT title_id FROM lists WHERE profile_id=?', s.profile.id).map(r => r.title_id));
  const look = id => get(`SELECT t.* FROM titles t WHERE t.id=? AND ${vis.sql}`, id, ...vis.params);
  const episodes = JSON.parse(get(`SELECT body FROM cache WHERE key='calendar'`)?.body || '[]').filter(e => e.date >= day()).map(e => ({ e, t: look(e.id) })).filter(x => x.t)
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || mine.has(b.t.id) - mine.has(a.t.id) || b.t.popularity - a.t.popularity)
    .map(({ e, t }) => ({ ...catalog.card(t), date: e.date, episodeName: e.name, season: e.season, episode: e.episode, mine: mine.has(t.id) }));
  return { episodes, releases: catalog.search({ soon: '1' }, s.profile, 60).map(t => ({ ...t, date: get('SELECT release_date d FROM titles WHERE id=?', t.id).d })) };
});

/* ---------- anime hub ---------- */
const FRANCHISES = ['Pokémon', 'Dragon Ball', 'Naruto', 'One Piece', 'Demon Slayer', 'Solo Leveling', 'Attack on Titan', 'My Hero Academia', 'Jujutsu Kaisen', 'Death Note', 'Bleach', 'Sword Art Online', 'Spy x Family', 'Hunter x Hunter', 'Black Clover', 'Chainsaw Man', 'Fullmetal Alchemist', 'Gundam', 'Yu-Gi-Oh!', 'Beyblade', 'Sonic X', 'Boruto', 'One-Punch Man', 'Frieren', 'Dandadan', 'Tokyo Ghoul', 'Blue Lock', 'Haikyu', 'Fairy Tail', 'Sailor Moon', 'JoJo', 'Dr. Stone', 'Tokyo Revengers', 'Kaiju No. 8', 'Re:ZERO', 'Reincarnated as a Slime', 'Konosuba', 'Mushoku Tensei', 'Overlord', 'Mob Psycho', 'Vinland Saga', 'Apothecary Diaries', 'Sakamoto Days', 'Fire Force', 'Black Butler', 'Blue Exorcist', 'Seven Deadly Sins', 'InuYasha', 'Ranma', 'Lupin', 'Detective Conan', 'Digimon', 'Bakugan', 'Cyberpunk', 'Cowboy Bebop', 'Evangelion', 'Code Geass', 'Steins;Gate', 'Oshi no Ko', 'Hajime no Ippo', 'Great Teacher Onizuka', 'Tougen Anki', 'Gachiakuta', 'Fate'];
const franchise = (name, profile) => {
  const vis = catalog.visibility(profile), words = name.replace(' x ', ' ').match(/[\p{L}\p{N}]+/gu).map(w => `"${w}"`).join(' AND ');
  return all(`SELECT t.* FROM titles_fts f JOIN titles t ON t.id=f.rowid WHERE titles_fts MATCH ? AND (t.anime=1 OR t.source='youtube') AND ${vis.sql} ORDER BY t.release_date IS NULL, t.release_date`, `{name original_name} : (${words})`, ...vis.params);
};
route('GET', '/api/anime/hub', 'profile', ({ s }) => FRANCHISES.map(name => { const list = franchise(name, s.profile), best = [...list].filter(t => t.poster).sort((a, b) => (b.source === 'tvmaze') - (a.source === 'tvmaze') || b.popularity - a.popularity)[0];
  return { name, count: list.length, poster: best?.poster || null }; }).filter(f => f.count));
route('GET', '/api/anime/series/:name', 'profile', ({ s, params }) => {
  if (!FRANCHISES.includes(params.name)) throw fail(404, 'Unknown series');
  return { name: params.name, titles: franchise(params.name, s.profile).map(t => ({ ...catalog.card(t), date: t.release_date })) };
});

/* ---------- watch party: one host, everyone else follows ---------- */
const parties = new Map();
route('POST', '/api/party', 'profile', ({ s, body }) => {
  const t = visibleTitle(body.titleId, s.profile); auth.limit(`party:${s.user.id}`, 20);
  for (const [k, p] of parties) if (now() - p.updated > 6 * 3600e3) parties.delete(k);
  const code = auth.token().replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();
  parties.set(code, { host: s.profile.id, titleId: t.id, sourceId: +body.sourceId, position: 0, playing: false, updated: now(), guests: new Map() });
  return { code };
});
route('GET', '/api/party/:code', 'profile', ({ s, params }) => {
  auth.limit(`partyget:${s.user.id}`, 1200);
  const p = parties.get(params.code.toUpperCase()); if (!p) throw fail(404, 'This watch party does not exist or has ended');
  visibleTitle(p.titleId, s.profile); // the age limit of each guest still counts
  p.guests.set(s.profile.id, now()); for (const [k, at] of p.guests) if (now() - at > 15e3) p.guests.delete(k);
  return { titleId: p.titleId, sourceId: p.sourceId, playing: p.playing, host: p.host === s.profile.id, people: p.guests.size, position: p.position + (p.playing ? (now() - p.updated) / 1000 : 0) };
});
route('PUT', '/api/party/:code', 'profile', ({ s, params, body }) => {
  const p = parties.get(params.code.toUpperCase()); if (!p || p.host !== s.profile.id) throw fail(404, 'You are not the host of this watch party');
  p.guests.set(s.profile.id, now());
  Object.assign(p, { position: Math.max(0, +body.position || 0), playing: !!body.playing, updated: now() }); return { people: p.guests.size };
});

/* ---------- e-mail confirmation ---------- */
route('POST', '/api/verify', 'open', ({ body, ip }) => {
  auth.limit(`verify:${ip}`, 20);
  const v = get('SELECT user_id FROM verifications WHERE token_hash=? AND expires>?', auth.sha(String(body.token || '')), now()); if (!v) throw fail(400, 'This link is invalid or has expired');
  run('UPDATE users SET verified=1 WHERE id=?', v.user_id); run('DELETE FROM verifications WHERE user_id=?', v.user_id); return { ok: true };
});
route('POST', '/api/verify/send', 'user', ({ req, s }) => { auth.limit(`verifysend:${s.user.id}`, 5); if (!sendVerification(req, s.user.id, s.user.email)) throw fail(503, 'Email is not set up on this server'); return { ok: true }; });
route('GET', '/api/downloads', 'profile', ({ s }) => all(`SELECT t.id,t.name,MAX(d.created) created FROM downloads d JOIN sources x ON x.id=d.source_id JOIN titles t ON t.id=x.title_id WHERE d.profile_id=? GROUP BY t.id ORDER BY created DESC LIMIT 50`, s.profile.id));
