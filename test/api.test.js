import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, client, makeAdmin } from './setup.js';

let env, admin, user, ids = {}, userProfile, kidsProfile;
const ok = r => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.data)}`); return r.data; };

before(async () => {
  env = await setup();
  await makeAdmin();
  admin = client(env.base); user = client(env.base);
  ok(await admin.post('/api/login', { email: 'admin@test.nl', password: 'beheerwachtwoord' }));
  const me = ok(await admin.get('/api/me'));
  ok(await admin.post(`/api/profiles/${me.profiles[0].id}/select`));
});
after(() => env.close());

test('register, login, wrong password, csrf and auth guards', async () => {
  assert.equal((await user.get('/api/pages/home')).status, 401);
  assert.equal((await user.post('/api/register', { email: 'x', password: 'lang-genoeg' })).status, 400);
  assert.equal((await user.post('/api/register', { email: 'kijker@test.nl', password: 'kort' })).status, 400);
  ok(await user.post('/api/register', { email: 'kijker@test.nl', password: 'geheim123' }));
  assert.equal((await user.post('/api/register', { email: 'kijker@test.nl', password: 'geheim123' })).status, 409);
  assert.equal((await user.get('/api/pages/home')).status, 409);
  userProfile = ok(await user.get('/api/me')).profiles[0];
  ok(await user.post(`/api/profiles/${userProfile.id}/select`));
  assert.equal((await user.get('/api/admin/stats')).status, 403);
  assert.equal((await client(env.base).post('/api/login', { email: 'kijker@test.nl', password: 'fout-fout' })).status, 401);
  assert.equal((await fetch(`${env.base}/api/logout`, { method: 'POST' })).status, 403);
});

test('configure TMDB (secret is never returned) and sync the catalogue', async () => {
  ok(await admin.put('/api/admin/settings', { tmdb_key: 'testsleutel' }));
  assert.deepEqual(ok(await admin.get('/api/admin/settings')).tmdb_key, { secret: true, set: true });
  const { get } = await import('../server/db.js');
  assert.ok(!get(`SELECT value FROM settings WHERE key='tmdb_key'`).value.includes('testsleutel'));
  ok(await admin.post('/api/admin/sync', { tmdbOnly: true }));
  for (let i = 0; i < 100 && ok(await admin.get('/api/admin/stats')).sync.running; i++) await new Promise(r => setTimeout(r, 50));
  const s = ok(await admin.get('/api/admin/stats'));
  assert.equal(s.sync.errors, 0);
  assert.equal(s.movies, 5); assert.equal(s.series, 1); assert.equal(s.anime, 1);
});

test('search and filters', async () => {
  const find = async q => ok(await user.get(`/api/search?${new URLSearchParams(q)}`)).results.map(t => t.name);
  assert.deepEqual(await find({ q: 'alfa' }), ['Testfilm Alfa']);
  assert.ok((await find({ q: 'testacteur' })).includes('Testfilm Alfa'));
  assert.ok((await find({ director: 'Testregisseur' })).length >= 5);
  assert.deepEqual(await find({ genre: 'Horror' }), ['Testfilm Nachtmerrie']);
  assert.deepEqual(await find({ language: 'ko' }), ['Testserie Delta']);
  assert.deepEqual(await find({ country: 'KR' }), ['Testserie Delta']);
  assert.deepEqual(await find({ anime: '1' }), ['Testanime Reis']);
  assert.deepEqual(await find({ free: '1' }), ['Testfilm Alfa']);
  assert.deepEqual(await find({ yearFrom: '2030' }), []);
  assert.deepEqual(await find({ q: '"*()' }), []);
  assert.deepEqual(await find({ genre: "%' OR 1=1 --" }), []);
  ids.alfa = ok(await user.get('/api/search?q=alfa')).results[0].id;
  ids.horror = ok(await user.get('/api/search?genre=Horror')).results[0].id;
  ids.show = ok(await user.get('/api/search?language=ko')).results[0].id;
});

test('title detail shows real provider data only', async () => {
  const t = ok(await user.get(`/api/titles/${ids.alfa}`));
  assert.equal(t.certification, '12'); assert.equal(t.directors, 'Rik Testregisseur'); assert.equal(t.trailer, 'aqz-KE-bpKQ');
  assert.deepEqual(t.providers.map(p => [p.name, p.kind]), [['Testdienst Gratis', 'free'], ['Testwinkel', 'rent']]);
  assert.equal(t.sources.length, 0);
  assert.equal(t.photos.length, 2); assert.deepEqual(t.facts.studios, ['Teststudio']); assert.equal(t.facts.revenue, null);
  assert.equal(ok(await user.get(`/api/titles/${ids.horror}`)).providers.length, 0);
  assert.equal(ok(await user.get(`/api/titles/${ids.show}/seasons/1`)).length, 2);
});

test('sources: licence required, checked, subtitles, download rules', async () => {
  const media = `${env.mocks.base}/media`;
  const base = { titleId: ids.alfa, kind: 'mp4', url: `${media}/clip.webm` };
  assert.equal((await admin.post('/api/admin/sources', base)).status, 400);
  const good = ok(await admin.post('/api/admin/sources', { ...base, license: 'eigen testopname', downloadable: true, quality: '360p', subtitles: [{ lang: 'en', label: 'Engels', url: `${media}/en.srt` }] }));
  assert.equal(good.status, 'ok');
  assert.equal(ok(await admin.post('/api/admin/sources', { ...base, url: `${media}/bestaat-niet.webm`, license: 'test' })).status, 'broken');
  assert.equal(ok(await admin.post('/api/admin/sources', { titleId: ids.horror, kind: 'youtube', url: 'https://youtu.be/GEBLOKKEERD', license: 'test' })).status, 'broken');
  const t = ok(await user.get(`/api/titles/${ids.alfa}`));
  assert.equal(t.sources.length, 1, 'broken sources are hidden');
  assert.match(ok(await user.get(t.sources[0].subtitles[0].src)), /^WEBVTT[\s\S]*00:00:00\.000/);
  const part = await user('GET', `/api/download/${good.id}`, null, { range: 'bytes=0-99' });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-length'), '100');
  ok(await admin.put(`/api/admin/sources/${good.id}`, { downloadable: false }));
  assert.equal((await user.get(`/api/download/${good.id}`)).status, 403);
  ok(await admin.put(`/api/admin/sources/${good.id}`, { downloadable: true }));
  ids.source = good.id;
});

test('internet archive import needs an open licence and starts inactive', async () => {
  assert.deepEqual(ok(await admin.get('/api/admin/archive')).map(x => x.identifier), ['testitem']);
  assert.equal((await admin.post('/api/admin/archive', { identifier: 'nolicense' })).status, 400);
  assert.equal((await admin.post('/api/admin/archive', { identifier: '../x' })).status, 400);
  const r = ok(await admin.post('/api/admin/archive', { identifier: 'testitem' }));
  assert.equal(r.added, 1);
  assert.equal(ok(await user.get(`/api/titles/${r.titleId}`)).sources.length, 0);
});

test('progress, lists, continue watching, recommendations', async () => {
  ok(await user.put('/api/progress', { titleId: ids.alfa, position: 40, duration: 75 }));
  assert.equal((await user.put('/api/progress', { titleId: ids.alfa, position: 90, duration: 75 })).status, 400);
  ok(await user.put(`/api/lists/watchlist/${ids.alfa}`)); ok(await user.put(`/api/lists/favorites/${ids.alfa}`));
  const lib = ok(await user.get('/api/library'));
  assert.equal(lib.continue[0].percent, 53); assert.equal(lib.watchlist.length, 1); assert.equal(lib.history.length, 1);
  const home = ok(await user.get('/api/pages/home'));
  assert.equal(home.rows[0].title, 'Continue Watching');
  assert.ok(!home.rows.some(r => r.title === 'Recommended for You'), 'nothing is recommended that cannot be played here');
  assert.ok(home.rows.flatMap(r => r.items).every(t => t.playable), 'home only shows what plays in the app');
  const other = ok(await user.get('/api/search?q=keuring')).results[0]; assert.equal(other.playable, false);
  const src = ok(await admin.post('/api/admin/sources', { titleId: other.id, kind: 'youtube', url: 'https://youtu.be/aqz-KE-bpKQ', license: 'test' }));
  const again = ok(await user.get('/api/pages/home'));
  assert.deepEqual(again.rows.find(r => r.title === 'Recommended for You').items.map(t => [t.id, t.playable]), [[other.id, true]]);
  ok(await admin.del(`/api/admin/sources/${src.id}`));
  assert.ok(ok(await user.get('/api/pages/more')).rows.some(r => r.title === 'Trending Movies'));
});

test('kids profile cannot reach unsuitable content in any way', async () => {
  kidsProfile = ok(await user.post('/api/profiles', { name: 'Junior', kids: true, maxAge: 99 })).profiles[1];
  assert.equal(kidsProfile.maxAge, 12);
  ok(await user.post(`/api/profiles/${kidsProfile.id}/select`));
  const names = ok(await user.get('/api/search?limit=100')).results.map(t => t.name);
  assert.ok(names.includes('Testfilm Kinderfeest') && names.includes('Testfilm Alfa'));
  assert.ok(!names.includes('Testfilm Nachtmerrie') && !names.includes('Testfilm Zonder Keuring'));
  assert.equal((await user.get(`/api/titles/${ids.horror}`)).status, 404);
  assert.equal((await user.put(`/api/lists/watchlist/${ids.horror}`)).status, 404);
  assert.equal((await user.post('/api/profiles', { name: 'Ontsnapt' })).status, 403);
  assert.equal((await user.put(`/api/profiles/${kidsProfile.id}`, { name: 'x' })).status, 403);
  assert.deepEqual(ok(await user.get('/api/anime/season')), []);
  assert.equal((await user.post(`/api/profiles/${userProfile.id}/select`)).status, 403);
  ok(await user.post(`/api/profiles/${userProfile.id}/select`, { password: 'geheim123' }));
});

test('profile PIN and ownership', async () => {
  ok(await user.put(`/api/profiles/${userProfile.id}`, { name: 'Ik', pin: '1234' }));
  ok(await user.post(`/api/profiles/${kidsProfile.id}/select`));
  assert.equal((await user.post(`/api/profiles/${userProfile.id}/select`, { pin: '0000' })).status, 403);
  ok(await user.post(`/api/profiles/${userProfile.id}/select`, { pin: '1234' }));
  const adminProfile = ok(await admin.get('/api/me')).profiles[0];
  assert.equal((await user.post(`/api/profiles/${adminProfile.id}/select`)).status, 404);
  assert.equal((await user.post('/api/profiles', { name: 'x', avatar: 'data:image/svg+xml;base64,AAAA' })).status, 400);
});

test('anime season and matching', async () => {
  assert.equal(ok(await user.get('/api/anime/season'))[0].name, 'Testanime Reis');
  assert.equal(ok(await user.get('/api/anime/match?name=Testanime%20Reis')).title.name, 'Testanime Reis');
});

test('password reset by e-mail and by admin link', async () => {
  assert.equal((await user.post('/api/forgot', { email: 'kijker@test.nl' })).status, 503);
  ok(await admin.put('/api/admin/settings', { smtp_host: '127.0.0.1', smtp_port: String(env.mocks.smtpPort), smtp_from: 'noreply@test.nl', public_url: 'http://cinehub.test' }));
  ok(await user.post('/api/forgot', { email: 'kijker@test.nl' }));
  for (let i = 0; i < 100 && !env.mail.length; i++) await new Promise(r => setTimeout(r, 20));
  const token = env.mail[0].match(/#\/reset\/([\w-]+)/)[1];
  const fresh = client(env.base);
  ok(await fresh.post('/api/reset', { token, password: 'nieuwwachtwoord' }));
  assert.equal((await fresh.post('/api/reset', { token, password: 'nogeenkeer1' })).status, 400);
  assert.equal((await user.get('/api/library')).status, 401, 'old sessions are revoked');
  ok(await user.post('/api/login', { email: 'kijker@test.nl', password: 'nieuwwachtwoord' }));
  const users = ok(await admin.get('/api/admin/users'));
  assert.match(ok(await admin.post(`/api/admin/users/${users[1].id}/reset`)).link, /^http:\/\/cinehub\.test\/#\/reset\//);
  ok(await admin.put('/api/admin/settings', { public_url: '' }));
});

test('google login creates and reuses an account, and checks state', async () => {
  ok(await admin.put('/api/admin/settings', { google_client_id: 'test-client', google_client_secret: 's' }));
  const g = client(env.base);
  const start = await g.get('/api/google/start');
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  assert.equal((await g.get('/api/google/callback?state=fout&code=g@test.nl')).status, 400);
  assert.equal((await g.get(`/api/google/callback?state=${state}&code=g@test.nl`)).status, 302);
  assert.equal(ok(await g.get('/api/me')).user.email, 'g@test.nl');
});

test('admin: block, hide, rows, providers, logs, backups, status', async () => {
  const users = ok(await admin.get('/api/admin/users'));
  const viewer = users.find(u => u.email === 'kijker@test.nl');
  assert.equal((await admin.put(`/api/admin/users/${users[0].id}`, { blocked: true })).status, 400);
  ok(await admin.put(`/api/admin/users/${viewer.id}`, { blocked: true }));
  assert.equal((await user.get('/api/library')).status, 401);
  assert.equal((await user.post('/api/login', { email: 'kijker@test.nl', password: 'nieuwwachtwoord' })).status, 403);
  ok(await admin.put(`/api/admin/titles/${ids.horror}`, { hidden: true }));
  assert.equal((await admin.get(`/api/titles/${ids.horror}`)).status, 404);
  ok(await admin.post('/api/admin/rows', { title: 'Eigen rij', page: 'home', query: '{"genre":"Actie"}', position: -1 }));
  assert.ok(ok(await admin.get('/api/pages/home')).rows.some(r => r.title === 'Eigen rij'));
  assert.equal((await admin.post('/api/admin/rows', { title: 'x', page: 'home', query: '{' })).status, 400);
  ok(await admin.post('/api/admin/providers', { name: 'NPO Start', website: 'https://npo.nl/start' }));
  const p = ok(await admin.get('/api/admin/providers')).find(x => x.name === 'NPO Start');
  ok(await admin.post('/api/admin/availability', { titleId: ids.alfa, providerId: p.id, kind: 'free', link: 'https://npo.nl/start' }));
  assert.ok(ok(await admin.get(`/api/titles/${ids.alfa}`)).providers.some(x => x.name === 'NPO Start'));
  ok(await admin.put(`/api/admin/providers/${p.id}`, { enabled: false }));
  assert.ok(!ok(await admin.get(`/api/titles/${ids.alfa}`)).providers.some(x => x.name === 'NPO Start'));
  const manual = ok(await admin.post('/api/admin/titles', { name: 'Eigen Opname', type: 'movie' }));
  assert.equal(ok(await admin.get('/api/search?q=opname')).results[0].id, manual.id);
  assert.ok(ok(await admin.get('/api/admin/logs')).length);
  assert.ok(ok(await admin.get('/api/admin/downloads')).length);
  const { name } = ok(await admin.post('/api/admin/backups'));
  assert.equal((await admin.get(`/api/admin/backups/${name}`)).status, 200);
  assert.equal((await admin.get('/api/admin/backups/..%2Fsecret.key')).status, 404);
  assert.ok(ok(await admin.get('/api/admin/status')).filter(s => !['Email (SMTP)', 'Google sign-in'].includes(s.name)).every(s => s.ok));
  assert.equal(ok(await admin.post('/api/admin/check-all')).broken, 2);
});

test('keyless catalogue: Wikidata, TVmaze and open films', async () => {
  await admin.put('/api/admin/settings', { tmdb_key: '' });
  const { openSync, openState } = await import('../server/open.js');
  const { run } = await import('../server/db.js');
  await openSync();
  assert.equal(openState.finished > 0, true);
  const find = async q => ok(await admin.get(`/api/search?${new URLSearchParams(q)}`)).results;
  const [film] = await find({ q: 'Wikifilm' });
  const d = ok(await admin.get(`/api/titles/${film.id}`));
  assert.equal(d.directors, 'Wiki Regisseur'); assert.equal(d.certification, 'R'); assert.deepEqual(d.genres, ['Horror']);
  assert.deepEqual(d.providers.map(p => [p.name, p.kind, p.link]), [['Netflix', 'page', 'https://www.netflix.com/title/123']]);
  assert.ok(d.searchLinks.some(l => l.name === 'YouTube'));
  assert.deepEqual(d.sources.map(s => [s.quality, s.downloadable, s.url.includes('/Heel.webm/')]), [['720p', true, true], ['480p', true, true]], 'only the complete film, not a trailer, fragment or 9 GB original');
  assert.match(d.sources[0].license, /^Public domain/); assert.match(d.poster, /thumb\/a\/ab\/Heel\.webm/);
  assert.ok(ok(await admin.get('/api/pages/home')).rows.some(r => r.items.some(t => t.id === film.id && t.playable)));
  run('DELETE FROM sources WHERE title_id=?', film.id);
  assert.ok(!(await find({ available: '1' })).some(t => t.id === film.id), 'a service page is not a claim of availability');
  assert.equal((await find({ service: 'Netflix' })).length, 2);
  const [show] = await find({ q: 'Mazeserie' });
  const s = ok(await admin.get(`/api/titles/${show.id}`));
  assert.ok(s.anime); assert.deepEqual(s.seasons.map(x => x.number), [1, 2]);
  assert.equal(ok(await admin.get(`/api/titles/${show.id}/seasons/2`))[0].name, 'Terug');
  const [news] = await find({ q: 'Universal Newsreels' });
  const n = ok(await admin.get(`/api/titles/${news.id}`));
  assert.ok(news.playable); assert.deepEqual(n.seasons.map(x => x.name), ['1942', '1950'], 'an episode without a licence is left out');
  assert.equal(ok(await admin.get(`/api/titles/${news.id}/seasons/1942`))[0].name, 'Old News');
  assert.deepEqual(n.sources.map(x => [x.season, x.episode, x.downloadable]), [[1942, 1, true], [1950, 1, true]]);
  const [habits] = await find({ q: 'Good Habits' });
  assert.deepEqual(ok(await admin.get(`/api/titles/${habits.id}`)).sources.map(x => x.url.split('/').pop()), ['edu.mp4']);
  assert.equal((await find({ q: 'Long Film' })).length + (await find({ q: 'Unclear Rights' })).length, 0);
  for (const p of ['tv', 'anime']) assert.ok(ok(await admin.get(`/api/pages/${p}`)).rows.flatMap(r => r.items).every(t => t.playable), `${p} only shows what plays in the app`);
  const [sprite] = await find({ q: 'Sprite Fright' });
  assert.equal(ok(await admin.get(`/api/titles/${sprite.id}`)).sources[0].kind, 'youtube');
});

test('upload: rights required, converted, upscaled to 1080p, seekable, subtitles', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const file = `${process.env.DATA_DIR}/small.mp4`;
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=2', '-pix_fmt', 'yuv420p', file]);
  const up = (q, body, c = admin) => fetch(`${env.base}/api/admin/upload?${new URLSearchParams({ titleId: ids.alfa, name: 'x.mp4', ...q })}`, { method: 'POST', body, headers: { cookie: c.cookie(), 'x-requested-with': 'app' } });
  assert.equal((await up({}, readFileSync(file))).status, 400);
  assert.equal((await up({ license: 'own work' }, 'geen video')).status, 400);
  assert.equal((await up({ license: 'own work' }, readFileSync(file), client(env.base))).status, 401);
  const { id } = await (await up({ license: 'own work' }, readFileSync(file))).json();
  let done = [];
  for (let i = 0; i < 200 && done.length < 2; i++) { await new Promise(r => setTimeout(r, 100)); done = ok(await admin.get('/api/admin/sources')).filter(s => s.url.startsWith('upload:') && s.status === 'ok'); }
  assert.deepEqual(done.map(s => s.quality).sort(), ['1080p', '180p']);
  ok(await admin.put(`/api/admin/sources/${id}/subtitles`, { lang: 'en', label: 'English', text: '1\n00:00:00,000 --> 00:00:01,000\nHi' }));
  assert.match(ok(await admin.get(`/api/subtitles/${id}/0`)), /^WEBVTT/);
  const part = await admin('GET', `/api/stream/${id}`, null, { range: 'bytes=5-14' });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-length'), '10');
  assert.equal((await admin.get(`/api/download/${id}`)).status, 403);
  ok(await admin.del(`/api/admin/sources/${id}`));
  assert.equal((await admin.get(`/api/stream/${id}`)).status, 404);
});

test('security: traversal, headers, internal addresses, rate limit', async () => {
  assert.notEqual((await fetch(`${env.base}/..%2fserver%2fdb.js`)).status, 200);
  assert.match((await fetch(env.base)).headers.get('content-security-policy'), /script-src 'self'/);
  const { safeFetch } = await import('../server/media.js');
  delete process.env.ALLOW_LOCAL_SOURCES;
  for (const url of ['http://example.com', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://169.254.169.254/', 'https://localhost/']) await assert.rejects(safeFetch(url));
  process.env.ALLOW_LOCAL_SOURCES = '1';
  let last;
  for (let i = 0; i < 12; i++) last = await client(env.base).post('/api/login', { email: 'brute@test.nl', password: 'x' });
  assert.equal(last.status, 429);
});

test('delete own account', async () => {
  const c = client(env.base);
  ok(await c.post('/api/register', { email: 'weg@test.nl', password: 'geheim123' }));
  assert.equal((await c.del('/api/account', { password: 'fout' })).status, 401);
  ok(await c.del('/api/account', { password: 'geheim123' }));
  assert.equal((await c.post('/api/login', { email: 'weg@test.nl', password: 'geheim123' })).status, 401);
});
