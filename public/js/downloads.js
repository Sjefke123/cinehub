// Offline library. Videos are stored per account in IndexedDB in 4 MB chunks so a download can be resumed.
import { api } from './ui.js';

const CHUNK = 4 * 1024 * 1024;
let dbPromise;
const open = () => dbPromise ||= new Promise((ok, bad) => {
  const r = indexedDB.open('offline', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('items', { keyPath: 'key' }); r.result.createObjectStore('chunks'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
});
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((ok, bad) => {
    const t = db.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req?.result); t.onerror = t.onabort = () => bad(t.error);
  });
}

export const active = new Map(); // key -> AbortController
export const listeners = new Set();
const emit = () => listeners.forEach(f => f());
export const settings = {
  get deleteWatched() { return localStorage.getItem('dl.deleteWatched') === '1'; }, set deleteWatched(v) { localStorage.setItem('dl.deleteWatched', v ? '1' : '0'); },
  get nextEpisode() { return localStorage.getItem('dl.next') === '1'; }, set nextEpisode(v) { localStorage.setItem('dl.next', v ? '1' : '0'); }
};
// Open archives allow reading their files directly, which spares our own server.
export const openHost = url => /^https:\/\/(upload\.wikimedia\.org|archive\.org)\//.test(url);
export const owner = () => localStorage.getItem('owner') || '';
export const keyFor = source => `${owner()}:${source.id}`;
export const list = async () => (await tx('items', 'readonly', s => s.getAll())).filter(i => i.key.startsWith(`${owner()}:`));
export const item = key => tx('items', 'readonly', s => s.get(key));
const put = v => tx('items', 'readwrite', s => s.put(v));
const range = key => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);

export async function remove(key) {
  active.get(key)?.abort();
  await tx('items', 'readwrite', s => s.delete(key));
  await tx('chunks', 'readwrite', s => s.delete(range(key)));
  emit();
}

export const waiting = new Set(); // downloads pausing before another attempt

// Fetches the rest of a file and saves it piece by piece.
async function transfer(key, meta, source, abort, failures) {
  const quiet = new AbortController(), stop = () => quiet.abort();
  abort.signal.addEventListener('abort', stop);
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(stop, 45000); }; // no data for 45 seconds: try again
  alive();
  try {
    const options = { headers: meta.received ? { range: `bytes=${meta.received}-` } : {}, signal: quiet.signal };
    // Straight from an open archive; our own server only helps out when that keeps failing.
    const direct = openHost(source.url) && failures % 3 !== 2;
    const res = await fetch(direct ? source.url : `/api/download/${source.id}`, direct ? { ...options, credentials: 'omit' } : options);
    if (res.status === 416 && meta.received) { await tx('chunks', 'readwrite', s => s.delete(range(key))); meta.received = 0; meta.chunks = 0; throw new Error('Start over'); }
    if (!res.ok) {
      const message = direct ? null : (await res.json().catch(() => null))?.error;
      throw Object.assign(new Error(message || `Error ${res.status}`), { wait: Math.min(+res.headers.get('retry-after') || 0, 120), fatal: !openHost(source.url) && [401, 403, 404].includes(res.status) });
    }
    if (meta.received && res.status !== 206) { // server ignored the range: start over
      await tx('chunks', 'readwrite', s => s.delete(range(key)));
      meta.received = 0; meta.chunks = 0;
    }
    const length = res.headers.has('content-encoding') ? 0 : +res.headers.get('content-length') || 0, total = length ? meta.received + length : 0;
    if (total) meta.size = total;
    meta.type = res.headers.get('content-type') || 'video/mp4';
    if (meta.size && navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      if (meta.size - meta.received > quota - usage) throw Object.assign(new Error('Not enough free storage. Choose a smaller quality.'), { fatal: true });
    }
    emit();
    const reader = res.body.getReader();
    let parts = [], pending = 0;
    const flush = async () => {
      if (!pending) return;
      const blob = new Blob(parts);
      await tx('chunks', 'readwrite', s => s.put(blob, [key, meta.chunks]));
      meta.chunks++; meta.received += pending; parts = []; pending = 0;
      await put(meta); emit();
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        parts.push(value); pending += value.length;
        if (pending >= CHUNK) await flush();
      }
    } finally { await flush(); }
    if (total && meta.received < total) throw new Error('Connection lost');
  } finally { clearTimeout(timer); abort.signal.removeEventListener('abort', stop); }
}

