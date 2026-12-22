import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { setup, client, makeAdmin } from './setup.js';
const { chromium } = createRequire(import.meta.url)('playwright');

const SHOTS = process.env.SHOTS || '/tmp/cinehub-shots';
mkdirSync(SHOTS, { recursive: true });
const env = await setup();
await makeAdmin();

// Seed through the public API.
const api = client(env.base);
await api.post('/api/login', { email: 'admin@test.nl', password: 'beheerwachtwoord' });
const me = (await api.get('/api/me')).data;
await api.post(`/api/profiles/${me.profiles[0].id}/select`);
await api.put('/api/admin/settings', { tmdb_key: 'testsleutel', google_client_id: 'test-client', google_client_secret: 's' });
await api.post('/api/admin/sync', { tmdbOnly: true });
while ((await api.get('/api/admin/stats')).data.sync.running) await new Promise(r => setTimeout(r, 50));
const find = async q => (await api.get(`/api/search?${q}`)).data.results[0].id;
const film = await find('q=alfa'), series = await find('language=ko');
const media = `${env.mocks.base}/media`;
const add = body => api.post('/api/admin/sources', { license: 'eigen testopname', ...body });
await add({ titleId: film, kind: 'mp4', url: `${media}/clip.webm`, quality: '360p', downloadable: true, introStart: 0, introEnd: 20, subtitles: [{ lang: 'en', label: 'English', url: `${media}/nl.vtt` }] });
await add({ titleId: film, kind: 'mp4', url: `${media}/clip-small.webm`, quality: '180p' });
await add({ titleId: series, kind: 'hls', url: `${media}/hls/index.m3u8`, season: 1, episode: 1 });
await add({ titleId: series, kind: 'mp4', url: `${media}/clip.webm`, season: 1, episode: 2 });

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1366, height: 800 } });
const page = await context.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && /Content Security Policy|Refused to/.test(m.text())) errors.push(m.text()); });
const step = async (name, fn) => { try { await fn(); console.log('ok ', name); } catch (e) { console.log('FOUT', name, '\n', e.message); await page.screenshot({ path: `${SHOTS}/fout.png` }); process.exitCode = 1; throw e; } };
const video = fn => page.$eval('.player video', fn);
const playing = () => page.waitForFunction(() => { const v = document.querySelector('.player video'); return v && !v.paused && v.currentTime > 0.5; }, null, { timeout: 20000 });

