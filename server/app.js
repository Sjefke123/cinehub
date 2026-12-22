import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { log, get } from './db.js';
import { routes } from './routes.js';
import './admin.js';
import './extra.js';
import { clearPages } from './catalog.js';
import { session } from './auth.js';
import { IMG } from './tmdb.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

// Images and video come from TMDB, the Internet Archive and admin-approved https hosts; scripts only from ourselves and YouTube.
const csp = () => ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: https: ${process.env.TMDB_IMG ? new URL(IMG()).origin : ''}`,
  `media-src 'self' blob: https:${process.env.ALLOW_LOCAL_SOURCES ? ' http:' : ''}`,
  `connect-src 'self' https:${process.env.ALLOW_LOCAL_SOURCES ? ' http:' : ''}`,
  "frame-src https://www.youtube-nocookie.com", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"].join('; ');

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 300_000) throw Object.assign(new Error('Request is too large'), { status: 413 });
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const b = JSON.parse(Buffer.concat(chunks));
    if (b && typeof b === 'object') return b;
  } catch { /* handled below */ }
  throw Object.assign(new Error('Invalid JSON'), { status: 400 });
}

function send(req, res, status, data) {
  let body = Buffer.from(JSON.stringify(data ?? null));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { body = gzipSync(body); headers['Content-Encoding'] = 'gzip'; }
  res.writeHead(status, headers).end(body);
}

async function api(req, res, url) {
  // Cross-site pages cannot set this header without a CORS preflight, which we never approve.
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'app') return send(req, res, 403, { error: 'Invalid request' });
  for (const r of routes) {
    const m = req.method === r.method && url.pathname.match(r.re);
    if (!m) continue;
    const s = session(req);
    if (r.access !== 'open' && !s) return send(req, res, 401, { error: 'Sign in first' });
    if (r.access === 'admin' && (s.user.role !== 'admin' || s.profile?.kids)) return send(req, res, 403, { error: 'Administrators only' });
    if (r.access === 'profile' && !s.profile) return send(req, res, 409, { error: 'Choose a profile first' });
    const forwarded = process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').pop().trim();
    const out = await r.handler({ req, res, s, url, ip: forwarded || req.socket.remoteAddress,
      params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])),
      query: Object.fromEntries(url.searchParams), body: ['POST', 'PUT', 'DELETE'].includes(req.method) && !r.raw ? await readBody(req) : {} });
    if (r.access === 'admin' && req.method !== 'GET') clearPages();
    if (!res.headersSent && !res.writableEnded) send(req, res, 200, out);
    return;
  }
  send(req, res, 404, { error: 'Not found' });
}

function statics(req, res, url) {
  let path = normalize(join(PUBLIC, decodeURIComponent(url.pathname)));
  if (path !== PUBLIC && !path.startsWith(PUBLIC + sep)) return res.writeHead(403).end();
  let stat;
  try { stat = statSync(path); if (stat.isDirectory()) { path = join(path, 'index.html'); stat = statSync(path); } }
  catch { return res.writeHead(404).end('Not found'); }
  const etag = `"${stat.size}-${stat.mtimeMs | 0}"`;
  if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Content-Length': stat.size, ETag: etag, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
}

export const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', csp());
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    const url = new URL(req.url, 'http://local');
    if (url.pathname === '/healthz') return send(req, res, 200, { ok: !!get('SELECT 1') });
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else statics(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (!e.status) log('error', 'server', `${req.method} ${req.url.split('?')[0]}: ${e.stack || e.message}`);
    if (res.headersSent) return res.destroy();
    send(req, res, status, { error: e.status ? e.message : 'Something went wrong' });
  }
});
