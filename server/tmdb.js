import { get, run, all, now, setting, log } from './db.js';
import { upsertTitle } from './catalog.js';

const BASE = () => process.env.TMDB_BASE || 'https://api.themoviedb.org/3';
export const IMG = () => process.env.TMDB_IMG || 'https://image.tmdb.org/t/p';
export const configured = () => !!setting('tmdb_key');

export async function tmdb(path, params = {}, ttlHours = 6) {
  const key = setting('tmdb_key');
  if (!key) throw Object.assign(new Error('TMDB is not set up (Admin → APIs)'), { status: 503 });
  const url = new URL(BASE() + path);
  for (const [k, v] of Object.entries({ language: setting('language'), ...params })) url.searchParams.set(k, v);
  const cacheKey = url.toString();
  const hit = get('SELECT body FROM cache WHERE key=? AND expires>?', cacheKey, now());
  if (hit) return JSON.parse(hit.body);
  const headers = { accept: 'application/json' };
  // v4 read tokens are JWTs; v3 keys go in the query string.
  if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`; else url.searchParams.set('api_key', key);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (res.status === 429 && attempt < 4) { await new Promise(r => setTimeout(r, 1000 * (+res.headers.get('retry-after') || 2))); continue; }
    if (!res.ok) throw Object.assign(new Error(`TMDB returned status ${res.status} for ${path}`), { status: 502 });
    const body = await res.text();
    run('INSERT INTO cache(key,body,expires) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body,expires=excluded.expires',
      cacheKey, body, now() + ttlHours * 3600e3);
    return JSON.parse(body);
  }
}

let genreNames = null;
async function genres() {
  if (genreNames) return genreNames;
  const [m, t] = await Promise.all([tmdb('/genre/movie/list', {}, 168), tmdb('/genre/tv/list', {}, 168)]);
  genreNames = Object.fromEntries([...m.genres, ...t.genres].map(g => [g.id, g.name]));
  return genreNames;
}

const img = (size, path) => path ? `${IMG()}/${size}${path}` : null;

function basic(item, type, names) {
  const date = item.release_date || item.first_air_date || null;
  const ids = item.genre_ids || (item.genres || []).map(g => g.id);
  const out = {
    source: 'tmdb', ext_id: String(item.id), type, name: item.title || item.name, original_name: item.original_title || item.original_name,
    overview: item.overview || '', poster: img('w342', item.poster_path), backdrop: img('w1280', item.backdrop_path),
    release_date: date || null, year: date ? +date.slice(0, 4) : null, rating: item.vote_average || null, votes: item.vote_count || 0,
    popularity: item.popularity || 0, language: item.original_language,
    anime: ids.includes(16) && item.original_language === 'ja' ? 1 : 0
  };
  const g = ids.map(id => names[id]).filter(Boolean);
  if (g.length) out.genres = JSON.stringify(g);
  if (item.origin_country?.length) out.countries = item.origin_country.join(',');
  return out;
}

// Maps official certifications (Kijkwijzer first, then US) to a minimum age.
export function certificationAge(cert) {
  if (!cert) return null;
  const map = { AL: 0, G: 0, 'TV-Y': 0, 'TV-G': 0, 'TV-Y7': 7, PG: 9, 'TV-PG': 9, 'PG-13': 13, 'TV-14': 14, R: 17, 'NC-17': 18, 'TV-MA': 17 };
  if (cert in map) return map[cert];
  return /^\d{1,2}$/.test(cert) ? +cert : null;
}

function certificationOf(d, type, region) {
  for (const country of [region, 'US']) {
    if (type === 'movie') {
      const c = d.release_dates?.results?.find(r => r.iso_3166_1 === country)?.release_dates?.map(x => x.certification).find(Boolean);
      if (c) return c;
    } else {
      const c = d.content_ratings?.results?.find(r => r.iso_3166_1 === country)?.rating;
      if (c) return c;
    }
  }
  return null;
}

const KINDS = { flatrate: 'subscription', free: 'free', ads: 'ads', rent: 'rent', buy: 'buy' };

function saveAvailability(titleId, data) {
  const region = setting('region');
  const local = data?.results?.[region];
  run(`DELETE FROM availability WHERE title_id=? AND region=? AND kind!='page'`, titleId, region);
  for (const [from, kind] of Object.entries(KINDS)) {
    for (const p of local?.[from] || []) {
      run('INSERT INTO providers(name,logo) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET logo=excluded.logo', p.provider_name, img('w92', p.logo_path));
      const pid = get('SELECT id FROM providers WHERE name=?', p.provider_name).id;
      run('INSERT OR IGNORE INTO availability VALUES(?,?,?,?,?,?)', titleId, pid, kind, region, local.link || null, now());
    }
  }
}

export async function detail(type, extId) {
  const names = await genres();
  const d = await tmdb(`/${type}/${extId}`, {
    append_to_response: `credits,videos,images,recommendations,translations,watch/providers,${type === 'movie' ? 'release_dates' : 'content_ratings'}`,
    include_video_language: `${setting('language').slice(0, 2)},en,null`,
    include_image_language: 'null'
  }, 24);
  const region = setting('region');
  const cast = (d.credits?.cast || []).slice(0, 20).map(c => ({ name: c.name, character: c.character, photo: img('w185', c.profile_path) }));
  const directors = type === 'movie' ? (d.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name) : (d.created_by || []).map(c => c.name);
  const cert = certificationOf(d, type, region);
  const video = (d.videos?.results || []).filter(v => v.site === 'YouTube' && ['Trailer', 'Teaser'].includes(v.type))
    .sort((a, b) => (b.type === 'Trailer') - (a.type === 'Trailer') || b.official - a.official)[0];
  const row = basic(d, type, names);
  Object.assign(row, {
    countries: (d.production_countries?.map(c => c.iso_3166_1) || d.origin_country || []).join(','),
    cast_names: cast.map(c => c.name).join(', '), directors: directors.join(', '), certification: cert, age: certificationAge(cert),
    detail: JSON.stringify({
      cast, trailer: video?.key || null,
      photos: (d.images?.backdrops || []).slice(0, 16).map(i => ({ thumb: img('w300', i.file_path), full: img('w1280', i.file_path) })),
      tagline: d.tagline || null, status: d.status || null, budget: d.budget || null, revenue: d.revenue || null,
      studios: (d.production_companies || []).map(c => c.name), networks: (d.networks || []).map(n => n.name),
      writers: [...new Set((d.credits?.crew || []).filter(c => ['Screenplay', 'Writer', 'Story'].includes(c.job)).map(c => c.name))],
      music: (d.credits?.crew || []).filter(c => c.job === 'Original Music Composer').map(c => c.name), runtime: d.runtime || d.episode_run_time?.[0] || null,
      spoken: (d.spoken_languages || []).map(l => l.name || l.english_name),
      translations: (d.translations?.translations || []).map(t => t.iso_639_1),
      seasons: (d.seasons || []).filter(s => s.season_number > 0).map(s => ({ number: s.season_number, name: s.name, episodes: s.episode_count })),
      similar: (d.recommendations?.results || []).slice(0, 18).map(r => String(r.id))
    }),
    detail_at: now()
  });
  // Make similar titles available locally.
  for (const r of (d.recommendations?.results || []).slice(0, 18)) {
    if (!get('SELECT 1 FROM titles WHERE source=? AND type=? AND ext_id=?', 'tmdb', type, String(r.id))) upsertTitle(basic(r, type, names));
  }
  const id = upsertTitle(row);
  saveAvailability(id, d['watch/providers']);
  return id;
}

export async function season(extId, n) {
  const d = await tmdb(`/tv/${extId}/season/${n}`, {}, 24);
  return (d.episodes || []).map(e => ({ number: e.episode_number, name: e.name, overview: e.overview, still: img('w300', e.still_path), air_date: e.air_date, runtime: e.runtime }));
}

export async function remoteSearch(query) {
  const names = await genres();
  const d = await tmdb('/search/multi', { query, include_adult: 'false' }, 6);
  const ids = [];
  for (const item of d.results || []) {
    if (item.media_type === 'movie' || item.media_type === 'tv') ids.push(upsertTitle(basic(item, item.media_type, names)));
    // Searching a person returns their best-known work, with that name indexed so it is findable.
    if (item.media_type === 'person') for (const k of item.known_for || []) {
      const id = upsertTitle(basic(k, k.media_type, names));
      if (!get('SELECT detail_at FROM titles WHERE id=?', id).detail_at) await detail(k.media_type, k.id).catch(() => {});
      ids.push(id);
    }
  }
  return ids;
}

export const syncState = { running: false, done: 0, total: 0, errors: 0, finished: null };

export async function sync() {
  if (syncState.running) return;
  Object.assign(syncState, { running: true, done: 0, total: 0, errors: 0 });
  try {
    const names = await genres();
    const pages = Math.max(1, Math.min(+setting('sync_pages') || 5, 500));
    const region = setting('region');
    const lists = [
      ['movie', '/trending/movie/week', {}], ['tv', '/trending/tv/week', {}],
      ['movie', '/movie/popular', { region }], ['movie', '/movie/top_rated', {}], ['movie', '/movie/now_playing', { region }],
      ['tv', '/tv/popular', {}], ['tv', '/tv/top_rated', {}],
      ['movie', '/discover/movie', { with_keywords: '210024', sort_by: 'popularity.desc' }],
      ['tv', '/discover/tv', { with_keywords: '210024', sort_by: 'popularity.desc' }],
      ...['28', '12', '16', '35', '80', '99', '18', '10751', '14', '27', '9648', '10749', '878', '53'].map(g => ['movie', '/discover/movie', { with_genres: g, sort_by: 'popularity.desc' }]),
      ...['16', '35', '80', '99', '18', '10765', '10759'].map(g => ['tv', '/discover/tv', { with_genres: g, sort_by: 'popularity.desc' }]),
      ['movie', '/discover/movie', { 'primary_release_date.lte': '1989-12-31', sort_by: 'vote_count.desc' }],
      ['tv', '/discover/tv', { with_original_language: 'ko', sort_by: 'popularity.desc' }],
      ...['ko', 'ja'].map(l => ['movie', '/discover/movie', { with_original_language: l, sort_by: 'popularity.desc' }]),
      ['movie', '/discover/movie', { with_watch_monetization_types: 'free|ads', watch_region: region, sort_by: 'popularity.desc' }]
    ];
    const wanted = new Map();
    for (const [type, path, params] of lists) {
      for (let p = 1; p <= pages; p++) {
        try {
          const d = await tmdb(path, { ...params, page: p });
          for (const item of d.results || []) {
            upsertTitle(basic(item, type, names));
            wanted.set(`${type}:${item.id}`, [type, item.id]);
          }
          if (p >= d.total_pages) break;
        } catch (e) { syncState.errors++; log('error', 'sync', e.message); break; }
      }
    }
    const queue = [...wanted.values()].filter(([type, id]) =>
      !get('SELECT 1 FROM titles WHERE source=? AND type=? AND ext_id=? AND detail_at>?', 'tmdb', type, String(id), now() - 3 * 864e5));
    syncState.total = queue.length;
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let job; (job = queue.pop());) {
        try { await detail(...job); } catch (e) { syncState.errors++; log('error', 'sync', e.message); }
        syncState.done++;
      }
    }));
    // Once TMDB supplies a series, its keyless duplicate is no longer needed in listings.
    run(`UPDATE titles SET hidden=1 WHERE source='tvmaze' AND EXISTS(SELECT 1 FROM titles x WHERE x.source='tmdb' AND x.type='tv' AND x.name=titles.name AND x.year=titles.year AND x.detail_at IS NOT NULL)`);
    log('info', 'sync', `Sync finished: ${wanted.size} titles, ${syncState.errors} errors`);
  } catch (e) {
    syncState.errors++; log('error', 'sync', e.message);
  } finally { syncState.running = false; syncState.finished = now(); run('DELETE FROM cache WHERE expires<?', now()); }
}
