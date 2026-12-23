// The long lists of whole episodes and films that publishers put on their own YouTube channels (seed/library.json.gz).
// Every video in it was read from the publisher's own channel, is long enough to be the real thing, and may play on other sites.
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { get, all, run, now, log } from './db.js';
import { upsertTitle } from './catalog.js';
import { transaction } from './open.js';

const DEFAULT = new URL('../seed/library.json.gz', import.meta.url);
const still = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, large = id => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
const PART = 50; // videos without a number are shown in parts of this size
const EXTRA = 100, COLLECTIONS = 200;

const addSource = (titleId, v, from, content, audio, season = 0, episode = 0) => run(`INSERT INTO sources(title_id,season,episode,kind,url,label,content,audio,license,active,status,checked) VALUES(?,?,?,'youtube',?,?,?,?,?,1,'ok',?)`,
  titleId, season, episode, v, `YouTube · ${from}`, content, audio, `Official YouTube embed · https://www.youtube.com/watch?v=${v}`, now());

// The number the publisher gives an episode is kept; the rest is counted on in parts, collections of several episodes apart.
function place(videos, taken) {
  const numbered = [], loose = [], sets = [];
  for (const [video, season, number, name, minutes, many] of videos) {
    const e = { video, season, number, name, minutes };
    if (many) sets.push(e);
    else if (season > 0 && season < EXTRA && number > 0 && !taken.has(`${season}|${number}`)) { taken.add(`${season}|${number}`); numbered.push(e); }
    else loose.push(e);
  }
  for (const [list, first] of [[loose, EXTRA], [sets, COLLECTIONS]]) {
    let season = first + 1, number = 1;
    for (const e of list) {
      while (taken.has(`${season}|${number}`) || number > PART) { if (++number > PART) { season++; number = 1; } }
      taken.add(`${season}|${number}`);
      numbered.push({ ...e, season, number });
    }
  }
  return numbered;
}

const seasonName = (n, known, onlyLoose) => known.get(n) || (n > COLLECTIONS ? `Collections${n > COLLECTIONS + 1 ? ` ${n - COLLECTIONS}` : ''}`
  : n > EXTRA ? `${onlyLoose ? 'Episodes' : 'More episodes'} ${(n - EXTRA - 1) * PART + 1}–${(n - EXTRA) * PART}` : `Season ${n}`);

function series(s, have) {
  const videos = s.videos.filter(v => !have.has(v[0]));
  if (!videos.length) return 0;
  const row = get(`SELECT id,detail FROM titles WHERE source='youtube' AND type='tv' AND ext_id=?`, s.key);
  if (s.old && !row) return 0;
  const detail = row ? JSON.parse(row.detail) : { episodes: [], seasons: [] };
  const added = place(videos, new Set(detail.episodes.map(e => `${e.season}|${e.number}`)));
  const clean = n => n.replace(/\s*\(\s*\)\s*$/, '').trim();
  const episodes = [...detail.episodes, ...added.map(e => ({ video: e.video, content: 'episode', season: e.season, number: e.number, name: clean(e.name), overview: '', still: still(e.video), air_date: null }))]
    .sort((a, b) => a.season - b.season || a.number - b.number);
  const known = new Map((detail.seasons || []).map(x => [x.number, x.name]));
  const numbers = [...new Set(episodes.map(e => e.season))].sort((a, b) => a - b);
  const seasons = numbers.map(number => ({ number, name: seasonName(number, known, numbers.every(n => n > EXTRA)) }));
  let id = row?.id;
  if (!id) {
    // The poster and description of the real series, when the catalogue knows it; that entry is then not shown twice.
    const twin = s.maze && get(`SELECT * FROM titles WHERE source='tvmaze' AND ext_id=?`, String(s.maze));
    const picture = twin?.poster || large(episodes[0].video);
    id = upsertTitle({ source: 'youtube', ext_id: s.key, type: 'tv', name: s.name, overview: twin?.overview || s.about, poster: picture, backdrop: twin?.backdrop || large(episodes[0].video),
      year: twin?.year ?? null, rating: twin?.rating ?? undefined, popularity: 75, language: 'en', cast_names: s.words || '', anime: 0, kids: s.kids ?? null, age: s.kids >= 16 ? s.kids : undefined,
      genres: JSON.stringify(s.genres), detail: JSON.stringify({ episodes, seasons, credit: { name: `${s.name} on YouTube`, url: `https://www.youtube.com/watch?v=${episodes[0].video}` } }) });
    if (twin && !get('SELECT 1 FROM sources WHERE title_id=?', twin.id)) run('UPDATE titles SET hidden=1 WHERE id=?', twin.id);
  } else run('UPDATE titles SET detail=? WHERE id=?', JSON.stringify({ ...detail, episodes, seasons }), id);
  for (const e of added) {
    addSource(id, e.video, s.name, 'episode', s.audio || null, e.season, e.number);
    run('INSERT INTO episodes_fts(name,title_id,season,episode) VALUES(?,?,?,?)', e.name, id, e.season, e.number);
    have.add(e.video);
  }
  return added.length;
}

export function importLibrary(file = process.env.LIBRARY || DEFAULT) {
  // Tests talk to a pretend YouTube and only read a library they name themselves.
  if (!existsSync(file) || (process.env.YOUTUBE_BASE && file === DEFAULT)) return 0;
  const raw = readFileSync(file), library = JSON.parse(String(file).endsWith('.gz') ? gunzipSync(raw) : raw);
  let count = 0;
  transaction(() => {
    const have = new Set(all(`SELECT url FROM sources WHERE kind='youtube'`).map(s => s.url));
    for (const s of library.series) count += series(s, have);
    for (const [video, source, ext, from] of library.films) {
      const film = !have.has(video) && get(`SELECT id FROM titles WHERE source=? AND type='movie' AND ext_id=?`, source, String(ext));
      if (!film) continue;
      addSource(film.id, video, from, 'film', null);
      have.add(video); count++;
    }
    // Clean trailing "()" from episode names in existing data.
    for (const t of all(`SELECT id, detail FROM titles WHERE source='youtube' AND type='tv' AND detail LIKE '%()%'`)) {
      const d = JSON.parse(t.detail); let changed = false;
      for (const ep of d.episodes) { const c = ep.name.replace(/\s*\(\s*\)\s*$/, '').trim(); if (c !== ep.name) { ep.name = c; changed = true; } }
      if (changed) run('UPDATE titles SET detail=? WHERE id=?', JSON.stringify(d), t.id);
    }
    // YouTube series that missed a TVmaze twin in the library file: adopt the twin's poster and backdrop by name.
    for (const yt of all(`SELECT id, name, poster, backdrop FROM titles WHERE source='youtube' AND type='tv' AND (poster LIKE '%ytimg%' OR backdrop LIKE '%ytimg%' OR backdrop IS NULL)`)) {
      const twin = get(`SELECT poster, backdrop FROM titles WHERE source='tvmaze' AND name=? AND poster IS NOT NULL`, yt.name);
      if (twin) {
        const setPoster = yt.poster?.includes('ytimg') && twin.poster;
        const setBackdrop = (!yt.backdrop || yt.backdrop.includes('ytimg')) && twin.backdrop;
        if (setPoster || setBackdrop) run(`UPDATE titles SET ${[setPoster && 'poster=?', setBackdrop && 'backdrop=?'].filter(Boolean).join(',')} WHERE id=?`, ...[setPoster && twin.poster, setBackdrop && twin.backdrop].filter(Boolean), yt.id);
      }
    }
  });
  if (count) log('info', 'library', `${count} official videos added`);
  return count;
}
