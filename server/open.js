// Keyless catalogue: Wikidata (films, streaming-service ids), TVmaze (series, anime) and open films on YouTube / Internet Archive.
import { createHash } from 'node:crypto';
import { importFree } from './free.js';
import { importTrailers, importStudioTrailers } from './channels.js';
import { db, get, all, run, now, setting, log } from './db.js';
import { upsertTitle, index, ENGLISH } from './catalog.js';
import { configured, certificationAge } from './tmdb.js';
import { archiveImport, youtubeCheck } from './external.js';

const MAZE = () => process.env.TVMAZE_BASE || 'https://api.tvmaze.com';
const WIKI = () => process.env.WIKIDATA_URL || 'https://query.wikidata.org/sparql';
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const openState = { running: false, step: '', titles: 0, errors: 0, finished: null };

const GENRES = [[/anime/, 'Anime'], [/animat|cartoon/, 'Animation'], [/action|martial|superhero/, 'Action'], [/adventure/, 'Adventure'], [/horror|slasher|zombie/, 'Horror'], [/thriller/, 'Thriller'],
  [/myster/, 'Mystery'], [/sci(ence)?[- ]?fi/, 'Science Fiction'], [/supernatural|fantas/, 'Fantasy'], [/comed|sitcom|parod/, 'Comedy'], [/roman/, 'Romance'], [/documentar/, 'Documentary'],
  [/famil|child/, 'Family'], [/crime|gangster|detective/, 'Crime'], [/drama/, 'Drama'], [/war/, 'War'], [/western/, 'Western'], [/music/, 'Music'], [/histor|biograph|period/, 'History'], [/sport/, 'Sport']];
export const genreNames = names => [...new Set(names.flatMap(n => GENRES.filter(([re]) => re.test(n.toLowerCase())).map(g => g[1])))];
const LANGS = { English: 'en', Japanese: 'ja', Korean: 'ko', Dutch: 'nl', German: 'de', French: 'fr', Spanish: 'es', Italian: 'it', Portuguese: 'pt', Chinese: 'zh', Turkish: 'tr', Hindi: 'hi', Swedish: 'sv', Danish: 'da', Norwegian: 'no', Polish: 'pl', Russian: 'ru', Thai: 'th', Arabic: 'ar' };
const strip = html => String(html || '').replace(/<\/p>|<br\s*\/?>/g, ' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, '\'').trim();
const https = u => u ? u.replace(/^http:/, 'https:') : null;

export function transaction(fn) {
  db.exec('BEGIN');
  try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export async function request(url, init, tries = 5) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(75000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      if (i >= tries - 1) throw Object.assign(new Error(`${new URL(url).host} returned status ${r.status}`), { status: 502 });
      await sleep(1000 * (+r.headers.get('retry-after') || 5 * (i + 1)));
    } catch (e) { if (e.status || i >= tries - 1) throw e; await sleep(3000 * (i + 1)); }
  }
}

// "page" means: this service has a page for the title. It makes no claim about availability in a country.
const ALIAS = { 'Prime Video': 'Amazon Prime Video', 'Disney+': 'Disney Plus' };
function servicePage(titleId, name, link) {
  name = ALIAS[name] || name;
  run('INSERT OR IGNORE INTO providers(name) VALUES(?)', name);
  run('INSERT OR REPLACE INTO availability VALUES(?,?,?,?,?,?)', titleId, get('SELECT id FROM providers WHERE name=?', name).id, 'page', setting('region'), link, now());
}

