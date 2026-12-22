// Stand-ins for TMDB, Internet Archive, YouTube, Jikan, Google, SMTP and a media host. Test data only.
import http from 'node:http';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const MEDIA = new URL('./media', import.meta.url).pathname;
export const mail = [];

const movie = (id, name, extra = {}) => ({ id, title: name, original_title: name, overview: `Testbeschrijving van ${name}.`, release_date: '2024-03-01',
  vote_average: 7.5, vote_count: 500, popularity: 1000 - id, original_language: 'en', genre_ids: [28], poster_path: '/p.png', backdrop_path: '/b.png', ...extra });
export const MOVIES = [movie(1, 'Testfilm Alfa'), movie(2, 'Testfilm Kinderfeest', { genre_ids: [16, 10751] }), movie(3, 'Testfilm Nachtmerrie', { genre_ids: [27] }),
  movie(4, 'Testanime Reis', { genre_ids: [16], original_language: 'ja' }), movie(5, 'Testfilm Zonder Keuring')];
const CERT = { 1: '12', 2: 'AL', 3: '16', 4: '9', 5: '' };
const show = { id: 50, name: 'Testserie Delta', original_name: 'Testserie Delta', overview: 'Serie voor tests.', first_air_date: '2023-01-01', vote_average: 8, vote_count: 300,
  popularity: 500, original_language: 'ko', genre_ids: [18], origin_country: ['KR'], poster_path: '/p.png' };
const GENRES = [[28, 'Actie'], [16, 'Animatie'], [10751, 'Familie'], [27, 'Horror'], [18, 'Drama']].map(([id, name]) => ({ id, name }));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

function tmdb(path, q) {
  if (path === '/configuration') return {};
  if (path === '/genre/movie/list' || path === '/genre/tv/list') return { genres: GENRES };
  if (path === '/search/multi') return { results: [...MOVIES.map(m => ({ ...m, media_type: 'movie' })), { ...show, media_type: 'tv' }].filter(x => (x.title || x.name).toLowerCase().includes(q.get('query').toLowerCase())) };
  let m = path.match(/^\/movie\/(\d+)$/);
  if (m) {
    const x = MOVIES.find(v => v.id === +m[1]);
    return x && { ...x, genres: GENRES.filter(g => x.genre_ids.includes(g.id)), runtime: 101, tagline: 'Alleen een test', status: 'Released', budget: 1000000, production_companies: [{ name: 'Teststudio' }], images: { backdrops: [{ file_path: '/f1.png' }, { file_path: '/f2.png' }] }, production_countries: [{ iso_3166_1: 'US' }], spoken_languages: [{ name: 'English' }],
      credits: { cast: [{ name: 'Anna Testacteur', character: 'Heldin' }], crew: [{ job: 'Director', name: 'Rik Testregisseur' }] },
      videos: { results: [{ site: 'YouTube', type: 'Trailer', key: 'aqz-KE-bpKQ', official: true }] },
      release_dates: { results: [{ iso_3166_1: 'NL', release_dates: [{ certification: CERT[x.id] }] }] }, recommendations: { results: [MOVIES[x.id % MOVIES.length]] },
      'watch/providers': { results: { NL: x.id === 1 ? { link: 'https://www.themoviedb.org/movie/1/watch', free: [{ provider_name: 'Testdienst Gratis' }], rent: [{ provider_name: 'Testwinkel' }] } : {} } } };
  }
  if (path === '/tv/50') return { ...show, genres: [GENRES[4]], seasons: [{ season_number: 1, name: 'Seizoen 1', episode_count: 2 }], content_ratings: { results: [{ iso_3166_1: 'NL', rating: '12' }] }, credits: { cast: [] } };
  if (path === '/tv/50/season/1') return { episodes: [1, 2].map(n => ({ episode_number: n, name: `Deel ${n}`, overview: 'Aflevering.' })) };
  if (path.startsWith('/tv/') || path.startsWith('/trending/tv') || path === '/discover/tv') return { results: [show], total_pages: 1 };
  if (path.startsWith('/movie/') || path.startsWith('/trending/') || path === '/discover/movie') return { results: MOVIES, total_pages: 1 };
}

