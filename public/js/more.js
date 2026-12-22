// Kids controls, anime series, calendar, watch parties, reviews and collections.
import { h, api, toast, guard, card, row, strip, field, dialog, cachedApi } from './ui.js';
import { openPlayer } from './player.js';

// Lets the server pick the best source that works, then starts the player.
export async function playNow(t, source, options = {}) {
  if (source.trailer) return openPlayer(t, source, options);
  const answer = await api('/play', { method: 'POST', body: { titleId: t.id, season: source.season, episode: source.episode, sourceId: source.id } }).catch(e => { if (e.status === 423) return { over: true }; return { source }; });
  if (answer.over) return;
  if (answer.source) return openPlayer(t, answer.source, options);
  dialog(answer.message, answer.links?.length ? [h('p', {}, 'It has a page at these official services:'), h('div', { class: 'actions' }, answer.links.map(l => h('a', { class: 'btn', href: l.link, target: '_blank', rel: 'noopener' }, `${l.name} ↗`)))] : [], 'OK', async () => {});
}

/* ---------- home ---------- */
/* ---------- install as an app ---------- */
let offer = null; // the browser's own install question, kept until the viewer asks for it
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; });
addEventListener('appinstalled', () => { offer = null; document.querySelectorAll('.install-app').forEach(b => b.remove()); toast('CineHub is installed. You find it between your apps.'); });
const STEPS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (/mac/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  ? ['Open this page in Safari.', 'Tap the Share button (a square with an arrow up).', 'Choose “Add to Home Screen” and tap “Add”.']
  : /android/i.test(navigator.userAgent) ? ['Open this page in Chrome.', 'Tap the menu with three dots, at the top right.', 'Choose “Install app” or “Add to Home screen”.']
  : ['Open this page in Chrome or Edge.', 'Click the install icon at the right of the address bar.', 'Choose “Install”.'];
export const installButton = () => !installed() && h('button', { class: 'install-app', onclick: guard(async () => {
  if (offer) { const ask = offer; offer = null; await ask.prompt(); return; }
  const d = h('dialog', { class: 'install', onclose: () => d.remove() }, h('img', { src: '/icons/icon-192.png', alt: '' }), h('h3', {}, 'Install CineHub'), h('p', { class: 'muted' }, 'It then opens full screen from its own icon, like any other app. It is free and needs no app store.'),
    h('ol', {}, STEPS().map(x => h('li', {}, x))), h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => d.close() }, 'OK')));
  document.body.append(d); d.showModal();
}) }, '⬇ Install app');

export const homeExtras = (today, go) => h('section', { class: 'pad extras' },
  today && h('a', { class: 'today', href: `#/title/${today.id}` }, h('span', { class: 'shot', bg: today.backdrop || today.poster }), h('span', {}, h('small', {}, 'Pick of the day'), h('b', {}, today.name), h('small', {}, (today.genres || []).slice(0, 3).join(' · ')))),
  h('div', { class: 'actions' }, h('button', { onclick: guard(async () => { const { title } = await api('/random'); if (!title) throw new Error('Nothing to pick from yet'); go(`#/title/${title.id}`); }) }, 'Pick something for me'),
    h('button', { onclick: () => dialog('Join a watch party', [field('Code', { name: 'code', required: true, maxLength: 6, autocomplete: 'off' })], 'Join', async d => go(`#/party/${d.code.trim().toUpperCase()}`)) }, 'Join a watch party'), h('a', { class: 'btn', href: '#/calendar' }, 'Calendar'), installButton()));
export const kidsFilters = () => h('section', { class: 'pad' }, h('div', { class: 'chips' }, [['All ages', { age: 0 }], ['6+', { age: 6 }], ['9+', { age: 9 }], ['12+', { age: 12 }], ['Cartoons', { genre: 'Animation' }], ['Pokémon', { q: 'Pokémon' }], ['Animals', { genre: 'Animals' }], ['Learning', { genre: 'Education' }], ['Adventure', { genre: 'Adventure' }], ['Songs', { genre: 'Music' }]]
  .map(([name, q]) => h('a', { class: 'chip', href: `#/search?${new URLSearchParams({ kids: 1, playable: 'here', ...q })}` }, name))));