/* ---------- TVmaze ---------- */
function mazeTitle(s) {
  const anime = s.genres.includes('Anime') || (s.type === 'Animation' && s.language === 'Japanese');
  const id = upsertTitle({ source: 'tvmaze', ext_id: String(s.id), type: 'tv', name: ENGLISH[s.name] || s.name, original_name: s.name, overview: strip(s.summary), poster: https(s.image?.medium), release_date: s.premiered,
    year: s.premiered ? +s.premiered.slice(0, 4) : null, rating: s.rating?.average || null, popularity: (s.weight || 0) + (s.rating?.average || 0) * 2, language: LANGS[s.language] || null,
    countries: (s.network || s.webChannel)?.country?.code || '', genres: JSON.stringify(genreNames([...s.genres, s.type])), anime: anime ? 1 : 0 });
  if (s.webChannel?.name && /^https?:\/\//.test(s.officialSite || '')) servicePage(id, s.webChannel.name, https(s.officialSite));
  return id;
}

export async function mazeDetail(extId) {
  const s = await request(`${MAZE()}/shows/${extId}?embed[]=cast&embed[]=episodes&embed[]=images&embed[]=crew`);
  if (!s) return;
  const id = mazeTitle(s), e = s._embedded || {};
  const pictures = (e.images || []).filter(i => i.type === 'background' && i.resolutions?.original);
  const picture = i => https(i.resolutions.original.url);
  const episodes = (e.episodes || []).filter(x => x.number).map(x => ({ season: x.season, number: x.number, name: x.name, overview: strip(x.summary), still: https(x.image?.medium), air_date: x.airdate, runtime: x.runtime }));
  const cast = (e.cast || []).slice(0, 20).map(c => ({ name: c.person.name, character: c.character?.name, photo: https(c.person.image?.medium) }));
  const creators = [...new Set((e.crew || []).filter(c => c.type === 'Creator').map(c => c.person.name))];
  run('UPDATE titles SET cast_names=?, directors=?, backdrop=?, detail=?, detail_at=? WHERE id=?', cast.map(c => c.name).join(', '), creators.join(', '), pictures[0] ? picture(pictures[0]) : null,
    JSON.stringify({ trailer: JSON.parse(get('SELECT detail FROM titles WHERE id=?', id)?.detail || '{}').trailer, cast, episodes, photos: pictures.slice(0, 16).map(i => ({ thumb: https(i.resolutions.medium?.url) || picture(i), full: picture(i) })), runtime: s.averageRuntime,
      status: { Ended: 'Ended', Running: 'Returning Series' }[s.status] || null, networks: [(s.network || s.webChannel)?.name].filter(Boolean), spoken: s.language ? [s.language] : [],
      seasons: [...new Set(episodes.map(x => x.season))].map(n => ({ number: n, name: `Season ${n}` })), credit: { name: 'TVmaze (CC BY-SA)', url: s.url } }), now(), id);
  index(id);
}

export async function mazeSearch(q) {
  for (const r of await request(`${MAZE()}/search/shows?q=${encodeURIComponent(q)}`, {}, 1) || []) if (!r.show.genres.includes('Adult')) mazeTitle(r.show);
}

async function importSeries() {
  for (let page = 0; page < 1000; page++) {
    openState.step = `Loading series (page ${page + 1})`;
    const list = await request(`${MAZE()}/shows?page=${page}`);
    if (!list) break;
    transaction(() => { for (const s of list) if (s.image && !s.genres.includes('Adult') && (s.weight >= 25 || s.rating?.average || s.genres.includes('Anime'))) { mazeTitle(s); openState.titles++; } });
    await sleep(process.env.TVMAZE_BASE ? 0 : 550); // documented limit: 20 calls per 10 seconds
  }
}

/* ---------- Wikidata ---------- */
export const sparql = async query => (await request(WIKI(), { method: 'POST', headers: { accept: 'application/sparql-results+json', 'user-agent': 'StreamingCatalog/1.0', 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ query }).toString() })).results.bindings;
const PROPS = { P31: 'kind', P57: 'director', P161: 'cast', P136: 'genre', P495: 'country', P364: 'language', P577: 'date', P4947: 'movie', P4983: 'tv', P8600: 'maze', P1874: 'netflix', P7595: 'disneyM', P7596: 'disneyS',
  P8055: 'prime', P9586: 'appleM', P9751: 'appleS', P8298: 'hbo', P3383: 'poster', P18: 'photo', P1657: 'mpa', P272: 'studio', P58: 'writer', P86: 'music' };
const SERVICES = { netflix: ['Netflix', 'https://www.netflix.com/title/'], disneyM: ['Disney Plus', 'https://www.disneyplus.com/movies/wd/'], disneyS: ['Disney Plus', 'https://www.disneyplus.com/series/wp/'],
  prime: ['Amazon Prime Video', 'https://www.amazon.com/gp/video/detail/'], appleM: ['Apple TV', 'https://tv.apple.com/movie/'], appleS: ['Apple TV', 'https://tv.apple.com/show/'], hbo: ['HBO Max', 'https://play.hbomax.com/'] };
// Direct thumbnail address of a Wikimedia Commons file, in one of the sizes Wikimedia serves from cache.
export function commons(uri, width) {
  const name = decodeURIComponent(uri.split('/').pop()).replace(/ /g, '_'), hash = createHash('md5').update(name).digest('hex'), file = encodeURIComponent(name);
  const thumb = /\.svg$/i.test(name) ? `${width}px-${file}.png` : /\.tiff?$/i.test(name) ? `lossy-page1-${width}px-${file}.jpg` : `${width}px-${file}`;
  return `https://upload.wikimedia.org/wikipedia/commons/thumb/${hash[0]}/${hash.slice(0, 2)}/${file}/${thumb}`;
}