const TYPES = { webm: 'video/webm', vtt: 'text/vtt', srt: 'application/x-subrip', m3u8: 'application/vnd.apple.mpegurl', m4s: 'video/iso.segment', mp4: 'video/mp4' };

function serveFile(req, res, file) {
  if (!existsSync(file)) return res.writeHead(404).end();
  const data = readFileSync(file), type = TYPES[file.split('.').pop()] || 'application/octet-stream';
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
  const m = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
  if (m) {
    const start = +m[1], end = m[2] ? Math.min(+m[2], data.length - 1) : data.length - 1;
    return res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 }).end(data.subarray(start, end + 1));
  }
  res.writeHead(200, { ...headers, 'content-length': data.length }).end(data);
}

export async function startMocks() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://mock');
    const json = (d, status = d === undefined || d === null ? 404 : 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(d ?? {}));
    const [, service, ...rest] = u.pathname.split('/');
    const path = '/' + rest.join('/');
    if (service === 'media') return serveFile(req, res, join(MEDIA, path.replace(/\.\./g, '')));
    if (service === 'img') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (service === 'tmdb') return u.searchParams.get('api_key') === 'testsleutel' ? json(tmdb(path, u.searchParams)) : json({}, 401);
    if (service === 'archive') {
            if (path === '/advancedsearch.php') return json({ response: { docs: [{ identifier: 'testitem', title: 'Archieffilm', year: 1950, licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' },
        { identifier: 'nolicense', title: 'Onbekende rechten', licenseurl: 'https://example.com' }] } });
      if (path === '/metadata/testitem') return json({ metadata: { title: 'Archieffilm', year: '1950', licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' }, files: [{ name: 'film.mp4', height: '480', size: '1000' }, { name: 'film.nl.srt' }] });
      if (path === '/metadata/nolicense') return json({ metadata: { title: 'x' }, files: [{ name: 'a.mp4' }] });
      return json({});
    }
    if (path === '/feeds/videos.xml') {
      const entry = (id, title, date = '2024-05-05') => `<entry><yt:videoId>${id}</yt:videoId><published>${date}T00:00:00</published><media:group><media:title>${title}</media:title><media:description>A test video that belongs to an official channel feed.</media:description><media:statistics views="1000"/></media:group></entry>`;
      const id = u.searchParams.get('playlist_id'); let body = '';
      if (id === 'UULPZuVXrpKTUn_KEzRQgFgMWg') body = entry('yugi0000001', 'Yu-Gi-Oh! Duel Monsters - Season 1, Episode 1 - The Heart of The Cards') + entry('yugi0000002', 'Yu-Gi-Oh! Duel Monsters - Season 1, Episode 2 - The Gauntlet is Thrown') + entry('yugi0000003', 'Yu-Gi-Oh! Official Trailer');
      if (id === 'UULP7sDT8jZ76VLV1u__krUutA') body = entry('dust0000001', 'Sci-Fi Short Film: &quot;Test Orbit&quot; | DUST') + entry('dust0000002', 'Old One | Trailer') + entry('dust0000003', 'Sci-Fi Short Film: &quot;Forbidden Orbit&quot; | DUST');
      if (id === 'UULPz97F7dMxBNOfGYu3rx8aCw') body = entry('trailer0001', 'WIKIFILM - Official Trailer (HD)', '2009-04-01') + entry('trailer0002', 'WIKIFILM TWO - Official Trailer', '2009-04-01');
      return res.writeHead(200, { 'content-type': 'text/xml' }).end(`<feed>${body}</feed>`);
    }
    if (service === 'youtube' && path.startsWith('/embed/')) return res.writeHead(200, { 'content-type': 'text/html' }).end(`{\\"previewPlayabilityStatus\\":{\\"status\\":\\"${path.endsWith('dust0000003') ? 'UNPLAYABLE' : 'OK'}\\"}}`);
    if (service === 'youtube') return u.searchParams.get('url')?.includes('GEBLOKKEERD') ? json({}, 401) : json({ title: 'video', author_url: 'https://www.youtube.com/@BlenderStudio' });
    if (service === 'maze') {
      const s1 = { id: 7, name: 'Mazeserie', type: 'Animation', language: 'Japanese', genres: ['Anime', 'Science-Fiction'], premiered: '2020-01-01', rating: { average: 8 }, weight: 90, webChannel: { name: 'Netflix' }, officialSite: 'https://www.netflix.com/title/1', image: { medium: `http://x/p.jpg` }, summary: '<p>Tekst</p>', url: 'https://www.tvmaze.com/shows/7' };
      if (path === '/shows') return u.searchParams.get('page') === '0' ? json([s1]) : json(null);
      if (path === '/search/shows') return json([{ show: s1 }]);
      if (path === '/shows/7') return json({ ...s1, _embedded: { cast: [{ person: { name: 'Stem Acteur' }, character: { name: 'Rol' } }], episodes: [{ season: 1, number: 1, name: 'Start' }, { season: 2, number: 1, name: 'Terug' }], images: [] } });
      if (path.startsWith('/schedule')) return json([{ season: 2, number: 1, name: 'Terug', _embedded: { show: s1 } }]);
      return json(null);
    }
    if (service === 'wiki') {
      let body = ''; for await (const c of req) body += c;
      const q = new URLSearchParams(body).get('query'), f = { value: 'http://www.wikidata.org/entity/Q1' }, v = x => ({ value: x });
      const wd = p => v(`http://www.wikidata.org/prop/direct/${p}`);
      if (q.includes('wdt:P10 ')) return json({ results: { bindings: ['Heel.webm', 'Heel_trailer.webm', 'Kort.webm'].map(n => ({ f, v: v(`http://commons.wikimedia.org/wiki/Special:FilePath/${n}`), len: v('90') })) } });
      if (/wdt:P724 |wdt:P1651 /.test(q)) return json({ results: { bindings: [] } });
      const bindings = q.includes('?mul') ? [{ f, links: v('120'), en: v('Wikifilm'), den: v('2009 film') }]
        : q.includes('?code') ? [{ f, p: wd('P4947'), v: v('999') }, { f, p: wd('P1874'), v: v('123') }, { f, p: wd('P136'), v: v('x'), en: v('horror film') }, { f, p: wd('P57'), v: v('x'), en: v('Wiki Regisseur') }, { f, p: wd('P577'), v: v('2009-05-05T00:00:00Z') }, { f, p: wd('P1657'), v: v('x'), en: v('R') }]
        : [{ f }];
      return json({ results: { bindings } });
    }
    if (service === 'commons') {
      const file = (name, duration) => ({ title: `File:${name}`, videoinfo: [{ duration, url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${name}`, size: 9e9, mime: 'video/webm', height: 1080, descriptionurl: `https://commons.wikimedia.org/wiki/File:${name}`,
        extmetadata: { LicenseShortName: { value: 'Public domain' } }, derivatives: [480, 720].map(height => ({ height, type: 'video/webm; codecs="vp9, opus"', bandwidth: 8000, src: `https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/${name}/${name}.${height}p.vp9.webm` })) }] });
      return json({ query: { pages: [file('Heel.webm', 5400), file('Heel trailer.webm', 5400), file('Kort.webm', 300)] } });
    }
    if (service === 'jikan') return json({ data: [{ title: 'Testanime Reis', title_english: 'Testanime Reis', score: 8.1, episodes: 12, url: 'https://myanimelist.net/', images: {} }] });
    if (service === 'google-token') {
      let body = ''; for await (const c of req) body += c;
      const claims = { aud: 'test-client', sub: 'g-1', email: new URLSearchParams(body).get('code'), email_verified: true };
      return json({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` });
    }
    json(null);
  });
  const smtp = net.createServer(s => {
    let data = false, message = '', buf = '';
    s.write('220 test\r\n');
    s.on('data', d => {
      buf += d;
      for (let i; (i = buf.indexOf('\r\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; mail.push(message); message = ''; s.write('250 ok\r\n'); } else message += line + '\n'; }
        else if (line === 'DATA') { data = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      }
    });
  });
  const listen = srv => new Promise(ok => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));
  const port = await listen(server), smtpPort = await listen(smtp);
  const base = `http://127.0.0.1:${port}`;
  return { base, smtpPort, close: () => { server.closeAllConnections(); server.close(); smtp.close(); } };
}
