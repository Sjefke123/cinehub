// Complete films that are free to watch and legal to stream, played inside the app.
// Two sources, both located through Wikidata:
//  - Wikimedia Commons, which only hosts files that are free in the country of origin and in the US.
//  - The Internet Archive, only for American films that Wikidata records as public domain.
import { get, run, now, log } from './db.js';
import { youtubeCheck, embeddable } from './external.js';
import { sparql, wikidataBatch, wikidataTitle, transaction, openState } from './open.js';

const COMMONS = () => process.env.COMMONS_API || 'https://commons.wikimedia.org/w/api.php';
export const ARCHIVE = () => process.env.ARCHIVE_BASE || 'https://archive.org';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HEADERS = { accept: 'application/json', 'user-agent': 'StreamingCatalog/1.0' };
export const FRAGMENT = /trailer|teaser|excerpt|\bclip\b|fragment|extrait|outtake|\bscene\b|making.of|gag.?reel|preview/i;
// film, short, silent, silent short, animated, animated short, animated feature, documentary, documentary short, feature, TV film, 3D, anime film, B movie, serial
const KINDS = ['Q11424', 'Q24862', 'Q226730', 'Q20667187', 'Q202866', 'Q17517379', 'Q29168811', 'Q93204', 'Q109649171', 'Q24869', 'Q506240', 'Q229390', 'Q20650540', 'Q223770', 'Q204370'].map(q => `wd:${q}`).join(' ');

export async function json(url, init = {}) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: HEADERS, ...init, signal: AbortSignal.timeout(40000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      await r.body?.cancel();
      throw new Error(`${new URL(url).host} returned status ${r.status}`);
    } catch (e) { if (i === 3) throw e; await sleep(process.env.TVMAZE_BASE ? 0 : 2500 * (i + 1)); }
  }
}

export async function pool(items, workers, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: workers }, async () => { while (queue.length) { try { await fn(queue.shift()); } catch (e) { openState.errors++; log('warn', 'free', e.message); } } }));
}

const id = uri => uri.split('/').pop();
const fileName = uri => decodeURIComponent(id(uri)).replace(/ /g, '_');
// A file much shorter than the film is a fragment, not the film.
const complete = (seconds, minutes) => seconds >= 60 && (!minutes || seconds >= minutes * 60 * 0.6);

async function find(where) {
  const films = new Map();
  for (const r of await sparql(`SELECT ?f ?v ?len WHERE { VALUES ?k {${KINDS}} ${where} ?f wdt:P31 ?k. OPTIONAL{?f wdt:P2047 ?len} }`)) {
    const f = films.get(id(r.f.value)) || { values: new Set(), minutes: 0 };
    f.values.add(r.v.value); f.minutes = Math.max(f.minutes, +(r.len?.value || 0));
    films.set(id(r.f.value), f);
  }
  return films;
}