try {
  await step('registreren en profiel kiezen', async () => {
    await page.goto(env.base);
    await page.waitForSelector('text=Continue with Google'); await page.screenshot({ path: `${SHOTS}/login.png` });
    await page.click('text=Create a new account'); await page.waitForSelector('h2:has-text("Create account")');
    await page.fill('input[name=email]', 'kijker@test.nl'); await page.fill('input[name=password]', 'geheim123');
    await page.click('button:has-text("Create account")');
    await page.click('button:has-text("kijker")');
    await page.waitForSelector('text=Popular Now'); await page.click('#nav >> text=Netflix & more'); await page.waitForSelector('text=Trending Movies');
    assert.ok(await page.locator('.service[href^="https://"]').count() >= 20);
    await page.screenshot({ path: `${SHOTS}/home.png` });
  });
  await step('zoeken met filters', async () => {
    await page.click('#nav >> text=Search');
    const cards = n => page.waitForFunction(n => document.querySelectorAll('.grid .card').length === n, n);
    // By default only titles that play here are shown; other services are one tap away.
    assert.equal(await page.inputValue('select[name=playable]'), '1');
    await cards(2); assert.equal(await page.locator('.grid .free-tag.else').count(), 0);
    await page.fill('input[name=q]', 'nachtmerrie'); await page.waitForSelector('text=Nothing to play right here');
    await page.click('button:has-text("Also search Netflix")'); await cards(1);
    await page.fill('input[name=q]', ''); await page.selectOption('select[name=playable]', '1'); await cards(2);
    await page.screenshot({ path: `${SHOTS}/zoeken.png` });
  });
  await step('detailpagina', async () => {
    // Opening a title while a typed search is still pending must not pull the viewer back to the search page.
    await page.fill('input[name=q]', 'alfa'); await page.evaluate(id => { location.hash = `#/title/${id}`; }, film);
    await page.waitForTimeout(600); assert.match(page.url(), /#\/title\//);
    await page.goto(`${env.base}/#/title/${film}`);
    await page.waitForSelector('text=Testdienst Gratis'); await page.waitForSelector('text=Rik Testregisseur');
    await page.waitForSelector('text=Teststudio'); await page.click('.photos button >> nth=1');
    await page.click('dialog button:has-text("Next")'); await page.waitForSelector('dialog img[alt^="Photo 1 of 2"]');
    await page.click('dialog button:has-text("Close")'); await page.waitForSelector('dialog', { state: 'detached' });
    await page.click('button:has-text("+ My List")'); await page.waitForSelector('button:has-text("In My List")');
    await page.screenshot({ path: `${SHOTS}/detail.png`, fullPage: true });
  });
  await step('speler: afspelen, pauze, spoelen, ondertiteling, kwaliteit, intro, hervatten', async () => {
    await page.click('.actions >> button:has-text("Play")');
    await playing();
    await page.click('button:has-text("Skip intro")');
    assert.ok(await video(v => v.currentTime >= 20));
    await page.click('button[aria-label="Forward 10 seconds"]');
    assert.ok(await video(v => v.currentTime >= 29));
    await page.click('button[aria-label="Play or pause"]');
    assert.ok(await video(v => v.paused));
    await page.selectOption('select[aria-label="Subtitles"]', '0');
    await page.waitForFunction(() => document.querySelector('.player video').textTracks[0].cues?.length === 1);
    await page.waitForSelector('.caption span');
    await page.waitForFunction(() => { const c = document.querySelector('.upscaled'); return !c.hidden && c.height === 1080 && c.width === 1920; });
    await page.screenshot({ path: `${SHOTS}/speler.png` });
    await video(v => { v.currentTime = 45; });
    await page.selectOption('select[aria-label="Video quality"]', { label: '180p' });
    await page.waitForFunction(() => { const v = document.querySelector('.player video'); return v.videoWidth === 320 && v.currentTime >= 44; });
    await page.click('button[aria-label="Close"]');
    await page.waitForSelector('button:has-text("Continue watching")');
    await page.click('button:has-text("Continue watching")');
    await page.waitForFunction(() => document.querySelector('.player video')?.currentTime >= 43);
    await page.click('button[aria-label="Close"]');
  });
  await step('serie: HLS en volgende aflevering', async () => {
    await page.goto(`${env.base}/#/title/${series}`);
    await page.click('.line >> nth=0 >> button:has-text("Play")').catch(async () => page.click('button:has-text("Play") >> nth=0'));
    await playing();
    await page.mouse.move(500, 500);
    await page.click('button:has-text("Next episode")');
    await page.waitForSelector('.player b:has-text("E2")'); await playing();
    await video(v => { v.currentTime = v.duration - 0.5; });
    await page.waitForFunction(() => document.querySelector('.player video').ended);
    await page.click('button[aria-label="Close"]');
  });
  await step('downloaden en offline afspelen', async () => {
    await page.goto(`${env.base}/#/title/${film}`);
    // The first attempt fails; the download must recover by itself.
    let attempts = 0;
    await page.route('**/api/download/**', r => attempts++ ? r.continue() : r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' }));
    await page.click('button:has-text("⬇ Download") >> nth=0');
    await page.waitForSelector('button:has-text("trying again")');
    await page.waitForSelector('button:has-text("✓ Downloaded")');
    assert.equal(attempts, 2); await page.unroute('**/api/download/**');
    await page.click('#nav >> text=Downloads');
    await page.waitForSelector('.panel >> text=Testfilm Alfa');
    await page.screenshot({ path: `${SHOTS}/downloads.png` });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await page.waitForSelector('.panel >> text=Testfilm Alfa');
    await context.setOffline(true);
    await page.reload();
    await page.waitForSelector('.panel >> text=Testfilm Alfa');
    await page.click('.panel >> button:has-text("Play")');
    await playing();
    assert.ok((await video(v => v.currentSrc)).startsWith('blob:'));
    await page.click('button[aria-label="Close"]');
    await context.setOffline(false);
    await page.reload();
    await page.click('.panel >> button:has-text("Delete")');
    await page.waitForSelector('text=No downloads yet');
  });
  await step('kinderprofiel verbergt ongeschikte titels', async () => {
    await page.goto(`${env.base}/#/profiles`);
    await page.click('button:has-text("+ Add profile")');
    await page.fill('dialog input[name=name]', 'Junior'); await page.check('dialog input[name=kids]');
    await page.click('dialog button:has-text("Save")');
    await page.click('button:has-text("Junior")');
    await page.click('#nav >> text=Netflix & more'); await page.waitForSelector('text=Trending Movies');
    assert.equal(await page.locator('text=Testfilm Nachtmerrie').count(), 0);
    await page.goto(`${env.base}/#/profiles`);
    await page.click('button:has-text("kijker")');
    await page.fill('dialog input[name=password]', 'geheim123'); await page.click('dialog button:has-text("Open")');
    await page.waitForSelector('dialog', { state: 'detached' }); await page.waitForSelector('#nav >> text=Movies');
  });
  await step('beheerdashboard: alle tabbladen', async () => {
    await page.goto(`${env.base}/#/profiles`); await page.click('button:has-text("Sign out")');
    await page.fill('input[name=email]', 'admin@test.nl'); await page.fill('input[name=password]', 'beheerwachtwoord');
    await page.click('button:has-text("Sign in")'); await page.click('button:has-text("admin")');
    await page.click('#nav >> text=Admin');
    await page.waitForSelector('text=API-status'); await page.screenshot({ path: `${SHOTS}/beheer.png`, fullPage: true });
    for (const [tab, expect] of [['users', 'kijker@test.nl'], ['content', 'Testfilm Alfa'], ['sources', 'Import from Internet Archive'], ['providers', 'Testdienst Gratis'],
      ['homepage', 'Trending Movies'], ['settings', 'set'], ['logs', 'Log'], ['backups', 'Create backup']]) {
      await page.goto(`${env.base}/#/admin/${tab}`);
      if (tab === 'settings') await page.waitForSelector('input[name=tmdb_key]'); else await page.waitForSelector(`text=${expect}`);
    }
    await page.goto(`${env.base}/#/admin/sources`);
    await page.fill('input[placeholder^="Title (empty"]', 'x'); await page.click('button:has-text("Search")');
    await page.click('button:has-text("Import")'); await page.waitForSelector('text=Enable');
    for (const p of ['#/', '#/movies', '#/series', '#/anime', '#/library']) { await page.goto(`${env.base}/${p}`); await page.waitForSelector('main > div'); }
    await page.goto(`${env.base}/#/more`); await page.waitForSelector('text=This anime season');
  });
  await step('mobiel: geen horizontale overloop', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const p of ['#/', `#/title/${film}`, '#/search', '#/downloads', '#/admin/settings']) {
      await page.goto(`${env.base}/${p}`); await page.waitForSelector('main > div'); await page.waitForTimeout(300);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `overloop op ${p}`);
    }
    await page.goto(`${env.base}/#/`); await page.waitForSelector('.hero'); await page.screenshot({ path: `${SHOTS}/mobiel.png` });
  });
  await step('geen scriptfouten of CSP-schendingen', async () => assert.deepEqual(errors, []));
} finally { await browser.close(); env.close(); }
