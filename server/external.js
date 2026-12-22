// Internet Archive (openly licensed films), YouTube (official embeds) and Jikan (anime season data).
import { get, run, all, now, log } from './db.js';
import { upsertTitle, visibility, card } from './catalog.js';
import { configured, remoteSearch } from './tmdb.js';

const ARCHIVE = () => process.env.ARCHIVE_BASE || 'https://archive.org';
const YOUTUBE = () => process.env.YOUTUBE_BASE || 'https://www.youtube.com';
const JIKAN = () => process.env.JIKAN_BASE || 'https://api.jikan.moe/v4';

const json = async url => {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} returned status ${res.status}`), { status: 502 });
  return res.json();
};

export const openLicense = url => /^https?:\/\/creativecommons\.org\/(licenses|publicdomain)\//.test(url || '');
const one = v => Array.isArray(v) ? v[0] : v;

export async function archiveSearch(query, page = 1) {
  const words = String(query || '').replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
  const q = `mediatype:movies AND licenseurl:*creativecommons.org* AND format:(h.264 OR MPEG4)${words ? ` AND title:(${words})` : ' AND collection:(feature_films)'}`;
  const url = new URL(`${ARCHIVE()}/advancedsearch.php`);
  url.searchParams.set('q', q);
  for (const f of ['identifier', 'title', 'year', 'licenseurl', 'downloads']) url.searchParams.append('fl[]', f);
  url.searchParams.set('sort[]', 'downloads desc');
  url.searchParams.set('rows', '30'); url.searchParams.set('page', page); url.searchParams.set('output', 'json');
  const d = await json(url);
  return d.response.docs.filter(x => openLicense(one(x.licenseurl)))
    .map(x => ({ identifier: x.identifier, title: one(x.title), year: one(x.year), license: one(x.licenseurl),
      url: `https://archive.org/details/${x.identifier}`, imported: !!get(`SELECT 1 FROM sources WHERE url LIKE ?`, `%/download/${x.identifier}/%`) }));
}

// Imports one item as an INACTIVE source: an administrator checks the rights before publishing it.
export async function archiveImport(identifier, titleId) {
  if (!/^[\w.\-]+$/.test(identifier)) throw Object.assign(new Error('Invalid identifier'), { status: 400 });
  const d = await json(`${ARCHIVE()}/metadata/${identifier}`);
  const m = d.metadata;
  if (!m) throw Object.assign(new Error('Item not found'), { status: 404 });
  const license = one(m.licenseurl);
  if (!openLicense(license)) throw Object.assign(new Error('This item has no open licence and will not be imported'), { status: 400 });
  const videos = d.files.filter(f => /\.mp4$/i.test(f.name) && !f.private).sort((a, b) => (+b.height || 0) - (+a.height || 0));
  if (!videos.length) throw Object.assign(new Error('No MP4 file in this item'), { status: 400 });
  const fileUrl = f => `${ARCHIVE()}/download/${identifier}/${f.name.split('/').map(encodeURIComponent).join('/')}`;
  if (!titleId) {
    const description = String(one(m.description) || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000);
    const year = +String(one(m.year) || one(m.date) || '').slice(0, 4) || null;
    titleId = upsertTitle({ source: 'archive', ext_id: identifier, type: 'movie', name: one(m.title) || identifier, overview: description,
      poster: `${ARCHIVE()}/services/img/${identifier}`, year, release_date: year ? `${year}-01-01` : null,
      directors: [m.director || m.creator].flat().filter(Boolean).join(', '), popularity: 1, genres: '[]' });
  }
  const subtitles = d.files.filter(f => /\.(vtt|srt)$/i.test(f.name)).map(f => ({
    lang: f.name.match(/[._-]([a-z]{2,3})\.(?:vtt|srt)$/i)?.[1]?.toLowerCase() || 'und', label: f.name.replace(/\.\w+$/, ''), url: fileUrl(f) }));
  const seen = new Set();
  let added = 0;
  for (const f of videos) {
    const quality = f.height ? `${f.height}p` : 'original';
    if (seen.has(quality) || get('SELECT 1 FROM sources WHERE url=?', fileUrl(f))) continue;
    seen.add(quality);
    run(`INSERT INTO sources(title_id,kind,url,label,quality,subtitles,license,downloadable,size,active) VALUES(?,?,?,?,?,?,?,?,?,0)`,
      titleId, 'mp4', fileUrl(f), 'Internet Archive', quality, JSON.stringify(subtitles), license, 1, +f.size || null);
    added++;
  }
  log('info', 'archive', `${identifier} imported (${added} sources, awaiting review)`);
  return { titleId, added };
}

export const youtubeId = url => String(url).match(/(?:youtu\.be\/|[?&]v=|\/embed\/)([\w-]{11})(?![\w-])/)?.[1] || (/^[\w-]{11}$/.test(url) ? url : null);

// Does YouTube's own player accept this video on another site, here? Some makers switch that off, set an age limit or block countries.
export async function embeddable(id) {
  const res = await fetch(`${process.env.YOUTUBE_BASE || 'https://www.youtube-nocookie.com'}/embed/${id}`, { headers: { referer: 'https://cinehub.example/' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`YouTube returned status ${res.status}`); }
  return !/previewPlayabilityStatus\\?":\{\\?"status\\?":\\?"(UNPLAYABLE|ERROR|LIVE_STREAM_OFFLINE|CONTENT_CHECK_REQUIRED)/.test(await res.text());
}

export async function youtubeCheck(id) {
  const url = `${YOUTUBE()}/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (res.ok) return res.json();
  if ([401, 403, 404].includes(res.status)) return null;
  throw new Error(`YouTube returned status ${res.status}`);
}

export async function animeSeason(profile) {
  if (profile?.kids) return [];
  const key = 'jikan:season';
  let hit = get('SELECT body FROM cache WHERE key=? AND expires>?', key, now());
  if (!hit) {
    let d;
    try {
      const r = await fetch(`${JIKAN()}/seasons/now?sfw=true&limit=24`, { signal: AbortSignal.timeout(4000) });
      d = r.ok ? await r.json() : { data: [] };
    } catch { d = { data: [] }; }
    // Remember an outage briefly so the anime page stays fast.
    if (!d.data.length) { run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', key, '[]', now() + 10 * 60e3); return []; }
    hit = { body: JSON.stringify(d.data.map(a => ({ name: a.title_english || a.title, japanese: a.title, poster: a.images?.jpg?.large_image_url,
      score: a.score, episodes: a.episodes, url: a.url }))) };
    run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', key, hit.body, now() + 6 * 3600e3);
  }
  return JSON.parse(hit.body);
}

// Finds the catalogue entry that belongs to a seasonal anime, searching TMDB when needed.
export async function matchAnime(name, profile) {
  if (configured()) await remoteSearch(name);
  const terms = name.match(/[\p{L}\p{N}]+/gu);
  if (!terms) return null;
  const vis = visibility(profile);
  const row = get(`SELECT t.* FROM titles_fts f JOIN titles t ON t.id=f.rowid WHERE titles_fts MATCH ? AND t.anime=1 AND ${vis.sql}
    ORDER BY bm25(titles_fts), t.popularity DESC LIMIT 1`, `{name original_name} : (${terms.map(w => `"${w}"`).join(' ')})`, ...vis.params);
  return row ? card(row) : null;
}