export function commonsSources(info) {
  const plain = u => u.split('?')[0]; // Commons adds tracking parameters
  const seconds = +info.duration || 0, original = { url: plain(info.url), height: info.height, size: info.size };
  const ready = (info.derivatives || []).filter(d => /^video\/(webm|mp4)/.test(d.type || '') && !/\.m3u8/.test(d.src) && /^https:\/\/upload\.wikimedia\.org\//.test(d.src))
    .map(d => ({ url: plain(d.src), height: Math.min(+d.height || 0, info.height) || +d.height, size: d.bandwidth ? Math.round(d.bandwidth * seconds / 8) : null }));
  // Prefer the streaming versions; the original can be many gigabytes.
  const seen = new Set(), list = [];
  for (const s of [...ready.filter(d => d.url !== original.url), ...(/webm|mp4/.test(info.mime) && (!ready.length || info.size < 1.5e9) ? [original] : [])].sort((a, b) => b.height - a.height || (a.size || 0) - (b.size || 0))) {
    if (s.height > 1080 || s.height < 200 && list.length || seen.has(s.height)) continue;
    seen.add(s.height); list.push(s);
  }
  return list.slice(0, 3);
}

function addSource(titleId, s) {
  if (s.youtube) {
    if (!get('SELECT 1 FROM sources WHERE title_id=?', titleId)) run(`INSERT INTO sources(title_id,kind,url,label,license,active,status,checked) VALUES(?,'youtube',?,?,?,1,'ok',?)`, titleId, s.youtube, s.label, s.license, now());
    return;
  }
  if (get('SELECT 1 FROM sources WHERE url=?', s.url)) return;
  run(`INSERT INTO sources(title_id,kind,url,label,quality,audio,subtitles,license,downloadable,size,active,status,checked) VALUES(?,'mp4',?,?,?,NULL,?,?,1,?,1,'ok',?)`,
    titleId, s.url, s.label, s.height ? `${s.height}p` : 'original', JSON.stringify(s.subtitles || []), s.license, s.size || null, now());
}

export async function importFree() {
  openState.step = 'Finding free films';
  const videos = new Map(); // film -> sources
  const add = (film, list) => videos.set(film, [...(videos.get(film) || []), ...list]);

  const onCommons = await find('?f wdt:P10 ?v.');
  const files = new Map();
  for (const [film, f] of onCommons) for (const v of f.values) if (!FRAGMENT.test(fileName(v))) files.set(fileName(v), { film, minutes: f.minutes });
  const names = [...files.keys()], batches = [];
  for (let i = 0; i < names.length; i += 25) batches.push(names.slice(i, i + 25));
  let done = 0;
  await pool(batches, 2, async batch => {
    const d = await json(COMMONS(), { method: 'POST', body: new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'videoinfo', viprop: 'url|size|mime|derivatives|extmetadata',
      viextmetadatafilter: 'LicenseShortName', titles: batch.map(n => `File:${n}`).join('|') }) });
    for (const p of d?.query?.pages || []) {
      const info = p.videoinfo?.[0], f = files.get(p.title.slice(5).replace(/ /g, '_')), license = info?.extmetadata?.LicenseShortName?.value;
      if (!info || !f || !license || !complete(+info.duration || 0, f.minutes)) continue;
      add(f.film, commonsSources(info).map(s => ({ ...s, label: 'Wikimedia Commons', license: `${license} · ${info.descriptionurl}` })));
    }
    openState.step = `Checking free films (${++done}/${batches.length})`;
  });

  const onArchive = await find('?f wdt:P724 ?v; wdt:P6216 wd:Q19652; wdt:P495 wd:Q30.');
  done = 0;
  await pool([...onArchive].filter(([film]) => !videos.get(film)?.length), 6, async ([film, f]) => {
    for (const item of [...f.values].slice(0, 2)) {
      if (!/^[\w.\-]+$/.test(item) || FRAGMENT.test(item)) continue;
      const d = await json(`${ARCHIVE()}/metadata/${item}`);
      if (!d?.metadata || d.is_dark || d.metadata['access-restricted-item'] || d.metadata.mediatype !== 'movies') continue;
      const url = x => `${ARCHIVE()}/download/${item}/${x.name.split('/').map(encodeURIComponent).join('/')}`;
      const length = x => String(x.length || 0).split(':').reduce((n, p) => n * 60 + +p, 0);
      const best = (d.files || []).filter(x => /\.mp4$/i.test(x.name) && !x.private && !FRAGMENT.test(x.name) && complete(length(x), f.minutes) && +x.size < 3e9).sort((a, b) => length(b) - length(a) || (+b.height || 0) - (+a.height || 0));
      if (!best.length) continue;
      const seen = new Set();
      const list = best.filter(x => Math.abs(length(x) - length(best[0])) < 30 && !seen.has(+x.height) && seen.add(+x.height)).slice(0, 2);
      const subtitles = d.files.filter(x => /\.(vtt|srt)$/i.test(x.name) && !/asr/i.test(x.name)).slice(0, 5).map(x => ({ lang: x.name.match(/[._-]([a-z]{2,3})\.\w+$/i)?.[1]?.toLowerCase() || 'en', label: x.name.match(/[._-]([a-z]{2,3})\.\w+$/i)?.[1]?.toUpperCase() || 'Subtitles', url: url(x) }));
      add(film, list.map(x => ({ url: url(x), height: +x.height || 0, size: +x.size || null, subtitles, label: 'Internet Archive', license: `Public domain in the US · https://archive.org/details/${item}` })));
      break;
    }
    if (++done % 50 === 0) openState.step = `Checking the Internet Archive (${done}/${onArchive.size})`;
  });

  await onYoutube(videos).catch(e => { openState.errors++; log('error', 'free', e.message); });
  return addFilms(videos);
}

// American public domain films with a complete video on YouTube, shown in YouTube's own player.
async function onYoutube(videos) {
  const found = await find('?f wdt:P1651 ?v; wdt:P6216 wd:Q19652; wdt:P495 wd:Q30.');
  await pool([...found].filter(([film]) => !videos.get(film)?.length), 4, async ([film, f]) => {
    for (const v of [...f.values].slice(0, 3)) {
      const video = await youtubeCheck(v);
      if (!video || FRAGMENT.test(video.title) || !await embeddable(v)) continue;
      videos.set(film, [{ youtube: v, label: 'YouTube', license: `Public domain film · https://www.youtube.com/watch?v=${v}` }]);
      break;
    }
  });
}

async function addFilms(videos) {
  const films = [...videos].filter(([, s]) => s.length), sets = [];
  for (let i = 0; i < films.length; i += 150) sets.push(films.slice(i, i + 150));
  let count = 0, done = 0;
  await pool(sets, 3, async set => {
    // Only modern films in high definition: no old or blurry footage.
    const list = (await wikidataBatch(set.map(x => x[0]))).filter(f => f.links >= 1 && (f.date || []).some(d => +d.v.slice(0, 4) >= 2000) && !(f.date || []).some(d => +d.v.slice(0, 4) < 2000) && videos.get(f.id).some(s => s.youtube || s.height >= 720));
    transaction(() => { for (const f of list) {
      const titleId = wikidataTitle(f);
      if (!titleId) continue;
      for (const s of videos.get(f.id)) addSource(titleId, s);
      // Without a poster, use a still from the film itself.
      const still = videos.get(f.id).map(s => s.url?.match(/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/(?:transcoded\/)?(\w\/\w\w)\/([^/]+)/)).find(Boolean);
      if (still) { const picture = w => `https://upload.wikimedia.org/wikipedia/commons/thumb/${still[1]}/${still[2]}/${w}px--${still[2]}.jpg`;
        run('UPDATE titles SET poster=COALESCE(poster,?), backdrop=COALESCE(backdrop,?) WHERE id=?', picture(500), picture(1280), titleId); }
      const yt = videos.get(f.id)[0].youtube;
      if (yt) run('UPDATE titles SET poster=COALESCE(poster,?), backdrop=COALESCE(backdrop,?) WHERE id=?', `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, titleId);
      count++; openState.titles++;
    } });
    openState.step = `Adding free films (${++done}/${sets.length})`;
  });
  log('info', 'free', `${count} free films available in the app`);
  return count;
}
