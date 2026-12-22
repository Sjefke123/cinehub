import * as downloads from './downloads.js';
import { h, api, toast, cachedApi, forgetPages, textSize, theme } from './ui.js';
import * as views from './views.js';
import * as more from './more.js';
import { adminPage } from './admin.js';
import { closePlayer } from './player.js';

const view = document.getElementById('view'), nav = document.getElementById('nav'), tabs = document.getElementById('tabs');
textSize.apply(); theme.apply();
const state = views.state;
let seq = 0, shown = '';
const positions = new Map(); // scroll position per page, restored when returning

function drawNav(path) {
  const me = state.me;
  if (!me?.profile) { tabs.replaceChildren(); return nav.replaceChildren(); }
  const kids = me.profile.kids;
  const link = (href, text, tab) => h('a', { href, class: `${path === href.slice(1) ? 'on' : ''}${tab ? ' in-tabs' : ''}` }, text);
  // On phones the five main places sit in a bar at the bottom, within reach of the thumb.
  tabs.replaceChildren(...[['#/', '⌂', 'Home'], kids ? ['#/anime', '★', 'Anime'] : ['#/movies', '▶', 'Movies'], ['#/search', '⌕', 'Search'], ['#/library', '♥', 'My List'], ['#/downloads', '⬇', 'Downloads']]
    .map(([href, icon, text]) => h('a', { href, class: path === href.slice(1) ? 'on' : '' }, h('i', { 'aria-hidden': 'true' }, icon), text)));
  nav.replaceChildren(h('a', { class: 'brand', href: '#/' }, me.site),
    h('nav', {}, link('#/', 'Home', true), link('#/movies', 'Movies', true), link('#/series', 'Series'), link('#/anime', 'Anime'), !kids && link('#/kids', 'Kids'), !kids && link('#/more', 'Netflix & more'), link('#/calendar', 'Calendar'), link('#/search', '🔍 Search', true), link('#/library', 'My List', true), link('#/downloads', 'Downloads', true),
      me.user.role === 'admin' && !kids && link('#/admin', 'Admin')),
    h('a', { href: '#/profiles', 'aria-label': 'Profiles' }, views.avatar(me.profile)));
}

const go = (hash, force) => { if (location.hash === hash || force && location.hash === hash) render(); else location.hash = hash; };

async function render() {
  const n = ++seq;
  positions.set(shown, window.scrollY);
  document.body.classList.add('loading');
  closePlayer();
  document.querySelectorAll('dialog').forEach(d => d.remove());
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const [, a, b] = path.split('/');
  const ctx = { go, reload, refresh: render, params: new URLSearchParams(qs), token: b };
  let content;
  try {
    const me = state.me;
    document.body.classList.toggle('kids', !!me.profile?.kids || a === 'kids');
    if (me.offline) content = await views.downloadsPage(null, ctx);
    else if (a === 'verify') content = await more.verifyPage(b, ctx);
    else if (!me.user) content = views.authPage(['register', 'forgot', 'reset'].includes(a) ? a : 'login', ctx);
    else if (!me.profile || a === 'profiles') content = views.profilesPage(null, ctx);
    else if (me.time?.over) content = more.timeUpPage();
    else if (!a || a === 'free') content = await views.browse('home', ctx);
    else if (a === 'more') content = await views.browse('more', ctx);
    else if (a === 'movies') content = await views.browse('movie', ctx);
    else if (a === 'series') content = await views.browse('tv', ctx);
    else if (a === 'kids') content = await views.browse('kids', ctx);
    else if (a === 'anime' && b) content = await more.franchisePage(decodeURIComponent(b));
    else if (a === 'calendar') content = await more.calendarPage();
    else if (a === 'party') content = await more.partyPage(b, ctx);
    else if (a === 'activity') content = await more.activityPage(b, ctx);
    else if (a === 'anime') content = await views.browse('anime', ctx);
    else if (a === 'search') content = await views.searchPage(null, ctx);
    else if (a === 'title') content = await views.titlePage(b, ctx);
    else if (a === 'library') content = await views.libraryPage();
    else if (a === 'downloads') content = await views.downloadsPage(null, ctx);
    else if (a === 'admin' && me.user.role === 'admin') content = await adminPage(b);
    else content = h('p', { class: 'pad' }, 'Page not found.');
  } catch (e) {
    if (e.status === 401) return reload();
    content = h('div', { class: 'pad' }, h('h2', {}, 'That did not work'), h('p', {}, e.message), h('a', { class: 'btn', href: '#/downloads' }, 'Go to downloads'));
  }
  if (n !== seq) return;
  document.body.classList.remove('loading');
  shown = location.hash;
  drawNav(path);
  view.replaceChildren(content);
  if (!qs) window.scrollTo(0, [undefined, '', 'more', 'movies', 'series', 'anime', 'kids'].includes(a) && positions.get(shown) || 0);
}

async function reload() {
  forgetPages(); positions.clear();
  try {
    state.me = await api('/me');
    const { user, profile } = state.me;
    if (user) localStorage.setItem('owner', String(user.id)); else localStorage.removeItem('owner');
    if (profile) localStorage.setItem('maxAge', String(profile.maxAge));
    document.title = state.me.site;
    await syncPending();
  } catch (e) {
    if (!e.offline) toast(e.message);
    // Without a server the downloaded library stays usable for the last signed-in account.
    state.me = { offline: true, profile: null };
  }
  await render();
  if (!state.me.profile) return;
  downloads.resumeAll().catch(() => {});
  // Fetch the films page quietly so switching is immediate.
  const later = window.requestIdleCallback || (f => setTimeout(f, 1500));
  later(async () => { for (const p of ['home', 'movie']) await cachedApi(`/pages/${p}`).catch(() => {}); });
}

async function syncPending() {
  if (!state.me.profile) return;
  const queue = JSON.parse(localStorage.getItem('pending') || '[]');
  const mine = queue.filter(p => p.owner === String(state.me.user.id));
  if (!mine.length) return;
  for (const p of mine) await api('/progress', { method: 'PUT', body: p }).catch(() => {});
  localStorage.setItem('pending', JSON.stringify(queue.filter(p => !mine.includes(p))));
}

window.addEventListener('timeup', () => { closePlayer(); if (state.me?.time) state.me.time.over = true; render(); });
window.addEventListener('hashchange', () => render());
window.addEventListener('online', () => reload());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
reload();
