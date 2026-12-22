// Health checks, subtitle conversion and the download proxy for openly licensed sources.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { get, all, run, now, log } from './db.js';
import { existsSync } from 'node:fs';
import { isUpload, pathOf } from './uploads.js';
import { youtubeCheck, embeddable } from './external.js';
import { fail } from './auth.js';

const privateIp = ip => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)
  || /^(::1?$|f[cd]|fe[89ab]|::ffff:)/i.test(ip);

// Server-side fetch of an admin-supplied URL, refusing internal addresses on every redirect hop.
export async function safeFetch(url, init = {}) {
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(url);
    const local = process.env.ALLOW_LOCAL_SOURCES === '1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw fail(400, 'Only https sources are allowed');
    if (!local) {
      const host = u.hostname.replace(/^\[|\]$/g, '');
      // Behind an outbound proxy there may be no local DNS; the proxy then resolves the public name.
      const proxied = process.env.NODE_USE_ENV_PROXY === '1' && host.includes('.');
      const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(e => { if (proxied) return []; throw e; });
      if (addresses.some(a => privateIp(a.address))) throw fail(400, 'Internal address not allowed');
    }
    const res = await fetch(u, { ...init, redirect: 'manual' });
    if (res.status < 300 || res.status > 399) return res;
    await res.body?.cancel();
    url = new URL(res.headers.get('location'), u).toString();
  }
  throw fail(502, 'Too many redirects');
}

export async function checkSource(s) {
  let status = 'broken', reason = '';
  try {
    if (isUpload(s.url)) { if (s.status === 'processing') return s.status; status = existsSync(pathOf(s.url)) ? 'ok' : 'broken'; }
    else if (s.kind === 'youtube') status = (await youtubeCheck(s.url)) && (await embeddable(s.url)) ? 'ok' : 'broken';
    else {
      const res = await safeFetch(s.url, { headers: { range: 'bytes=0-1023' }, signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const type = res.headers.get('content-type') || '';
        status = /text\/html/.test(type) ? 'broken' : 'ok';
        const size = +(res.headers.get('content-range')?.split('/')[1] || 0);
        if (size && s.kind === 'mp4') run('UPDATE sources SET size=? WHERE id=?', size, s.id);
      } else if (res.status === 429 || res.status === 503) status = s.status || 'unchecked'; // busy is not broken
      else reason = `status ${res.status}`;
      await res.body?.cancel();
    }
  } catch (e) { reason = e.message; if (s.kind === 'youtube') status = s.status; } // YouTube being busy says nothing about the video
  run('UPDATE sources SET status=?, checked=? WHERE id=?', status, now(), s.id);
  if (status === 'broken') log('warn', 'links', `Source ${s.id} does not work: ${reason || 'not playable'} (${s.url})`);
  return status;
}

export async function checkAll() {
  // The sources checked longest ago first; with thousands of films a run covers a part of them.
  const list = all('SELECT * FROM sources WHERE active=1 ORDER BY COALESCE(checked,0) LIMIT 150');
  let broken = 0;
  for (const s of list) if (await checkSource(s) === 'broken') broken++;
  return { checked: list.length, broken };
}

export const toVtt = text => text.startsWith('WEBVTT') || text.startsWith('\uFEFFWEBVTT') ? text
  : 'WEBVTT\n\n' + text.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2');

export async function proxy(req, res, url, filename) {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const headers = req.headers.range ? { range: req.headers.range } : {};
  const upstream = await safeFetch(url, { headers, signal: abort.signal });
  if (!upstream.ok) { await upstream.body?.cancel(); throw fail(502, `Bron returned status ${upstream.status}`); }
  res.statusCode = upstream.status;
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    if (upstream.headers.has(h)) res.setHeader(h, upstream.headers.get(h));
  }
  if (filename) res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await pipeline(Readable.fromWeb(upstream.body), res).catch(e => { if (!abort.signal.aborted) throw e; });
}