export function wikidataTitle(f) {
  const values = k => f[k] || [], names = k => [...new Set(values(k).map(x => x.en || x.nl).filter(Boolean))];
  const kinds = values('kind').map(x => (x.en || '').toLowerCase()).join('|');
  const type = values('movie').length ? 'movie' : values('tv').length || values('maze').length || /series|program|season|show/.test(kinds) ? 'tv' : /film|movie|special|documentary/.test(kinds) ? 'movie' : null;
  if (!type || !f.name || /porn|hentai|erotic film/.test([kinds, ...values('genre').map(x => (x.en || '').toLowerCase())].join('|'))) return null;
  let id = null;
  if (type === 'tv') for (const m of values('maze')) id ||= get(`SELECT id FROM titles WHERE source='tvmaze' AND ext_id=?`, m.v)?.id;
  if (!id) {
    const tm = values(type === 'movie' ? 'movie' : 'tv')[0]?.v;
    const [source, ext_id] = tm ? ['tmdb', tm] : ['wikidata', f.id];
    const existing = get('SELECT id,detail_at FROM titles WHERE source=? AND type=? AND ext_id=?', source, type, ext_id);
    if (existing?.detail_at && source === 'tmdb') id = existing.id; // richer TMDB record wins
    else {
      const date = values('date').map(x => x.v.slice(0, 10)).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)).sort()[0] || null;
      const genres = [...values('genre'), ...values('kind')].map(x => x.en || '');
      const poster = (values('poster')[0] || values('photo')[0])?.v, photos = [...values('poster'), ...values('photo')].map(x => x.v);
      const cert = values('mpa')[0]?.en || null, cast = names('cast').slice(0, 20);
      id = upsertTitle({ source, ext_id, type, name: f.name, original_name: f.en || f.name, overview: f.about || '', poster: poster ? commons(poster, 500) : undefined, release_date: date, year: date ? +date.slice(0, 4) : null,
        popularity: f.links, language: values('language').map(x => x.iso).find(Boolean) || null, countries: [...new Set(values('country').map(x => x.code).filter(Boolean))].join(','), genres: JSON.stringify(genreNames(genres)),
        cast_names: cast.join(', '), directors: names('director').join(', '), anime: genres.some(g => /anime/i.test(g)) ? 1 : 0, certification: cert, age: certificationAge(cert),
        detail: JSON.stringify({ cast: cast.map(name => ({ name })), photos: photos.map(p => ({ thumb: commons(p, 500), full: commons(p, 1280) })), writers: names('writer'), music: names('music'), studios: names('studio').slice(0, 5),
          credit: { name: 'Wikidata (CC0) and Wikimedia Commons', url: `https://www.wikidata.org/wiki/${f.id}` } }) });
    }
  }
  for (const [key, [name, base]] of Object.entries(SERVICES)) if (values(key)[0]) servicePage(id, name, base + values(key)[0].v);
  return id;
}

export async function wikidataBatch(ids) {
  const items = ids.map(i => `wd:${i}`).join(' ');
  const rows = await sparql(`SELECT ?f ?p ?v ?en ?code ?iso WHERE { VALUES ?f {${items}} VALUES ?p {${Object.keys(PROPS).map(p => `wdt:${p}`).join(' ')}} ?f ?p ?v.
    OPTIONAL{?v rdfs:label ?en FILTER(lang(?en)="en")} OPTIONAL{?v wdt:P297 ?code} OPTIONAL{?v wdt:P218 ?iso} }`);
  const labels = await sparql(`SELECT ?f ?links ?en ?nl ?mul ?den ?dnl WHERE { VALUES ?f {${items}} ?f wikibase:sitelinks ?links. OPTIONAL{?f rdfs:label ?en FILTER(lang(?en)="en")} OPTIONAL{?f rdfs:label ?nl FILTER(lang(?nl)="nl")}
    OPTIONAL{?f rdfs:label ?mul FILTER(lang(?mul)="mul")} OPTIONAL{?f schema:description ?den FILTER(lang(?den)="en")} OPTIONAL{?f schema:description ?dnl FILTER(lang(?dnl)="nl")} }`);
  const out = new Map(), val = (r, k) => r[k]?.value, last = u => u.split('/').pop();
  for (const r of labels) { const id = last(val(r, 'f')); out.set(id, { id, links: +val(r, 'links'), en: val(r, 'en') || val(r, 'mul'), name: val(r, 'en') || val(r, 'mul') || val(r, 'nl'), about: val(r, 'den') || val(r, 'dnl') }); }
  for (const r of rows) { const f = out.get(last(val(r, 'f'))); if (f) (f[PROPS[last(val(r, 'p'))]] ||= []).push({ v: val(r, 'v'), en: val(r, 'en'), nl: val(r, 'nl'), code: val(r, 'code'), iso: val(r, 'iso') }); }
  return [...out.values()];
}

