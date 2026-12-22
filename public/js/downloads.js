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

export async function download(title, source) {
  const key = keyFor(source);
  if (active.has(key)) return;
  let meta = await item(key) || { key, titleId: title.id, sourceId: source.id, name: title.name, poster: title.poster, season: source.season,
    episode: source.episode, quality: source.quality, size: source.size || 0, received: 0, chunks: 0, done: false, age: title.age, subtitles: [] };
  if (meta.done) return;
  meta.paused = false;
  const abort = new AbortController();
  active.set(key, abort);
  try {
    navigator.storage?.persist?.();
    await put(meta); emit();
    for (const t of source.subtitles) {
      if (meta.subtitles.some(x => x.label === t.label)) continue;
      const r = await fetch(t.src, { signal: abort.signal });
      if (r.ok) meta.subtitles.push({ lang: t.lang, label: t.label, text: await r.text() });
    }
    const options = { headers: meta.received ? { range: `bytes=${meta.received}-` } : {}, signal: abort.signal };
    let res = openHost(source.url) ? await fetch(source.url, { ...options, credentials: 'omit' }).catch(e => { if (abort.signal.aborted) throw e; }) : null;
    if (!res?.ok) res = await fetch(`/api/download/${source.id}`, options);
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `Error ${res.status}`);
    if (meta.received && res.status !== 206) { // server ignored the range: start over
      await tx('chunks', 'readwrite', s => s.delete(range(key)));
      meta.received = 0; meta.chunks = 0;
    }
    meta.size = meta.received + (+res.headers.get('content-length') || 0) || meta.size;
    meta.type = res.headers.get('content-type') || 'video/mp4';
    if (meta.size && navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      if (meta.size - meta.received > quota - usage) throw new Error('Not enough free storage');
    }
    const reader = res.body.getReader();
    let parts = [], pending = 0;
    const flush = async () => {
      if (!pending) return;
      const blob = new Blob(parts);
      await tx('chunks', 'readwrite', s => s.put(blob, [key, meta.chunks]));
      meta.chunks++; meta.received += pending; parts = []; pending = 0;
      await put(meta); emit();
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); pending += value.length;
      if (pending >= CHUNK) await flush();
    }
    await flush();
    if (meta.size && meta.received < meta.size) throw new Error('Download incomplete; try resuming');
    meta.done = true; meta.size = meta.received;
    await put(meta);
  } finally { active.delete(key); emit(); }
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