/* ---------- anime ---------- */
export const franchiseRow = list => h('section', {}, h('h2', { class: 'pad' }, 'Anime by series'), strip(list.map(f => h('a', { class: 'card series', href: `#/anime/${encodeURIComponent(f.name)}` },
  h('div', { class: 'art' }, f.poster ? h('img', { class: 'poster', src: f.poster, alt: '', loading: 'lazy' }) : h('div', { class: 'poster text', style: '--h:260' }, h('b', {}, f.name))), h('span', {}, f.name), h('small', {}, `${f.count} title${f.count === 1 ? '' : 's'}`)))));
export async function franchisePage(name) {
  const { titles } = await api(`/anime/series/${encodeURIComponent(name)}`);
  const here = titles.filter(t => t.playable), trailers = titles.filter(t => !t.playable && t.trailer);
  const dated = titles.filter(t => t.date).map((t, i) => ({ ...t, note: `${i + 1} · ${t.date.slice(0, 4)} · ${t.type === 'tv' ? 'Series' : 'Movie or special'}` }));
  return h('div', {}, h('h1', { class: 'pad' }, name),
    here.length ? row('Watch here', here) : h('p', { class: 'pad notice' }, `There are no free official episodes of ${name} that can play here. Below you find the official trailers and where each title can be watched.`),
    trailers.length > 0 && row('Trailers', trailers),
    h('h2', { class: 'pad' }, 'Watch in this order'), h('p', { class: 'pad muted' }, 'In order of release. Open a title for its seasons and episodes.'), h('div', { class: 'grid' }, dated.map(t => card(t))));
}

/* ---------- calendar ---------- */
const date = d => new Date(`${d}T12:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
export async function calendarPage() {
  const d = await api('/calendar'), days = [...new Set(d.episodes.map(e => e.date))];
  return h('div', {}, h('h1', { class: 'pad' }, 'Calendar'),
    days.map(day => row(date(day), d.episodes.filter(e => e.date === day).map(e => ({ ...e, note: `${e.mine ? '♥ ' : ''}S${e.season}${e.episode ? ` E${e.episode}` : ''} · ${e.episodeName || 'New episode'}` })))),
    !days.length && h('p', { class: 'pad muted' }, 'The episode list for this week has not been loaded yet.'),
    d.releases.length > 0 && row('New movies and series', d.releases.map(t => ({ ...t, note: new Date(`${t.date}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) }))));
}

/* ---------- watch party ---------- */
export async function partyPage(code, { go }) {
  const p = await api(`/party/${encodeURIComponent(code || '')}`), t = await api(`/titles/${p.titleId}`), source = t.sources.find(s => s.id === p.sourceId);
  if (!source) throw new Error('This video cannot be played with your profile');
  t.progress = []; const people = h('b', {}, String(p.people));
  const timer = setInterval(async () => { if (!people.isConnected) return clearInterval(timer); const s = await api(`/party/${code}`).catch(() => null); if (s) people.textContent = s.people; }, 5000);
  return h('div', { class: 'pad' }, h('h1', {}, 'Watch party'), h('div', { class: 'panel party' }, h('p', {}, t.name), h('div', { class: 'code' }, code.toUpperCase()), h('p', { class: 'muted' }, 'Give this code to people with an account here. They choose “Join a watch party” on Home.'),
    h('p', {}, people, ' in this party'), h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => openPlayer(t, source, { party: { code, host: p.host }, onClose: () => go(`#/party/${code}`, true) }) }, p.host ? '▶ Start for everyone' : '▶ Join'),
      h('button', { onclick: guard(async () => { await navigator.clipboard.writeText(`${location.origin}/#/party/${code}`); toast('Link copied'); }) }, 'Copy link'))), h('p', { class: 'muted' }, p.host ? 'You control playing, pausing and skipping.' : 'The host controls playing, pausing and skipping.'));
}