export async function importWikidata() {
  const ids = new Map(), collect = async where => { for (const r of await sparql(`SELECT DISTINCT ?f ?l WHERE { ${where} ?f wikibase:sitelinks ?l. }`)) ids.set(r.f.value.split('/').pop(), +(r.l?.value || 0)); };
  openState.step = 'Finding films and streaming titles';
  // One list per service and per popularity band keeps each query below Wikidata's time limit.
  const lists = [...['P1874', 'P7595', 'P7596', 'P9586', 'P9751', 'P8298'].map(p => `?f wdt:${p} [].`),
    ...['P4947', 'P4983'].map(p => `?f wdt:${p} []. FILTER(?l>=6)`), '?f wdt:P31 wd:Q20650540.', '?f wdt:P31 wd:Q63952888.'];
  for (const w of lists) { try { await collect(w); } catch (e) { openState.errors++; log('error', 'open', e.message); } }
  // Best-known titles first, so an interrupted run still has what people look for.
  const queue = [...ids].sort((a, b) => b[1] - a[1]).map(x => x[0]), size = 200, total = Math.ceil(queue.length / size);
  let done = 0;
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let batch; (batch = queue.splice(0, size)).length;) {
      try { const list = await wikidataBatch(batch); transaction(() => { for (const f of list) if (wikidataTitle(f)) openState.titles++; }); }
      catch (e) { openState.errors++; log('error', 'open', e.message); }
      openState.step = `Loading films (${++done}/${total})`;
    }
  }));
}

