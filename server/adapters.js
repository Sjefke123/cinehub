// One entry per outside source. Each knows how it signs in, how fast it may be called, how to test it and what it added.
import { all, get, run, now, log, setting } from './db.js';
import { importChannels, importTrailers, importStudioTrailers } from './channels.js';
import { openSync, openState, STREAMING } from './open.js';
import * as tmdb from './tmdb.js';
import { fail } from './auth.js';
import { clearPages } from './catalog.js';

const env = process.env, playing = where => `SELECT COUNT(DISTINCT s.title_id) n FROM sources s JOIN titles t ON t.id=s.title_id WHERE s.active=1 AND s.status!='broken' AND ${where}`;
const titles = source => `SELECT COUNT(*) n FROM titles WHERE source='${source}'`;
const YT = () => env.YOUTUBE_BASE || 'https://www.youtube.com';
const free = async () => { await openSync(); };
export const ADAPTERS = [
  { id: 'tmdb', name: 'TMDB', role: 'metadata', auth: 'API token', ready: tmdb.configured, limit: '40 calls per 10 seconds', test: () => null, sync: tmdb.sync, count: titles('tmdb') },
  { id: 'wikidata', name: 'Wikidata', role: 'metadata', auth: 'none', limit: 'one query at a time', test: () => `${env.WIKIDATA_URL || 'https://query.wikidata.org/sparql'}?format=json&query=${encodeURIComponent('ASK{wd:Q1 ?p ?o}')}`, sync: free, count: `SELECT COUNT(*) n FROM titles WHERE detail LIKE '%"name":"Wikidata%'` },
  { id: 'tvmaze', name: 'TVmaze', role: 'metadata', auth: 'none', limit: '20 calls per 10 seconds', test: () => `${env.TVMAZE_BASE || 'https://api.tvmaze.com'}/shows/1`, sync: free, count: titles('tvmaze') },
  { id: 'jikan', name: 'Jikan (anime season)', role: 'metadata', auth: 'none', limit: 'answers are kept for 6 hours', test: () => `${env.JIKAN_BASE || 'https://api.jikan.moe/v4'}/seasons/now?limit=1`, count: null },
  { id: 'channels', name: 'Official YouTube channels', role: 'video', auth: 'none', limit: 'public feeds, once a day', test: () => `${YT()}/feeds/videos.xml?playlist_id=UULFsooa4yRKGN_zEE8iknghZA`, sync: importChannels, count: playing(`t.source='youtube'`) },
  { id: 'trailers', name: 'Official trailers', role: 'video', auth: 'none', limit: 'public feeds, once a day', test: () => `${YT()}/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=aqz-KE-bpKQ')}`, sync: async () => { await importStudioTrailers(); await importTrailers(); }, count: `SELECT COUNT(*) n FROM titles WHERE json_extract(detail,'$.trailer') IS NOT NULL` },
  { id: 'commons', name: 'Wikimedia Commons', role: 'video', auth: 'none', limit: 'waits and retries when busy', test: () => `${env.COMMONS_API || 'https://commons.wikimedia.org/w/api.php'}?action=query&meta=siteinfo&format=json`, sync: free, count: playing(`s.url LIKE '%upload.wikimedia.org%'`) },
  { id: 'archive', name: 'Internet Archive', role: 'video', auth: 'none', limit: 'waits and retries when busy', test: () => `${env.ARCHIVE_BASE || 'https://archive.org'}/metadata/__status__`, sync: free, count: playing(`s.url LIKE '%archive.org%'`) },
  { id: 'nasa', name: 'NASA', role: 'video', auth: 'none', limit: 'through its YouTube channel', test: () => `${YT()}/feeds/videos.xml?playlist_id=UULFLA_DiR1FfKNvjuUpBHmylQ`, sync: importChannels, count: `SELECT COUNT(*) n FROM sources WHERE label='YouTube · NASA'` },
  // Streaming services have no public way to play films elsewhere, so these only link to the service itself.
  ...STREAMING.map(([name, site, provider]) => ({ id: `link:${name}`, name, role: 'link', auth: 'account at the service', limit: 'links only', test: () => env.TEST_LINKS || site, provider, count: null }))
];
export const enabled = id => get('SELECT enabled FROM adapters WHERE id=?', id)?.enabled !== 0;
const state = id => { run('INSERT OR IGNORE INTO adapters(id) VALUES(?)', id); return get('SELECT * FROM adapters WHERE id=?', id); };
const find = id => ADAPTERS.find(a => a.id === id) || (() => { throw fail(404, 'Unknown provider'); })();
export const listAdapters = () => ADAPTERS.map(({ id, name, role, auth, limit, sync, count, provider, ready }) => {
  const s = state(id);
  const items = provider ? get('SELECT COUNT(DISTINCT a.title_id) n FROM availability a JOIN providers p ON p.id=a.provider_id WHERE p.name=?', provider).n : count ? get(count).n : null;
  return { id, name, role, auth, limit, region: setting('region'), enabled: !!s.enabled, health: ready && !ready() ? 'needs a key' : s.health, detail: s.detail, ms: s.ms, checked: s.checked, synced: s.synced, items, syncs: !!sync };
});
export function setEnabled(id, on) {
  const a = find(id); state(id);
  run('UPDATE adapters SET enabled=? WHERE id=?', on ? 1 : 0, id);
  if (a.provider) run('UPDATE providers SET enabled=? WHERE name=?', on ? 1 : 0, a.provider);
  // Videos of a switched-off source are hidden, not deleted.
  const where = { channels: `label LIKE 'YouTube · %' AND title_id IN (SELECT id FROM titles WHERE source='youtube')`, commons: `url LIKE '%upload.wikimedia.org%'`, archive: `url LIKE '%archive.org%'`, nasa: `label='YouTube · NASA'` }[id];
  if (where) run(`UPDATE sources SET active=? WHERE ${where}`, on ? 1 : 0);
  clearPages(); log('info', 'providers', `${a.name} switched ${on ? 'on' : 'off'}`);
}
export async function checkAdapter(id) {
  const a = find(id), start = now(); state(id);
  let health = 'ok', detail = '';
  try {
    if (a.ready && !a.ready()) [health, detail] = ['needs a key', 'Add the key under APIs and settings'];
    else if (id === 'tmdb') await tmdb.tmdb('/configuration');
    else {
      const r = await fetch(a.test(), { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'StreamingCatalog/1.0' } });
      await r.body?.cancel(); detail = `status ${r.status}`;
      // Many services refuse automated visits while the site works fine in a browser: that is not proof of a fault.
      if (!r.ok) health = a.role === 'link' && [401, 403, 405, 429].includes(r.status) ? 'refuses automatic checks' : 'problem';
    }
  } catch (e) { health = 'problem'; detail = e.cause?.code || e.message; }
  if (health === 'problem') log('warn', 'providers', `${a.name}: ${detail}`);
  run('UPDATE adapters SET health=?,detail=?,ms=?,checked=? WHERE id=?', health, detail, now() - start, now(), id);
  return { health, detail };
}
const busy = new Map();
export function syncAdapter(id) {
  const a = find(id);
  if (!a.sync) throw fail(400, 'This provider has nothing to synchronise');
  if (!enabled(id)) throw fail(400, 'Switch the provider on first');
  if (busy.has(a.sync) || (a.sync === free && openState.running)) throw fail(409, 'Already running');
  if (now() - (state(id).synced || 0) < 60e3) throw fail(429, 'Synchronised less than a minute ago');
  const job = Promise.resolve().then(a.sync).then(() => run('UPDATE adapters SET synced=? WHERE id=?', now(), id)).catch(e => log('error', 'providers', `${a.name}: ${e.message}`)).finally(() => { busy.delete(a.sync); clearPages(); });
  busy.set(a.sync, job);
  return job;
}
