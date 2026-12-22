// Starts mocks and the app on random ports with a throwaway data directory.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMocks, mail } from './mocks.js';

export async function setup() {
  const mocks = await startMocks();
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(join(tmpdir(), 'cinehub-')), TMDB_BASE: `${mocks.base}/tmdb`, TMDB_IMG: `${mocks.base}/img`, ARCHIVE_BASE: `${mocks.base}/archive`,
    YOUTUBE_BASE: `${mocks.base}/youtube`, JIKAN_BASE: `${mocks.base}/jikan`, GOOGLE_TOKEN_URL: `${mocks.base}/google-token`, SMTP_INSECURE: '1', NO_SEED: '1', TVMAZE_BASE: `${mocks.base}/maze`, WIKIDATA_URL: `${mocks.base}/wiki`, COMMONS_API: `${mocks.base}/commons`, ALLOW_LOCAL_SOURCES: '1', TEST_LINKS: `${mocks.base}/img`
  });
  const { server } = await import('../server/app.js');
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, mocks, mail, close: () => { server.closeAllConnections(); server.close(); mocks.close(); } };
}

export function client(base) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { cookie, 'x-requested-with': 'app', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) { const pair = c.split(';')[0]; if (pair.startsWith('sid=')) cookie = pair; else if (pair.startsWith('gstate=')) cookie = [cookie, pair].filter(Boolean).join('; '); }
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, headers: res.headers };
  };
  return Object.assign(call, { cookie: () => cookie, get: p => call('GET', p), post: (p, b) => call('POST', p, b || {}), put: (p, b) => call('PUT', p, b || {}), del: (p, b) => call('DELETE', p, b) });
}

export async function makeAdmin(email = 'admin@test.nl', password = 'beheerwachtwoord') {
  const { createUser } = await import('../server/auth.js');
  await createUser(email, password, 'admin');
}