/* ---------- films that play inside the app ---------- */
// Published by the makers themselves under Creative Commons. Each YouTube video is checked against the maker's channel first.
// The makers' own posters, free to use (CC BY), at Wikimedia Commons.
const POSTERS = { 'Big Buck Bunny': 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Big_buck_bunny_poster_big.jpg', Sintel: 'https://upload.wikimedia.org/wikipedia/commons/8/8f/Sintel_poster.jpg' };
const OPEN_FILMS = [['Big Buck Bunny', 2008, 'aqz-KE-bpKQ', 'BigBuckBunny_124', 'Comedy'], ['Sintel', 2010, 'eRsGyueVLvQ', 'Sintel', 'Fantasy'], ['Tears of Steel', 2012, 'R6MlUcmOul8', null, 'Science Fiction'],
  ['Elephants Dream', 2006, 'TLkA0RELQ1g', null, 'Science Fiction'], ['Cosmos Laundromat', 2015, 'Y-rmzh0PI3c', null, 'Fantasy'], ['Spring', 2019, 'WhWc3b3KhnY', null, 'Fantasy'], ['Agent 327: Operation Barbershop', 2017, 'mN0zPOpADL4', null, 'Action'],
  ['Charge', 2022, 'UXqq0ZvbOnk', null, 'Action'], ['Sprite Fright', 2021, '_cMxraX_5RE', null, 'Horror'], ['Coffee Run', 2020, 'PVGeM40dABA', null, 'Comedy'], ['HERO', 2018, 'pKmSdY56VtY', null, 'Action'],
  ['Caminandes 3: Llamigos', 2016, 'SkVqJ1SGeL0', null, 'Comedy'], ['Wing It!', 2023, 'u9lj-c29dxI', null, 'Comedy'], ['Sita Sings the Blues', 2008, null, 'Sita_Sings_the_Blues', 'Music']];

async function importOpenFilms() {
  openState.step = 'Loading open films';
  for (const [name, year, yt, archive, genre] of OPEN_FILMS) {
    try {
      const video = yt && await youtubeCheck(yt);
      const official = video && /\/@Blender(Official|Studio)$/.test(video.author_url || '');
      if (!official && !archive) { log('warn', 'open', `${name}: official video not found`); continue; }
      const art = official ? `https://i.ytimg.com/vi/${yt}/maxresdefault.jpg` : null;
      const id = upsertTitle({ source: 'open', ext_id: yt || archive, type: 'movie', name, year, release_date: `${year}-01-01`, overview: official ? 'An open film by Blender. Watch it here in full, for free.' : 'An animated feature by Nina Paley, released under CC0.',
        poster: POSTERS[name] || art || `https://archive.org/services/img/${archive}`, backdrop: name === 'Sintel' ? null : art, popularity: 95, language: 'en', genres: JSON.stringify(['Animation', genre]), directors: official ? '' : 'Nina Paley' });
      if (official && !get(`SELECT 1 FROM sources WHERE title_id=? AND kind='youtube'`, id))
        run(`INSERT INTO sources(title_id,kind,url,label,license,active,status,checked) VALUES(?,'youtube',?,'YouTube · Blender','Official YouTube embed by the maker',1,'ok',?)`, id, yt, now());
      if (archive) { await archiveImport(archive, id); run(`UPDATE sources SET active=1 WHERE title_id=? AND kind='mp4' AND status='unchecked'`, id); }
      openState.titles++;
    } catch (e) { openState.errors++; log('error', 'open', `${name}: ${e.message}`); }
  }
}

export async function openSync() {
  if (openState.running) return;
  Object.assign(openState, { running: true, titles: 0, errors: 0 });
  try {
    await importOpenFilms();
    await importFree().catch(e => { openState.errors++; log('error', 'free', e.message); });
    if (!configured()) {
      await importSeries().catch(e => { openState.errors++; log('error', 'open', e.message); });
      openState.step = 'Loading photos for popular series';
      for (const t of all(`SELECT ext_id FROM titles WHERE source='tvmaze' AND id IN (SELECT id FROM (SELECT id FROM titles WHERE source='tvmaze' ORDER BY popularity DESC, rating DESC LIMIT 60) UNION SELECT id FROM (SELECT id FROM titles WHERE anime=1 AND source='tvmaze' ORDER BY popularity DESC, rating DESC LIMIT 40))`)) {
        await mazeDetail(t.ext_id).catch(e => { openState.errors++; log('error', 'open', e.message); });
        await sleep(process.env.TVMAZE_BASE ? 0 : 550);
      }
    }
    await importWikidata();
    openState.step = 'Finding trailers';
    await importStudioTrailers().catch(e => { openState.errors++; log('error', 'channels', e.message); });
    await importTrailers().catch(e => { openState.errors++; log('error', 'channels', e.message); });
    log('info', 'open', `Free catalogue updated: ${openState.titles} titles, ${openState.errors} errors`);
  } catch (e) { openState.errors++; log('error', 'open', e.message); } finally { openState.running = false; openState.step = ''; openState.finished = now(); }
}

/* ---------- streaming services ---------- */
// name, website, name in the catalogue
export const STREAMING = [['Netflix', 'https://www.netflix.com/nl/', 'Netflix'], ['Disney+', 'https://www.disneyplus.com/nl-nl', 'Disney Plus'], ['Prime Video', 'https://www.primevideo.com/', 'Amazon Prime Video'], ['HBO Max', 'https://www.hbomax.com/nl/nl', 'HBO Max'],
  ['Videoland', 'https://www.videoland.com/', 'Videoland'], ['SkyShowtime', 'https://www.skyshowtime.com/nl', 'SkyShowtime'], ['Apple TV', 'https://tv.apple.com/nl', 'Apple TV'], ['Viaplay', 'https://viaplay.com/nl-nl/', 'Viaplay'], ['Crunchyroll', 'https://www.crunchyroll.com/', 'Crunchyroll'],
  ['MUBI', 'https://mubi.com/nl/nl', 'MUBI'], ['Pathé Thuis', 'https://www.pathe-thuis.nl/', 'Pathé Thuis'], ['Picl', 'https://picl.nl/', 'Picl'], ['NLZIET', 'https://www.nlziet.nl/', 'NLZIET'], ['JustWatch', 'https://www.justwatch.com/nl', 'JustWatch'], ['IMDb', 'https://www.imdb.com/', 'IMDb']];

/* ---------- search links ---------- */
// These open the service's own search page; they do not claim the title is there.
const SEARCH = [['JustWatch', 'https://www.justwatch.com/nl/zoek?q='], ['YouTube', 'https://www.youtube.com/results?search_query='], ['Netflix', 'https://www.netflix.com/search?q='],
  ['Prime Video', 'https://www.primevideo.com/search?phrase='], ['Crunchyroll', 'https://www.crunchyroll.com/search?q='], ['IMDb', 'https://www.imdb.com/find/?q='], ['Pathé Thuis', 'https://www.pathe-thuis.nl/zoeken?q='], ['MUBI', 'https://mubi.com/nl/search/films?query='], ['Plex', 'https://watch.plex.tv/search?q='], ['Rakuten TV', 'https://www.rakuten.tv/nl/search?q=']];
export const searchLinks = t => SEARCH.map(([name, base]) => ({ name, url: base + encodeURIComponent(name === 'YouTube' ? `${t.name} ${t.year || ''} ${t.type === 'movie' ? 'film' : 'serie'}` : t.name) }));
