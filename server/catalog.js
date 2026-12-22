import { all, get, run, now, setting } from './db.js';

export function upsertTitle(t) {
  const cols = ['source', 'ext_id', 'type', 'name', 'original_name', 'overview', 'poster', 'backdrop', 'release_date', 'year', 'rating',
    'votes', 'popularity', 'language', 'countries', 'genres', 'cast_names', 'directors', 'age', 'certification', 'anime', 'detail', 'detail_at'];
  const present = cols.filter(c => t[c] !== undefined);
  const update = present.filter(c => !['source', 'ext_id', 'type'].includes(c)).map(c => `${c}=excluded.${c}`).join(',');
  const row = get(`INSERT INTO titles(${present.join(',')},added) VALUES(${present.map(() => '?').join(',')},?)
    ON CONFLICT(source,type,ext_id) DO UPDATE SET ${update} RETURNING id`, ...present.map(c => t[c]), now());
  index(row.id);
  return row.id;
}

export function index(id) {
  const t = get('SELECT name,original_name,cast_names,directors FROM titles WHERE id=?', id);
  run('DELETE FROM titles_fts WHERE rowid=?', id);
  if (t) run('INSERT INTO titles_fts(rowid,name,original_name,cast_names,directors) VALUES(?,?,?,?,?)', id, t.name, t.original_name || '', t.cast_names || '', t.directors || '');
}

export function card(t) {
  return { id: t.id, type: t.type, name: t.name, poster: t.poster, backdrop: t.backdrop, year: t.year, rating: t.rating,
    overview: t.overview, age: t.age, certification: t.certification, anime: !!t.anime, playable: !!(t.playable ?? get(`SELECT 1 n FROM titles t WHERE t.id=? AND ${PLAYABLE}`, t.id)), genres: JSON.parse(t.genres || '[]') };
}

// Every read of the catalogue goes through this, so a kids profile can never see unrated or too-old titles.
export function visibility(profile, alias = 't') {
  let sql = `${alias}.hidden=0`;
  const params = [];
  if (profile && (profile.kids || profile.max_age < 99)) {
    sql += ` AND ${alias}.age IS NOT NULL AND ${alias}.age<=?`;
    params.push(profile.max_age);
  }
  return { sql, params };
}

const SORTS = { popularity: 't.popularity DESC', rating: '(t.rating * MIN(t.popularity,100)) DESC', votes: 't.votes DESC',
  newest: 't.release_date DESC', oldest: 't.release_date ASC', added: 't.added DESC', name: 't.name COLLATE NOCASE' };

const PLAYABLE = `EXISTS(SELECT 1 FROM sources s WHERE s.title_id=t.id AND s.active=1 AND s.status!='broken')`;
const likeArg = s => `%${String(s).replace(/[\\%_]/g, '\\$&')}%`;