// Keeps the screen on while downloading; phones stop web apps soon after the screen goes dark.
let lock = null;
async function stayAwake() {
  try {
    if (active.size && !lock && document.visibilityState === 'visible') { lock = await navigator.wakeLock?.request('screen') || null; lock?.addEventListener('release', () => { lock = null; }); }
    else if (!active.size && lock) await lock.release();
  } catch { lock = null; }
}
document.addEventListener('visibilitychange', stayAwake);

// Hands the file to the browser's own download manager, which goes on in the background.
export const fileLink = s => /^https:\/\/upload\.wikimedia\.org\//.test(s.url) ? `${s.url}?download` : `/api/download/${s.id}`;

export async function download(title, source) {
  const key = keyFor(source);
  if (active.has(key)) return;
  let meta = await item(key) || { key, titleId: title.id, sourceId: source.id, name: title.name, poster: title.poster, season: source.season,
    episode: source.episode, quality: source.quality, size: source.size || 0, received: 0, chunks: 0, done: false, age: title.age, subtitles: [] };
  if (meta.done) return;
  meta.paused = false;
  const abort = new AbortController();
  active.set(key, abort);
  stayAwake();
  try {
    navigator.storage?.persist?.();
    await put(meta); emit();
    for (const t of source.subtitles) {
      if (meta.subtitles.some(x => x.label === t.label)) continue;
      const r = await fetch(t.src, { signal: abort.signal });
      if (r.ok) meta.subtitles.push({ lang: t.lang, label: t.label, text: await r.text() });
    }
    // Mobile connections drop and free archives are sometimes busy: wait, then carry on from the last saved piece.
    for (let failures = 0; ;) {
      const before = meta.received;
      try { await transfer(key, meta, source, abort, failures); break; }
      catch (e) {
        if (abort.signal.aborted || e.fatal) throw e;
        failures = meta.received > before ? 1 : failures + 1;
        if (failures > 6) throw new Error('The source is busy or your connection is unstable. The download continues when you tap Resume.');
        waiting.add(key); emit();
        await new Promise((ok, bad) => { const stop = () => { clearTimeout(t); bad(new DOMException('Paused', 'AbortError')); }; const t = setTimeout(() => { abort.signal.removeEventListener('abort', stop); ok(); }, Math.max(e.wait || 0, [2, 5, 10, 20, 30, 60][failures - 1]) * 1000); abort.signal.addEventListener('abort', stop, { once: true }); }).finally(() => waiting.delete(key));
      }
    }
    meta.done = true; meta.size = meta.received;
    await put(meta);
  } finally { active.delete(key); emit(); stayAwake(); }
}

export async function pause(key) {
  const meta = await item(key);
  if (meta) await put({ ...meta, paused: true });
  active.get(key)?.abort();
  emit();
}

// Interrupted downloads continue by themselves when the app opens or the connection returns.
export async function resumeAll() {
  for (const i of await list()) {
    if (i.done || i.paused || active.has(i.key)) continue;
    const t = await api(`/titles/${i.titleId}`).catch(() => null);
    const source = t?.sources.find(s => s.id === i.sourceId && s.downloadable);
    if (source) download(t, source).catch(() => {});
  }
}

export async function blobFor(key) {
  const meta = await item(key);
  const chunks = await tx('chunks', 'readonly', s => s.getAll(range(key)));
  return new Blob(chunks, { type: meta.type });
}

// Called when an episode or film has been watched to the end.
export async function watched(title, source) {
  const key = keyFor(source);
  if (settings.nextEpisode && await item(key)) {
    const next = title.sources?.find(s => s.downloadable && s.quality === source.quality && (s.season > source.season || (s.season === source.season && s.episode > source.episode)));
    if (next) download(title, next).catch(() => {});
  }
  if (settings.deleteWatched && await item(key)) await remove(key);
}
export { api };
