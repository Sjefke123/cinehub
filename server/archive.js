// Free films and complete series from curated Internet Archive collections, played inside the app.
// Only items with an explicit public domain or Creative Commons statement, and only from collections kept by the
// archive or institution behind the material. Licences claimed by arbitrary uploaders are not trusted.
import { get, run, now, log } from './db.js';
import { upsertTitle } from './catalog.js';
import { transaction, openState } from './open.js';
import { json, pool, FRAGMENT, ARCHIVE } from './free.js';

const one = v => Array.isArray(v) ? v[0] : v;
const text = v => String([v].flat().filter(Boolean).join(' ')).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, '\'').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const seconds = f => String(f.length || 0).split(':').reduce((n, p) => n * 60 + +p, 0);
const picture = id => `https://archive.org/services/img/${id}`;
const page = id => `https://archive.org/details/${id}`;
const NASA = 'collection:nasa AND rights:"Public Domain"';

// Not complete films, or not suitable without an age check.
const LEAVE_OUT = /\bparts?\b|\bpt\.? ?\d|\breel\b|footage|home movies?|amateur film|stock shot|unedited|\btrims\b|commercials?\b|screen ad\b|stripper|striptease|burlesque|nudist|\bnudes?\b|sex online|voyeur/i;
// "Helicopter, The" becomes "The Helicopter".
const natural = name => name.replace(/^(.+), (The|A|An)( \(.*\))?$/, '$2 $1$3');
const FILMS = 'collection:prelinger AND licenseurl:*publicdomain*';
const SERIES = [
  { id: 'nasa-sci-files', name: 'NASA SCI Files', query: `${NASA} AND title:"SCI Files"`, prefix: /^NASA SCI Files\s*[-:]\s*/i, genres: ['Documentary', 'Family'], popularity: 40, clips: true,
    about: 'The tree house detectives solve mysteries with science. An educational series by NASA, with complete episodes and short clips.' },
  { id: 'nasa-connect', name: 'NASA Connect', query: `${NASA} AND title:"NASA Connect"`, prefix: /^NASA Connect\s*[-:]\s*/i, genres: ['Documentary', 'Family'], popularity: 36, clips: true,
    about: 'Mathematics, science and technology at work inside NASA. An educational series with complete episodes and short clips.' },
  { id: 'nasa-destination-tomorrow', name: 'NASA Destination Tomorrow', query: `${NASA} AND title:"Destination Tomorrow"`, prefix: /^NASA Destination Tomorrow\s*[-:]\s*/i, genres: ['Documentary'], popularity: 38, clips: true,
    about: 'A magazine series about NASA research past, present and future, with complete episodes and short clips.' },
  { id: 'nasa-ksnn', name: 'NASA Kids Science News Network', query: `${NASA} AND title:"KSNN"`, prefix: /^NASA KSNN\s*[-:]\s*/i, genres: ['Documentary', 'Family'], popularity: 30, about: 'One-minute answers to questions children ask about science, by NASA.' },
  { id: 'computer-chronicles', name: 'The Computer Chronicles', query: 'collection:computerchronicles AND licenseurl:*creativecommons*', skip: /^[a-z]{2}_|arabic|spanish|french/i, genres: ['Documentary', 'History'], popularity: 45,
    about: 'The television series that followed the rise of the personal computer from the 1980s into the 2000s. These episodes are released under Creative Commons.' },
  { id: 'net-cafe', name: 'Net Cafe', query: 'collection:netcafe AND licenseurl:*creativecommons*', genres: ['Documentary', 'History'], popularity: 34, about: 'A television series about the early internet and the people who built it. These episodes are released under Creative Commons.' },
  { id: 'universal-newsreels', name: 'Universal Newsreels', query: 'collection:universal_newsreels AND licenseurl:*publicdomain*', prefix: /,?\s*\d{4}\/\d\d\/\d\d.*$/, years: true, genres: ['Documentary', 'History', 'War'], popularity: 42,
    about: 'The newsreels shown in cinemas between 1929 and 1967, arranged by year: world events, sport and daily life as audiences saw them at the time.' }
];

async function list(query) {
  const p = new URLSearchParams({ q: `${query} AND mediatype:movies`, rows: '5000', output: 'json' });
  for (const f of ['identifier', 'title', 'year', 'date', 'downloads']) p.append('fl[]', f);
  return ((await json(`${ARCHIVE()}/advancedsearch.php?${p}`))?.response?.docs || []).filter(d => /^[\w.\-]+$/.test(d.identifier));
}

// The playable files of one item with its licence, or null when anything is unclear.
async function open(identifier) {
  const d = await json(`${ARCHIVE()}/metadata/${identifier}`), m = d?.metadata;
  if (!m || d.is_dark || m['access-restricted-item']) return null;
  const licence = one(m.licenseurl), free = /creativecommons\.org\/(licenses|publicdomain)\//.test(licence || '') ? licence : /^public domain$/i.test(one(m.rights) || '') ? 'Public domain' : null;
  if (!free) return null;
  const videos = (d.files || []).filter(f => /\.mp4$/i.test(f.name) && !f.private && !/HiRes/i.test(f.format || '') && seconds(f) >= 20 && +f.size > 1e5 && +f.size < 3e9);
  const longest = Math.max(0, ...videos.map(seconds)), best = new Map();
  for (const f of videos) if (seconds(f) > longest * 0.9 && !(+best.get(+f.height)?.size <= +f.size)) best.set(+f.height, f);
  const files = [...best.values()].sort((a, b) => (+b.height || 0) - (+a.height || 0)).slice(0, 2)
    .map(f => ({ url: `${ARCHIVE()}/download/${identifier}/${f.name.split('/').map(encodeURIComponent).join('/')}`, quality: +f.height ? `${+f.height}p` : 'original', size: +f.size }));
  const year = +String(one(m.date) || one(m.year) || '').match(/\b(18|19|20)\d\d\b/)?.[0] || null;
  return files.length ? { id: identifier, title: text(one(m.title)) || identifier, about: text(m.description).slice(0, 1200), year, by: text(m.creator).slice(0, 100), seconds: longest, files, license: `${free} · ${page(identifier)}` } : null;
}