/* ---------- reviews, collections, reports ---------- */
export function reviews(t, starsOnly) {
  const box = h('div', { class: 'reviews' });
  const draw = d => {
    let stars = d.mine?.stars || 0; const text = h('textarea', { rows: 2, maxLength: 1000, placeholder: 'Write something about it (optional)', 'aria-label': 'Your review', value: d.mine?.text || '' });
    const send = guard(async () => { if (!stars) throw new Error('Choose 1 to 5 stars'); draw(await api(`/reviews/${t.id}`, { method: 'PUT', body: { stars, text: starsOnly ? '' : text.value } })); toast('Saved'); });
    const row = h('div', { class: 'stars', role: 'group', 'aria-label': 'Your rating' }, [1, 2, 3, 4, 5].map(n => h('button', { type: 'button', 'aria-label': `${n} star${n > 1 ? 's' : ''}`, onclick: () => { stars = n; paint(); if (starsOnly) send(); } }, '★')));
    const paint = () => [...row.children].forEach((b, i) => b.classList.toggle('on', i < stars)); paint();
    box.replaceChildren(h('h2', {}, 'Reviews'), h('p', { class: 'muted' }, d.count ? `★ ${d.average} from ${d.count} viewer${d.count > 1 ? 's' : ''} here` : 'No reviews yet.'), row,
      ...(starsOnly ? [] : [text, h('div', { class: 'actions' }, h('button', { class: 'small primary', onclick: send }, 'Save review'), d.mine && h('button', { class: 'small', onclick: guard(async () => draw(await api(`/reviews/${t.id}`, { method: 'DELETE' }))) }, 'Remove mine'))]),
      ...d.list.map(r => h('div', { class: 'panel' }, h('b', {}, `${'★'.repeat(r.stars)} ${r.name}`), h('p', { style: 'margin:4px 0 0' }, r.text))));
  };
  api(`/reviews/${t.id}`).then(draw).catch(() => {});
  return box;
}
export async function collectionDialog(t) {
  const { collections } = await api('/library').catch(() => ({ collections: [] }));
  dialog('Add to a collection', [collections.length > 0 && field('Collection', { name: 'old', options: [['', 'New collection'], ...collections.map(c => [c.name, c.name])] }), field('Name of a new collection', { name: 'name', maxLength: 30 })], 'Add', async d => {
    const name = d.old || d.name.trim(); if (!name) throw new Error('Give the collection a name');
    await api(`/lists/${encodeURIComponent(`c:${name}`)}/${t.id}`, { method: 'PUT' }); toast(`Added to ${name}`);
  });
}
export const reportDialog = t => dialog('Report a problem', [field('What is wrong?', { name: 'reason', options: ['The video does not play', 'Wrong video or information', 'Not suitable for children', 'Bad picture or sound', 'Something else'].map(x => [x, x]) })], 'Send', async d => { await api(`/titles/${t.id}/report`, { method: 'POST', body: d }); toast('Thank you. The administrator will see this.'); });
export const blockDialog = (t, profiles) => dialog(`Block ${t.name}`, [field('For profile', { name: 'id', options: profiles.filter(p => p.kids || p.maxAge < 99).map(p => [p.id, p.name]) })], 'Block', async d => { await api(`/profiles/${d.id}/block/${t.id}`, { method: 'PUT' }); toast('Blocked'); });