export function search(q, profile, limit = 40, offset = 0) {
  const vis = visibility(profile);
  const where = [vis.sql], params = [...vis.params];
  const add = (sql, ...p) => { where.push(sql); params.push(...p); };
  const region = setting('region');
  const orderParams = [];
  let from = 'titles t', order = SORTS[q.sort] || SORTS.popularity;

  const terms = String(q.q || '').match(/[\p{L}\p{N}]+/gu);
  if (q.q && !terms) return [];
  if (terms) {
    from = 'titles_fts f JOIN titles t ON t.id=f.rowid';
    add('titles_fts MATCH ?', terms.map(w => `"${w}"*`).join(' '));
    if (!q.sort) { order = 'playable DESC, (t.name=? COLLATE NOCASE) DESC, bm25(titles_fts,10,6,2,2) - t.popularity/20'; orderParams.push(String(q.q).trim()); }
  }
  if (q.type === 'movie' || q.type === 'tv') add('t.type=?', q.type);
  if (q.poster === '1') add('t.poster IS NOT NULL');
  if (q.anime === '1') add('t.anime=1');
  if (q.genre) add(`t.genres LIKE ? ESCAPE '\\'`, likeArg(q.genre));
  if (q.actor) add(`t.cast_names LIKE ? ESCAPE '\\'`, likeArg(q.actor));
  if (q.director) add(`t.directors LIKE ? ESCAPE '\\'`, likeArg(q.director));
  if (q.country) add(`t.countries LIKE ? ESCAPE '\\'`, likeArg(String(q.country).toUpperCase()));
  if (q.language) add('t.language=?', String(q.language));
  if (+q.yearFrom) add('t.year>=?', +q.yearFrom);
  if (+q.yearTo) add('t.year<=?', +q.yearTo);
  if (+q.minRating) add('t.rating>=?', +q.minRating);
  if (+q.minVotes) add('t.votes>=?', +q.minVotes);
  if (q.sort === 'newest') add(`t.release_date IS NOT NULL AND t.release_date<=date('now')`);
  if (q.playable === '1') {
    // Start from the few thousand playable titles instead of walking through the whole catalogue.
    if (terms) add(PLAYABLE);
    else from = `(SELECT DISTINCT title_id FROM sources WHERE active=1 AND status!='broken') pl CROSS JOIN titles t ON t.id=pl.title_id`;
  }
  const offered = kinds => `EXISTS(SELECT 1 FROM availability a JOIN providers p ON p.id=a.provider_id
    WHERE a.title_id=t.id AND p.enabled=1 AND a.region=? ${kinds})`;
  if (q.free === '1') add(`(${PLAYABLE} OR ${offered(`AND a.kind IN ('free','ads')`)})`, region);
  if (q.available === '1') add(`(${PLAYABLE} OR ${offered(`AND a.kind!='page'`)})`, region);
  if (q.service) add(offered('AND p.name=?'), region, String(q.service));
  if (+q.provider) add(offered('AND a.provider_id=?'), region, +q.provider);

  return all(`SELECT t.*, ${PLAYABLE} playable FROM ${from} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, ...orderParams, Math.min(+limit || 40, 100), Math.max(+offset || 0, 0)).map(card);
}

export function continueWatching(profile) {
  const vis = visibility(profile);
  return all(`SELECT t.*, p.season, p.episode, p.position, p.duration FROM progress p JOIN titles t ON t.id=p.title_id
    WHERE p.profile_id=? AND p.position>30 AND p.position<p.duration*0.95 AND ${vis.sql}
    AND p.updated=(SELECT MAX(updated) FROM progress x WHERE x.profile_id=p.profile_id AND x.title_id=p.title_id)
    ORDER BY p.updated DESC LIMIT 20`, profile.id, ...vis.params)
    .map(r => ({ ...card(r), season: r.season, episode: r.episode, percent: Math.round(r.position / r.duration * 100) }));
}

export function listOf(profile, list) {
  const vis = visibility(profile);
  return all(`SELECT t.* FROM lists l JOIN titles t ON t.id=l.title_id WHERE l.profile_id=? AND l.list=? AND ${vis.sql} ORDER BY l.added DESC`,
    profile.id, list, ...vis.params).map(card);
}

// Score unseen titles by how often their genres appear in what this profile watched or saved.
export function recommendations(profile) {
  const seen = all(`SELECT t.id,t.genres FROM titles t WHERE t.id IN
    (SELECT title_id FROM progress WHERE profile_id=?1 UNION SELECT title_id FROM lists WHERE profile_id=?1)`, profile.id);
  if (!seen.length) return [];
  const weight = {};
  for (const s of seen) for (const g of JSON.parse(s.genres || '[]')) weight[g] = (weight[g] || 0) + 1;
  const skip = new Set(seen.map(s => s.id));
  const vis = visibility(profile);
  return all(`SELECT t.*, 1 playable FROM (SELECT DISTINCT title_id FROM sources WHERE active=1 AND status!='broken') pl CROSS JOIN titles t ON t.id=pl.title_id WHERE ${vis.sql} ORDER BY t.popularity DESC LIMIT 1500`, ...vis.params)
    .filter(t => !skip.has(t.id))
    .map(t => ({ t, score: JSON.parse(t.genres || '[]').reduce((n, g) => n + (weight[g] || 0), 0) + (t.rating || 0) / 10 }))
    .filter(x => x.score >= 1).sort((a, b) => b.score - a.score).slice(0, 20).map(x => card(x.t));
}

// Shared rows are the same for everyone with the same age limit, so they are computed once every few minutes.
const pages = new Map();
export const clearPages = () => pages.clear();

function sharedPage(name, profile) {
  const key = `${name}|${profile.kids || profile.max_age < 99 ? profile.max_age : 'all'}`;
  const hit = pages.get(key);
  if (hit && hit.until > now()) return hit;
  const rows = [];
  for (const r of all('SELECT * FROM rows WHERE page=? AND enabled=1 ORDER BY position,id', name)) {
    const query = JSON.parse(r.query);
    const items = search({ poster: '1', ...query }, profile, 24); // rows show pictures; "See all" lists everything
    if (items.length) rows.push({ title: r.title, query, items });
  }
  const base = name === 'movie' ? { type: 'movie', playable: '1' } : name === 'tv' ? { type: 'tv', playable: '1' } : name === 'anime' ? { anime: '1', playable: '1' } : name === 'home' ? { playable: '1' } : {};
  const candidates = search({ ...base, poster: '1' }, profile, 100).filter(t => t.backdrop);
  const pinned = candidates.filter(t => get('SELECT featured FROM titles WHERE id=?', t.id).featured);
  const top10 = ['anime', 'more'].includes(name) ? [] : search({ ...base, poster: '1' }, profile, 10);
  const page = { rows, pool: pinned.length ? pinned : candidates.slice(0, 10), top10: top10.length === 10 ? top10 : [], until: now() + 30 * 60e3 };
  if (rows.length) pages.set(key, page);
  return page;
}

export function page(name, profile) {
  const { rows, pool, top10 } = sharedPage(name, profile);
  const personal = name === 'home' ? [{ title: 'Continue Watching', items: continueWatching(profile) }, { title: 'Recommended for You', items: recommendations(profile) }].filter(r => r.items.length) : [];
  const start = Math.floor(Math.random() * pool.length);
  return { heroes: [...pool.slice(start), ...pool.slice(0, start)].slice(0, 6), top10, rows: [...personal, ...rows] };
}