const save = (titleId, item, files, season = 0, episode = 0) => { for (const f of files) run(`INSERT INTO sources(title_id,season,episode,kind,url,label,quality,license,downloadable,size,active,status,checked) VALUES(?,?,?,'mp4',?,'Internet Archive',?,?,1,?,1,'ok',?)`,
  titleId, season, episode, f.url, f.quality, item.license, f.size, now()); };

async function films() {
  // Parts of longer films and loose footage are left out: every title here is a complete film.
  const docs = (await list(FILMS)).filter(d => !FRAGMENT.test(d.title) && !LEAVE_OUT.test(d.title)
    && !get(`SELECT 1 FROM titles WHERE source='archive' AND ext_id=?`, d.identifier) && !get('SELECT 1 FROM sources WHERE url>=? AND url<?', `${ARCHIVE()}/download/${d.identifier}/`, `${ARCHIVE()}/download/${d.identifier}0`));
  const popular = new Map(docs.map(d => [d.identifier, d.downloads])), found = [];
  let done = 0;
  await pool(docs, 8, async d => {
    const item = await open(d.identifier);
    if (item && item.seconds >= 60) found.push(item);
    if (++done % 50 === 0) openState.step = `Checking archive films (${done}/${docs.length})`;
  });
  transaction(() => { for (const f of found) {
    const id = upsertTitle({ source: 'archive', ext_id: f.id, type: 'movie', name: natural(f.title), overview: f.about, poster: picture(f.id), year: f.year, release_date: f.year ? `${f.year}-01-01` : null,
      popularity: Math.log10((popular.get(f.id) || 0) + 1), language: 'en', countries: 'US', genres: JSON.stringify(['Documentary', 'History']),
      detail: JSON.stringify({ runtime: Math.max(1, Math.round(f.seconds / 60)), studios: f.by ? [f.by] : [], credit: { name: 'Prelinger Archives, Internet Archive', url: page(f.id) } }) });
    save(id, f, f.files);
    openState.titles++;
  } });
  return found.length;
}

async function series(s) {
  if (get(`SELECT 1 FROM titles t JOIN sources x ON x.title_id=t.id WHERE t.source='archive' AND t.type='tv' AND t.ext_id=?`, s.id)) return 0;
  openState.step = `Loading ${s.name}`;
  const docs = (await list(s.query)).filter(d => !s.skip?.test(d.identifier) && !s.skip?.test(d.title) && !/sex online|voyeur/i.test(d.title)), found = [];
  await pool(docs, 8, async d => { const item = await open(d.identifier); if (item) found.push(item); });
  const number = x => +x.title.match(/episode (\d+)/i)?.[1] || 999;
  found.sort((a, b) => (a.year || 9999) - (b.year || 9999) || number(a) - number(b) || (a.id < b.id ? -1 : 1));
  const seen = new Set(), groups = new Map();
  for (const f of found) {
    f.name = (s.prefix ? f.title.replace(s.prefix, '') : f.title).trim() || f.title;
    f.name = natural(f.name);
    if (seen.has(`${f.name.toLowerCase()}|${f.year}`)) continue;
    seen.add(`${f.name.toLowerCase()}|${f.year}`);
    const season = s.years ? f.year : s.clips && f.seconds < 1200 ? 2 : 1;
    if (season) groups.set(season, [...(groups.get(season) || []), f]);
  }
  if (!groups.size) return 0;
  const seasons = [...groups.keys()].sort((a, b) => a - b), years = found.map(f => f.year).filter(Boolean);
  const episodes = seasons.flatMap(n => groups.get(n).map((f, i) => ({ season: n, number: i + 1, name: f.name, overview: f.about.slice(0, 400), still: picture(f.id), air_date: f.year ? String(f.year) : null, runtime: Math.max(1, Math.round(f.seconds / 60)) })));
  transaction(() => {
    const cover = groups.get(seasons[0]).find(f => f.seconds > 0), first = years.length ? Math.min(...years) : null;
    const id = upsertTitle({ source: 'archive', ext_id: s.id, type: 'tv', name: s.name, overview: s.about, poster: picture(cover.id), backdrop: picture(cover.id), year: first, release_date: first ? `${first}-01-01` : null, popularity: s.popularity, language: 'en', countries: 'US',
      genres: JSON.stringify(s.genres), detail: JSON.stringify({ episodes, seasons: seasons.map(n => ({ number: n, name: s.years ? String(n) : !s.clips ? 'All episodes' : n === 1 ? 'Full episodes' : 'Short clips' })), credit: { name: 'Internet Archive', url: page(cover.id) } }) });
    for (const n of seasons) groups.get(n).forEach((f, i) => save(id, f, f.files.slice(0, 1), n, i + 1));
    openState.titles++;
  });
  return episodes.length;
}

export async function importArchive() {
  let episodes = 0;
  for (const s of SERIES) episodes += await series(s).catch(e => { openState.errors++; log('error', 'archive', `${s.name}: ${e.message}`); return 0; });
  const count = await films();
  log('info', 'archive', `Internet Archive: ${count} films and ${episodes} episodes added`);
  return { films: count, episodes };
}