/* ---------- favourite genres and actors ---------- */
let follows = null;
const loadFollows = () => follows ||= api('/follows').catch(() => []);
const setFollow = async (kind, name, on) => { await api('/follows', { method: 'PUT', body: { kind, name, on } }); follows = null; };
export function followButton(kind, name) {
  let on = false; const b = h('button', { class: 'heart', 'aria-label': `Favourite ${name}`, onclick: guard(async () => { await setFollow(kind, name, !on); on = !on; draw(); }) }, '♡');
  const draw = () => { b.textContent = on ? '♥' : '♡'; b.classList.toggle('on', on); };
  loadFollows().then(l => { on = l.some(f => f.kind === kind && f.name === name); draw(); });
  return b;
}
export async function tastes() {
  follows = null; const mine = await loadFollows(), { genres } = await cachedApi('/filters').catch(() => ({ genres: [] }));
  const actors = mine.filter(f => f.kind === 'actor');
  return h('section', { class: 'pad' }, h('h2', {}, 'Favourite genres'), h('p', { class: 'muted' }, 'Used for your recommendations.'), h('div', { class: 'chips' }, genres.map(g => { let on = mine.some(f => f.kind === 'genre' && f.name === g);
    const b = h('button', { class: `chip${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick: guard(async () => { await setFollow('genre', g, !on); on = !on; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }) }, g); return b; })),
    actors.length > 0 && [h('h2', {}, 'Favourite actors'), h('div', { class: 'chips' }, actors.map(a => h('a', { class: 'chip on', href: `#/search?${new URLSearchParams({ actor: a.name, playable: '0' })}` }, a.name)))]);
}
export async function downloadHistory() {
  const list = await api('/downloads').catch(() => []);
  return list.length > 0 && h('div', {}, h('h2', {}, 'Download history'), list.map(d => h('a', { class: 'line', href: `#/title/${d.id}` }, h('span', {}, d.name), h('span', { class: 'muted' }, new Date(d.created).toLocaleDateString('en-GB')))));
}

/* ---------- parents ---------- */
export const AVATARS = [['🦁', '#ffb224'], ['🐼', '#7ad7f0'], ['🦊', '#ff8a5c'], ['🐸', '#7ed957'], ['🦄', '#e9a6ff'], ['🐯', '#ffd166'], ['🐙', '#ff9eb5'], ['🦖', '#8ce99a'], ['🚀', '#9db4ff'], ['⚽', '#c7f36b'], ['🎮', '#b79bff'], ['🐱', '#ffcf8f']];
export function emojiAvatar(face, color) {
  const c = h('canvas', { width: 160, height: 160 }), x = c.getContext('2d');
  x.fillStyle = color; x.fillRect(0, 0, 160, 160); x.font = '100px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(face, 80, 90);
  return c.toDataURL('image/jpeg', 0.9);
}
export async function activityPage(id, { refresh }) {
  const d = await api(`/profiles/${+id}/activity`);
  return h('div', { class: 'pad' }, h('h1', {}, d.name), h('p', {}, `Watched today: ${d.time.used} minutes${d.time.limit ? ` of ${d.time.limit}` : ''}`),
    d.days.length > 1 && h('div', { class: 'panel' }, d.days.map(x => h('div', { class: 'line' }, h('span', {}, date(x.day)), h('span', {}, `${x.minutes} min`)))),
    h('h2', {}, 'Blocked titles'), d.blocked.length ? h('div', { class: 'panel' }, d.blocked.map(t => h('div', { class: 'line' }, h('span', {}, t.name), h('button', { class: 'small', onclick: guard(async () => { await api(`/profiles/${id}/block/${t.id}`, { method: 'DELETE' }); refresh(); }) }, 'Allow again')))) : h('p', { class: 'muted' }, 'Nothing blocked. Use “Block for a kids profile” on the page of a title.'),
    h('h2', {}, 'Watched'), d.history.length ? h('div', { class: 'panel' }, d.history.map(t => h('div', { class: 'line' }, h('a', { href: `#/title/${t.id}` }, t.name), h('span', { class: 'muted' }, new Date(t.seen).toLocaleString('en-GB')), h('button', { class: 'small', onclick: guard(async () => { await api(`/profiles/${id}/block/${t.id}`, { method: 'PUT' }); refresh(); }) }, 'Block')))) : h('p', { class: 'muted' }, 'Nothing watched yet.'));
}
export const timeUpPage = () => h('div', { class: 'pad timeup' }, h('div', { class: 'moon', 'aria-hidden': 'true' }, '🌙'), h('h1', {}, 'All done for today'), h('p', {}, 'Your screen time is used up. See you tomorrow!'), h('a', { class: 'btn', href: '#/profiles' }, 'Switch profile'));
export async function verifyPage(token, { reload }) {
  await api('/verify', { method: 'POST', body: { token } }); toast('Email address confirmed'); location.hash = '#/'; setTimeout(reload, 0); return h('div');
}
