import { h, api, textSize, theme, cachedApi, takeTitle, toast, guard, card, row, strip, poster, field, formData, dialog, external, bytes } from './ui.js';
import { openPlayer } from './player.js';
import * as downloads from './downloads.js';
import { playNow, homeExtras, installButton, franchiseRow, kidsFilters, reviews, collectionDialog, reportDialog, blockDialog, followButton, tastes, downloadHistory, AVATARS, emojiAvatar } from './more.js';

export const state = { me: null };
const KIND = { free: 'Free', ads: 'Free with ads', subscription: 'Subscription', rent: 'Rent', buy: 'Buy', page: 'Title page' };
const LANG = new Intl.DisplayNames(['en'], { type: 'language' });
const langName = c => { try { return LANG.of(c === 'cn' ? 'zh' : c); } catch { return c; } };
export const avatar = (p, big) => p.avatar?.startsWith('data:') ? h('img', { class: `avatar${big ? ' big' : ''}`, src: p.avatar, alt: '' })
  : h('span', { class: `avatar${big ? ' big' : ''}`, style: p.avatar ? `background:${p.avatar}` : '' }, p.name[0].toUpperCase());
const page = (...c) => h('div', {}, c);
const meta = (...c) => h('div', { class: 'meta' }, c.filter(Boolean).map(x => x instanceof Node ? x : h('span', {}, x)));

const setupHint = () => !state.me.catalogReady && h('div', { class: 'pad' }, h('div', { class: 'panel' }, h('b', {}, 'The catalogue is loading. '),
  state.me.user.role === 'admin' ? h('a', { href: '#/admin', class: 'btn primary' }, 'View progress') : 'Check back in a few minutes.'));

// Rotating feature banner. Stops while hovered or focused, and for people who prefer less motion.
function billboard(items) {
  const box = h('div', { class: 'hero billboard' });
  const dots = h('div', { class: 'dots' }, items.map((t, i) => h('button', { 'aria-label': `Show ${t.name}`, onclick: () => show(i) })));
  let at = 0;
  const show = i => {
    at = i; const t = items[i];
    box.replaceChildren(h('div', { class: 'art-bg', bg: t.backdrop }), h('div', { class: 'copy' }, h('h1', {}, t.name),
      meta(t.year, t.rating && `★ ${t.rating.toFixed(1)}`, t.certification && h('span', { class: 'badge' }, t.certification), t.genres.slice(0, 3).join(' · ')),
      h('p', {}, t.overview), h('div', { class: 'actions' }, h('a', { class: 'btn primary', href: `#/title/${t.id}${t.playable || t.trailer ? '?play=1' : ''}` }, t.playable ? '▶ Play' : t.trailer ? '▶ Trailer' : 'More info'),
        h('button', { onclick: guard(async () => { await api(`/lists/watchlist/${t.id}`, { method: 'PUT' }); toast('Added to your list'); }) }, '+ My List'))), items.length > 1 && dots);
    [...dots.children].forEach((d, n) => d.classList.toggle('on', n === i));
  };
  show(0);
  if (items.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const timer = setInterval(() => { if (!box.isConnected) return clearInterval(timer); if (!box.matches(':hover, :focus-within') && !document.hidden) show((at + 1) % items.length); }, 8000);
  }
  return box;
}

const seasonRow = (season, go) => h('section', {}, h('h2', { class: 'pad' }, 'This anime season'), strip(season.map(a =>
      h('button', { class: 'card', style: 'background:none;padding:0;display:block;text-align:left', onclick: guard(async () => {
        const { title } = await api(`/anime/match?${new URLSearchParams({ name: a.name })}`);
        if (title) go(`#/title/${title.id}`); else window.open(a.url, '_blank', 'noopener');
      }) }, poster(a), h('span', {}, a.name), h('small', {}, [a.score && `★ ${a.score}`, a.episodes && `${a.episodes} ep.`].filter(Boolean).join(' · '))))));

// Official services offered in the Netherlands. Each opens its own website; nothing is copied from it.
const SERVICES = [
  ['Free', 'No subscription. Some show ads or ask for a free account.', [['NPO Start', 'Dutch series, films, documentaries', 'https://npo.nl/start'], ['KIJK', 'SBS6, Net5 and Veronica', 'https://www.kijk.nl'],
    ['Plex', 'Films and series', 'https://watch.plex.tv'], ['Rakuten TV', 'Free section, also rentals', 'https://www.rakuten.tv/nl'], ['ARTE', 'Films, series, documentaries', 'https://www.arte.tv/en/'],
    ['YouTube', 'Official channels', 'https://www.youtube.com'], ['Internet Archive', 'Classic films', 'https://archive.org/details/movies']]],
  ['With a subscription', 'You need an account with the service itself.', [['Netflix', 'Films, series, anime', 'https://www.netflix.com/nl/'], ['Videoland', 'Dutch series and films', 'https://www.videoland.com'],
    ['Disney+', 'Disney, Marvel, Star Wars', 'https://www.disneyplus.com'], ['HBO Max', 'Films and series', 'https://www.hbomax.com'], ['Prime Video', 'Films and series', 'https://www.primevideo.com'],
    ['SkyShowtime', 'Films and series', 'https://www.skyshowtime.com'], ['Apple TV', 'Apple originals, also rentals', 'https://tv.apple.com'], ['Viaplay', 'Series, films, sport', 'https://viaplay.com'],
    ['NLZIET', 'Dutch TV channels', 'https://www.nlziet.nl'], ['Crunchyroll', 'Anime', 'https://www.crunchyroll.com'], ['MUBI', 'Arthouse films', 'https://mubi.com'], ['CineMember', 'Arthouse films', 'https://www.cinemember.nl']]],
  ['Rent one film', 'Pay per film, no subscription.', [['Pathé Thuis', 'New films', 'https://www.pathe-thuis.nl'], ['Picl', 'Arthouse films', 'https://picl.nl']]],
  ['Find where a title plays', 'Search one title across many services.', [['JustWatch', 'Search guide', 'https://www.justwatch.com/nl']]]
];
const directory = () => h('section', { class: 'pad' }, h('h2', {}, 'All legal places to watch'), SERVICES.map(([title, note, list]) => [h('h3', {}, title), h('p', { class: 'muted' }, note),
  h('div', { class: 'services' }, list.map(([name, about, url]) => { const a = external(url, '', 'service'); a.append(h('b', {}, `${name} ↗`), h('small', {}, about)); return a; }))]));

export async function browse(name, { go }) {
  if (name === 'home' && state.me.profile.kids) name = 'kids'; // a kids profile starts on its own page
  const data = await cachedApi(`/pages/${name}`);
  // The season list comes from an outside service, so it is added when it arrives instead of holding up the page.
  const seasonal = h('div'), franchises = h('div');
  if (name === 'anime') cachedApi('/anime/hub').then(list => franchises.replaceChildren(franchiseRow(list))).catch(() => {});
  if (name === 'more') cachedApi('/anime/season').then(season => season.length && seasonal.replaceChildren(seasonRow(season, go))).catch(() => {});
  return page(
    data.heroes.length ? billboard(data.heroes) : h('h1', { class: 'pad' }, { home: 'Welcome', movie: 'Movies', tv: 'Series', anime: 'Anime', kids: 'Kids & Family', more: 'Other services' }[name]),
    data.top10.length > 0 && row(`Top 10 ${{ home: 'Most Popular', movie: 'Movies', tv: 'Series' }[name]}`, data.top10, null, true),
    setupHint(), ['home', 'kids'].includes(name) && homeExtras(data.today, go), name === 'kids' && kidsFilters(), franchises,
    name === 'more' && h('p', { class: 'pad notice' }, 'These titles play at Netflix, Disney Plus and other services, not in this app. ', h('a', { href: '#/' }, 'Watch films right here ›')),
    name === 'more' && directory(),
    data.rows.map(r => row(r.title, r.items, r.query && `#/search?${new URLSearchParams({ playable: '0', ...r.query })}`)),
    seasonal,
    !data.rows.length && h('p', { class: 'pad muted' }, 'Nothing here yet.')
  );
}

export async function searchPage(_, { params }) {
  const filters = await api('/filters');
  const results = h('div');
  const opt = (label, list) => [['', label], ...list];
  const select = (name, options) => h('select', { name, 'aria-label': options[0][1] }, options.map(([v, t]) => h('option', { value: v, selected: (params.get(name) ?? '') === String(v) }, t)));
  const input = (name, placeholder, extra = {}) => h('input', { name, placeholder, 'aria-label': placeholder, value: params.get(name) || '', ...extra });
  const form = h('form', { class: 'filters', onsubmit: e => { e.preventDefault(); run(true); }, onchange: () => run(true) },
    input('q', 'Title, actor, character, year, service…', { class: 'q', type: 'search', oninput: () => { clearTimeout(form.t); form.t = setTimeout(() => run(true), 350); } }),
    h('details', { class: 'more-filters', open: innerWidth > 640 }, h('summary', {}, 'Filters'), h('div', {},
    h('input', { type: 'hidden', name: 'service', value: params.get('service') || '' }),
    select('type', [['', 'Movies and series'], ['movie', 'Movies'], ['tv', 'Series']]), select('anime', [['', 'Everything'], ['1', 'Anime only']]),
    select('genre', opt('Any genre', filters.genres.map(g => [g, g]))), input('actor', 'Actor'), input('director', 'Director'),
    input('yearFrom', 'From year', { type: 'number' }), input('yearTo', 'To year', { type: 'number' }), input('country', 'Country (e.g. US, KR)', { maxLength: 2 }),
    select('language', opt('Any language', filters.languages.map(l => [l, langName(l)]))),
    select('provider', opt('Any service', filters.providers.map(p => [p.id, p.name]))),
    select('available', [['', 'Any availability'], ['1', 'Available now']]), select('free', [['', 'Free and paid'], ['1', 'Free only']]), select('offer', [['', 'Any offer'], ['subscription', 'Subscription'], ['rent', 'Rent'], ['buy', 'Buy']]),
    select('kids', [['', 'All audiences'], ['1', 'Kids & family']]), select('age', [['', 'Any age rating'], ['0', 'All ages'], ['6', 'Up to 6'], ['9', 'Up to 9'], ['12', 'Up to 12'], ['16', 'Up to 16'], ['18', 'Up to 18']]), select('audio', [['', 'Dub and sub'], ['dub', 'English dub'], ['sub', 'Subtitled']]),
    select('playable', [['here', 'Plays right here first'], ['1', 'Full videos only'], ['0', 'Everything together']]), h('input', { type: 'hidden', name: 'trailer', value: params.get('trailer') || '' }), h('input', { type: 'hidden', name: 'long', value: params.get('long') || '' }), h('input', { type: 'hidden', name: 'soon', value: params.get('soon') || '' }), h('input', { type: 'hidden', name: 'gems', value: params.get('gems') || '' }),
    select('sort', [['', 'Relevance'], ['popularity', 'Popularity'], ['rating', 'Rating'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['name', 'A–Z']]))));
  if (!params.has('playable') && (params.get('service') || params.get('provider') || params.get('available') || params.get('offer'))) form.elements.playable.value = '0';
  for (const k of ['provider', 'offer', 'available']) form.elements[k].addEventListener('change', e => { if (e.target.value) form.elements.playable.value = '0'; });
  // What plays here comes first; episodes and titles on other services follow in their own sections.
  const extras = (data, query) => h('div', {},
    data.episodes?.length > 0 && h('section', { class: 'pad' }, h('h2', {}, 'Episodes'), h('div', { class: 'panel' }, data.episodes.map(e => h('a', { class: 'line', href: `#/title/${e.id}?season=${e.season}&episode=${e.episode}&play=1` },
      e.still && h('img', { class: 'still', src: `https://i.ytimg.com/vi/${e.still}/mqdefault.jpg`, alt: '', loading: 'lazy' }), h('div', { style: 'flex:1;min-width:160px' }, h('b', {}, e.name), h('div', { class: 'muted' }, e.title)), h('span', { class: 'btn small primary' }, '▶ Play'))))),
    data.other?.length > 0 && h('section', { class: 'elsewhere' }, h('h2', { class: 'pad' }, data.service ? `On ${data.service}` : 'On other services'), h('p', { class: 'pad muted' }, 'These open on the website of the service itself.'), h('div', { class: 'grid' }, data.other.map(t => card(t)))));
  let seq = 0, offset = 0;
  async function run(reset) {
    if (!location.hash.startsWith('#/search')) return; // the viewer already opened something else
    const n = ++seq;
    offset = reset ? 0 : offset + 40;
    const query = Object.fromEntries(Object.entries(formData(form)).filter(([, v]) => v));
    history.replaceState(null, '', `#/search?${new URLSearchParams(query)}`);
    const data = await api(`/search?${new URLSearchParams({ ...query, offset })}`).catch(e => ({ results: [], warning: e.message }));
    if (n !== seq) return;
    if (reset) results.replaceChildren(h('div', { class: 'grid' }), extras(data, query));
    results.querySelector('.more')?.remove();
    results.firstChild.append(...data.results.map(t => card(t)));
    if (data.warning) toast(data.warning);
    if (reset && !data.results.length) results.firstChild.replaceWith(h('p', { class: 'pad muted' }, query.playable !== '0' ? 'Nothing to play right here with this search.' : 'Nothing found. Change your search or filters.'));
    if (data.results.length === 40) {
      // Load the next page in the background before the viewer reaches the end.
      const more = h('div', { class: 'pad more' }, h('button', { onclick: () => run(false) }, 'Load more'));
      results.append(more);
      const watch = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting)) { watch.disconnect(); if (more.isConnected) run(false); } }, { rootMargin: '1200px' });
      watch.observe(more);
    }
  }
  await run(true);
  setTimeout(() => form.elements.q.focus(), 0);
  return page(h('h2', { class: 'pad' }, 'Search'), form, results);
}

const STATUS = { Released: 'Released', 'Post Production': 'Post-production', 'In Production': 'In production', Planned: 'Planned', 'Returning Series': 'Still running', Ended: 'Ended', Canceled: 'Canceled' };
const REGION = new Intl.DisplayNames(['en'], { type: 'region' });
const country = c => { try { return REGION.of(c); } catch { return c; } };

// Only facts the data source actually supplies are shown.
function factsList(t) {
  const f = t.facts, money = n => n && new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
  const facts = [['Writers', f.writers.join(', ')], ['Music', f.music.join(', ')], ['Studio', f.studios.join(', ')], ['Network', f.networks.join(', ')],
    ['Country', (t.countries || '').split(',').filter(Boolean).map(country).join(', ')], ['Status', STATUS[f.status] || f.status], ['Budget', money(f.budget)],
    ['Box office', money(f.revenue)], ['Votes', t.votes ? t.votes.toLocaleString('en-GB') : null]].filter(x => x[1]);
  return facts.length > 0 && h('div', {}, h('h2', {}, 'Details'), h('dl', { class: 'facts' }, facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))));
}

function photoViewer(t, index) {
  const image = h('img', {});
  const show = i => { index = (i + t.photos.length) % t.photos.length; image.onerror = () => { image.onerror = null; image.src = t.photos[index].thumb; }; image.src = t.photos[index].full; image.alt = `Photo ${index + 1} of ${t.photos.length} from ${t.name}`; };
  const d = h('dialog', { class: 'viewer', onclose: () => d.remove(), onkeydown: e => { if (e.key === 'ArrowLeft') show(index - 1); if (e.key === 'ArrowRight') show(index + 1); } }, image,
    h('div', { class: 'actions' }, h('button', { onclick: () => show(index - 1) }, '‹ Previous'), h('button', { onclick: () => show(index + 1) }, 'Next ›'), h('button', { onclick: () => d.close() }, 'Close')));
  show(index); document.body.append(d); d.showModal();
}

const CONTENT = { film: 'Film', feature: 'Full film', episode: 'Episode', season: 'Full season', clip: 'Clip', trailer: 'Trailer', video: 'Video' };
const licence = text => { const [, name, url] = text.match(/^(.*?)(?: · )?(https?:\/\/\S+)$/) || [, text]; return url ? h('a', { href: url, target: '_blank', rel: 'noopener', style: 'text-decoration:underline' }, name || 'Creative Commons', ' ↗') : text; };

export async function titlePage(id, { go, params, refresh }) {
  const t = await takeTitle(id);
  const inList = name => t.lists.includes(name);
  const toggle = (name, on, off) => h('button', { onclick: guard(async () => { await api(`/lists/${name}/${t.id}`, { method: inList(name) ? 'DELETE' : 'PUT' }); refresh(); }) }, inList(name) ? on : off);
  const play = source => playNow(t, source, { onClose: () => go(`#/title/${t.id}`, true) });
  const playTrailer = () => play({ kind: 'youtube', url: t.trailer, trailer: true, season: 0, episode: 0 });
  const kidsProfile = state.me.profile.kids || state.me.profile.maxAge < 99;

  // Downloading is only offered for sources whose licence allows it.
  const downloadButton = (source, big) => {
    if (!source?.downloadable) return null;
    const idle = `⬇ ${big ? 'Download' : `Download ${source.quality || ''}`} ${source.size ? `(${bytes(source.size)})` : ''}`, key = downloads.keyFor(source);
    const b = h('button', { class: big ? '' : 'small', onclick: guard(async () => {
      if (downloads.active.has(key)) return go('#/downloads');
      try { await downloads.download(t, source); toast('Download ready'); } catch (e) { if (e.name !== 'AbortError') throw e; } finally { draw(); }
    }) }, idle);
    const draw = async () => {
      if (b.dataset.shown && !b.isConnected) return downloads.listeners.delete(draw);
      if (b.isConnected) b.dataset.shown = '1';
      const i = await downloads.item(key);
      b.disabled = !!i?.done;
      b.textContent = i?.done ? '✓ Downloaded' : downloads.waiting.has(key) ? '⬇ Source busy, trying again…' : downloads.active.has(key) ? `⬇ ${i?.size ? Math.floor(i.received / i.size * 100) : 0}% downloaded` : i?.received ? '⬇ Resume download' : idle;
    };
    downloads.listeners.add(draw); draw();
    return b;
  };

  const asked = params?.get('episode') && t.sources.find(s => s.season === +params.get('season') && s.episode === +params.get('episode'));
  const main = asked || t.sources.find(s => s.episode === (t.progress[0]?.episode ?? s.episode) && s.season === (t.progress[0]?.season ?? s.season)) || t.sources[0];
  // One tap downloads a quality that looks fine on a phone without filling it up.
  const light = [...t.sources].filter(s => s.downloadable && !s.episode).sort((a, b) => Math.abs((parseInt(a.quality) || 480) - 480) - Math.abs((parseInt(b.quality) || 480) - 480))[0];
  const episodes = h('div');
  const seasons = t.seasons.length ? t.seasons : [...new Set(t.sources.filter(s => s.season).map(s => s.season))].map(n => ({ number: n, name: `Season ${n}` }));
  const showSeason = guard(async n => {
    const list = await api(`/titles/${t.id}/seasons/${n}`);
    episodes.replaceChildren(...list.map(e => {
      const src = t.sources.find(s => s.season === n && s.episode === e.number);
      return h('div', { class: 'line' }, e.still && h('img', { class: 'still', src: e.still, alt: '', loading: 'lazy' }),
        h('div', { style: 'flex:1;min-width:200px' }, h('b', {}, `${e.number}. ${e.name}`), h('div', { class: 'muted' }, [e.air_date, e.runtime && `${e.runtime} min`].filter(Boolean).join(' · ')), h('div', { class: 'about' }, e.overview)),
        src && h('div', { class: 'actions' }, h('span', { class: 'badge' }, CONTENT[src.content] || 'Video'), h('button', { class: 'primary small', onclick: () => play(src) }, '▶ Play'), downloadButton(src)));
    }));
  });
  const firstSeason = main?.season || seasons[0]?.number;
  if (t.type === 'tv' && seasons.length) await showSeason(firstSeason);

  if ((main || t.trailer) && params?.get('play')) { history.replaceState(null, '', `#/title/${t.id}`); setTimeout(() => main ? play(main) : playTrailer(), 0); }
  return page(
    h('div', { class: 'hero', bg: t.backdrop || '' }, h('div', { style: 'display:flex;gap:24px;align-items:flex-end;max-width:900px;flex-wrap:wrap' },
      h('div', { style: t.poster?.includes('i.ytimg.com') ? 'width:260px' : 'width:170px' }, poster(t)),
      h('div', { style: 'flex:1;min-width:260px' }, h('h1', {}, t.name), t.originalName && t.originalName !== t.name && h('div', { class: 'muted' }, t.originalName),
        t.tagline && h('i', {}, t.tagline),
        meta(t.releaseDate || t.year, t.runtime && `${t.runtime} min`, t.rating && `★ ${t.rating.toFixed(1)}`,
          t.certification && h('span', { class: 'badge' }, `Rated ${t.certification}`), t.kids && h('span', { class: 'badge free', title: 'Chosen for children by CineHub. This is not an official age rating.' }, 'Kids pick'), main && h('span', { class: 'badge' }, t.clips ? 'Clips and trailers' : t.type === 'movie' ? CONTENT[main.content] : t.part ? `▶ ${t.part} episode${t.part > 1 ? 's' : ''}` : main.content === 'season' ? 'Full season' : 'Episodes'), t.genres.join(' · ')),
        h('div', { class: 'actions' },
          !main && h('a', { class: 'btn', href: '#where', onclick: e => { e.preventDefault(); document.getElementById('where').scrollIntoView({ behavior: 'smooth' }); } }, 'Not in this app: see where to watch'),
          main && h('button', { class: 'primary', onclick: () => play(main) }, t.progress.length ? '▶ Continue watching' : '▶ Play'),
          t.type === 'movie' && downloadButton(light, true),
          t.trailer && h('button', { class: main ? '' : 'primary', onclick: playTrailer }, '▶ Trailer'),
          toggle('watchlist', '✓ In My List', '+ My List'), toggle('favorites', '♥ Favorite', '♡ Favorite'), h('button', { onclick: () => collectionDialog(t) }, '+ Collection'),
          main && h('button', { onclick: guard(async () => { const { code } = await api('/party', { method: 'POST', body: { titleId: t.id, sourceId: main.id } }); go(`#/party/${code}`); }) }, 'Watch party'))))),
    h('div', { class: 'pad' },
      t.warning && h('p', { class: 'bad' }, t.warning),
      h('p', { style: 'max-width:800px' }, t.overview || 'No description available.'),
      t.directors && h('p', {}, h('span', { class: 'muted' }, t.type === 'tv' ? 'Created by: ' : 'Directed by: '), t.directors),

      main && t.part > 0 && h('p', { class: 'notice' }, `The publisher put ${t.part === 1 ? 'one episode' : `${t.part} episodes`} on YouTube for free. ${t.part === 1 ? 'It plays' : 'They play'} right here. For the other episodes, see “Where to watch” below.`),
      main && t.type === 'tv' && seasons.length > 0 && h('div', {}, h('h2', {}, 'Episodes'),
        h('select', { 'aria-label': 'Season', onchange: e => showSeason(+e.target.value) }, seasons.map(s => h('option', { value: s.number, selected: s.number === firstSeason }, s.name || `Season ${s.number}`))), episodes),
      t.photos.length > 0 && h('div', {}, h('h2', {}, 'Photos'), h('div', { class: 'photos' }, t.photos.map((p, i) =>
        h('button', { 'aria-label': `Photo ${i + 1} of ${t.name}, enlarge`, onclick: () => photoViewer(t, i) }, h('img', { src: p.thumb, alt: '', loading: 'lazy', onerror: e => { const other = p.thumb.replace('//upload.', '//thumb.'); if (e.target.src !== other) e.target.src = other; else e.target.parentNode.hidden = true; } }))))),

      h('h2', { id: 'where' }, `Where to watch (${t.region})`),
      h('div', { class: 'panel' },
        t.sources.filter(s => !s.episode).map(s => h('div', { class: 'line' }, h('div', {}, h('b', {}, `In this app · ${CONTENT[s.content] || 'Video'} · ${s.label || s.kind} ${s.quality || ''}`),
          h('div', { class: 'muted' }, 'Licence: ', licence(s.license)), h('div', { class: 'muted' }, `Audio: ${s.audio || 'not stated'} · Subtitles: ${s.subtitles.map(x => x.label).join(', ') || 'none'}`)),
          h('div', { class: 'actions' }, h('button', { class: 'primary small', onclick: () => play(s) }, '▶ Play'), downloadButton(s),
            s.downloadable && h('a', { class: 'btn small', href: downloads.fileLink(s), target: s.url.startsWith('https://upload.wikimedia.org/') ? '_blank' : null, rel: 'noopener', download: '' }, 'Save file to device')))),
        t.providers.map(p => h('div', { class: 'line' }, h('div', { style: 'display:flex;gap:10px;align-items:center' }, p.logo && h('img', { class: 'avatar', src: p.logo, alt: '' }),
          h('b', {}, p.name), h('span', { class: `badge${['free', 'ads'].includes(p.kind) ? ' free' : ''}` }, KIND[p.kind])),
          (p.link || p.website) && external(p.link || p.website, p.kind === 'page' ? `Open on ${p.name} ↗` : 'Go to service ↗', 'btn small'))),
        !t.providers.length && !t.sources.length && h('p', { class: 'muted' }, 'No legal service is known for this title yet. Try the search links below.'),
        t.providers.some(p => p.kind === 'page') && h('p', { class: 'muted' }, 'Title page: this service has or had a page for this title. Check there whether it is available in your country right now.'),
        t.providers.some(p => p.kind !== 'page') && h('p', { class: 'muted' }, 'Data from JustWatch via TMDB. Languages and subtitles differ per service; check them there. Outside services play in their own app or website.'),
        h('h3', {}, 'Search for this title on'), h('div', { class: 'actions' }, t.searchLinks.map(l => external(l.url, `${l.name} ↗`, 'btn small')))),
      (t.spoken.length > 0 || t.language) && h('p', { class: 'muted' }, t.language && `Original language: ${langName(t.language)}. `, t.spoken.length > 0 && `Spoken in the production: ${t.spoken.join(', ')}.`),

      factsList(t),

      !main && t.type === 'tv' && seasons.length > 0 && h('div', {}, h('h2', {}, 'Episodes'),
        h('select', { 'aria-label': 'Season', onchange: e => showSeason(+e.target.value) }, seasons.map(s => h('option', { value: s.number, selected: s.number === firstSeason }, s.name || `Season ${s.number}`))), episodes),
      reviews(t, kidsProfile), h('div', { class: 'actions' }, h('button', { class: 'small', onclick: () => reportDialog(t) }, 'Report a problem'), !kidsProfile && state.me.profiles.some(p => p.kids || p.maxAge < 99) && h('button', { class: 'small', onclick: () => blockDialog(t, state.me.profiles) }, 'Block for a kids profile')),
      t.cast.length > 0 && h('div', {}, h('h2', {}, 'Cast'), h('div', { class: 'cast' }, t.cast.map(c => h('div', {}, followButton('actor', c.name), h('a', { href: `#/search?${new URLSearchParams({ actor: c.name })}` },
        h('div', {}, c.photo && h('img', { src: c.photo, alt: '', loading: 'lazy' }), h('b', {}, c.name), h('div', { class: 'muted' }, c.character || '')))))))),
    t.credit && h('p', { class: 'pad muted' }, 'Data and photos: ', h('a', { href: t.credit.url, target: '_blank', rel: 'noopener' }, t.credit.name)),
    t.similar.length > 0 && row(main ? 'More like this' : 'Watch these right here instead', t.similar));
}

export async function libraryPage() {
  const d = await api('/library');
  const sections = [['Continue Watching', d.continue], ['New Episodes', d.new], ...d.collections.map(c => [c.name, c.items]), ['My List', d.watchlist], ['Favorites', d.favorites], ['Watch history', d.history]].filter(s => s[1].length);
  return page(h('h1', { class: 'pad' }, 'My List'), sections.map(([t, items]) => row(t, items)),
    !sections.length && h('p', { class: 'pad muted' }, 'Add titles with “+ My List”.'), await tastes(),
    d.history.length > 0 && h('div', { class: 'pad' }, h('button', { class: 'danger small', onclick: guard(async () => { if (confirm('Clear your watch history?')) { await api('/history', { method: 'DELETE' }); location.reload(); } }) }, 'Clear history')));
}

export async function downloadsPage(_, { go }) {
  const list = h('div', { class: 'panel' }), storage = h('p', { class: 'muted' });
  const maxAge = state.me?.profile?.maxAge ?? +localStorage.getItem('maxAge') ?? 99;
  async function draw() {
    if (!list.isConnected && list.dataset.drawn) return downloads.listeners.delete(draw);
    const items = (await downloads.list()).filter(i => maxAge >= 99 || (i.age !== null && i.age !== undefined && i.age <= maxAge));
    list.replaceChildren(...items.map(i => h('div', { class: 'line' }, h('div', { style: 'flex:1;min-width:200px' },
      h('b', {}, i.name + (i.episode ? ` · S${i.season} E${i.episode}` : '')),
      h('div', { class: 'muted' }, i.done ? `${bytes(i.size)} · ${i.quality || ''}` : `${bytes(i.received)} of ${bytes(i.size)}${downloads.waiting.has(i.key) ? ' · source busy, trying again' : downloads.active.has(i.key) ? '' : ' · paused'}`),
      !i.done && h('div', { class: 'bar' }, h('i', { style: `width:${i.size ? i.received / i.size * 100 : 0}%` }))),
      h('div', { class: 'actions' },
        i.done && h('button', { class: 'primary small', onclick: guard(() => playOffline(i, go)) }, '▶ Play'),
        !i.done && !downloads.active.has(i.key) && h('button', { class: 'small', onclick: guard(async () => { const t = await api(`/titles/${i.titleId}`); const s = t.sources.find(x => x.id === i.sourceId); if (!s?.downloadable) throw new Error('This source is no longer available'); await downloads.download(t, s); }) }, 'Resume'),
        downloads.active.has(i.key) && h('button', { class: 'small', onclick: () => downloads.pause(i.key) }, 'Pause'),
        h('button', { class: 'danger small', onclick: guard(() => downloads.remove(i.key)) }, i.done ? 'Delete' : 'Cancel')))));
    if (!items.length) list.replaceChildren(h('p', { class: 'muted' }, 'No downloads yet. Only titles whose licence allows it have a download button.'));
    list.dataset.drawn = 1;
    const est = await navigator.storage?.estimate?.();
    const total = items.reduce((n, i) => n + i.received, 0);
    storage.textContent = (total ? `Downloaded: ${bytes(total)}` : '') + (est ? `${total ? ' · ' : ''}Free for this app: ${bytes(est.quota - est.usage)}` : '');
  }
  downloads.listeners.add(draw);
  await draw();
  const auto = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: downloads.settings[key], onchange: e => { downloads.settings[key] = e.target.checked; } }), label);
  return page(h('div', { class: 'pad' }, h('h1', {}, 'Downloads'), storage, auto('deleteWatched', 'Delete automatically after watching'),
    auto('nextEpisode', 'Download the next episode automatically'), list, state.me?.profile && await downloadHistory()));
}

async function playOffline(i, go) {
  const source = { id: i.sourceId, season: i.season, episode: i.episode, kind: 'mp4', url: '', subtitles: [], quality: i.quality };
  const saved = JSON.parse(localStorage.getItem('pending') || '[]').filter(p => p.titleId === i.titleId);
  const live = await api(`/titles/${i.titleId}`).catch(() => null);
  await openPlayer({ id: i.titleId, name: i.name, progress: live?.progress || saved, sources: [source] }, source, { offline: i, onClose: () => go('#/downloads', true) });
}

/* ---------- account and profiles ---------- */
export function authPage(mode, { reload, go, token }) {
  const error = h('div', { class: 'bad', role: 'alert' });
  const titles = { login: 'Sign in', register: 'Create account', forgot: 'Forgot password', reset: 'New password' };
  const password = h('input', { name: 'password', type: 'password', required: true, minLength: 8, autocomplete: mode === 'login' ? 'current-password' : 'new-password' });
  const google = state.me.google && ['login', 'register'].includes(mode);
  const form = h('form', { class: 'form', onsubmit: async e => {
    e.preventDefault(); error.textContent = '';
    const body = formData(e.target);
    try {
      if (mode === 'reset') body.token = token;
      await api(`/${mode}`, { method: 'POST', body });
      if (mode === 'forgot') { error.textContent = 'If this address is known, a reset link has been sent.'; return; }
      if (mode === 'reset') { toast('Password changed'); return go('#/login'); }
      location.hash = '#/'; await reload();
    } catch (err) { error.textContent = err.message; }
  } }, h('div', { class: 'brand' }, state.me.site), h('h2', {}, titles[mode]),
  google && [h('a', { class: 'btn google', href: '/api/google/start' }, h('img', { src: '/icons/google.svg', alt: '', width: 18 }), 'Continue with Google'), h('div', { class: 'or' }, 'or with email')],
  mode !== 'reset' && field('Email address', { name: 'email', type: 'email', required: true, autocomplete: 'email' }),
mode !== 'forgot' && [h('label', {}, 'Password (at least 8 characters)', password), h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { password.type = e.target.checked ? 'text' : 'password'; } }), 'Show password')],
  h('button', { class: 'primary' }, titles[mode]), error,
  mode === 'login' ? [h('a', { href: '#/forgot', class: 'muted' }, 'Forgot password?'), state.me.registration && h('a', { href: '#/register' }, 'Create a new account')]
    : h('a', { href: '#/login' }, 'Back to sign in'));
  return h('div', { class: 'gate' }, h('div', { class: 'wall', 'aria-hidden': 'true' }, (state.me.wall || []).map(src => h('img', { src, alt: '' }))), form);
}

const AGES = [[99, 'Everything, also 18+'], [16, 'Up to 16'], [14, 'Up to 14'], [12, 'Up to 12'], [9, 'Up to 9'], [6, 'Up to 6'], [0, 'All-ages titles only']];
const readImage = file => new Promise((ok, bad) => {
  if (!file) return ok(null);
  const img = new Image();
  img.onload = () => { const c = h('canvas', { width: 160, height: 160 }); const s = Math.min(img.width, img.height); c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 160, 160); URL.revokeObjectURL(img.src); ok(c.toDataURL('image/jpeg', 0.85)); };
  img.onerror = () => bad(new Error('This is not a valid image'));
  img.src = URL.createObjectURL(file);
});

function editProfile(p, reload) {
  let chosen = null;
  const picks = h('div', { class: 'picks' }, AVATARS.map(([face, color]) => h('button', { type: 'button', 'aria-label': `Avatar ${face}`, style: `background:${color}`, onclick: e => { chosen = emojiAvatar(face, color); [...picks.children].forEach(b => b.classList.toggle('on', b === e.currentTarget)); } }, face)));
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  dialog(p ? `Profile ${p.name}` : 'New profile', [
    field('Name', { name: 'name', value: p?.name || '', required: true, maxLength: 20 }),
    h('label', {}, 'Choose an avatar', picks), h('label', {}, 'Or your own photo', file), field('Or choose a color', { name: 'color', type: 'color', value: p?.avatar?.startsWith('#') ? p.avatar : '#ffb224' }),
    field('Kids profile (own home page, only titles for up to 12)', { name: 'kids', type: 'checkbox', checked: p?.kids }),
    field('Age limit', { name: 'maxAge', options: AGES, value: p?.maxAge ?? 99 }),
    field('Screen time per day', { name: 'dailyMinutes', options: [[0, 'No limit'], [30, '30 minutes'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours'], [180, '3 hours']], value: p?.dailyMinutes ?? 0 }),
    field('Open this kids profile by itself after signing in', { name: 'autostart', type: 'checkbox', checked: p?.autostart }),
    field(p?.hasPin ? 'New PIN (empty = keep)' : 'PIN (optional, 4 digits)', { name: 'pin', type: 'password', inputMode: 'numeric', maxLength: 4 }),
    p?.hasPin && field('Current PIN', { name: 'currentPin', type: 'password' }),
    p?.hasPin && field('Remove PIN', { name: 'removePin', type: 'checkbox' })
  ], 'Save', async d => {
    const image = await readImage(file.files[0]);
    const body = { ...d, avatar: image || chosen || (p?.avatar?.startsWith('data:') && d.color === '#ffb224' ? p.avatar : d.color) };
    await api(p ? `/profiles/${p.id}` : '/profiles', { method: p ? 'PUT' : 'POST', body });
    await reload();
  });
}

export function profilesPage(_, { reload }) {
  const me = state.me;
  const locked = me.profile && (me.profile.kids || me.profile.maxAge < 99);
  const select = guard(async (p, body = {}) => {
    try { await api(`/profiles/${p.id}/select`, { method: 'POST', body }); location.hash = '#/'; await reload(); }
    catch (e) {
      const need = e.message.includes('PIN') ? 'pin' : e.message.includes('account password') ? 'password' : null;
      if (!need || body[need]) throw e;
      dialog(e.message, [field(need === 'pin' ? 'PIN' : 'Account password', { name: need, type: 'password', required: true })], 'Open', async d => {
        await api(`/profiles/${p.id}/select`, { method: 'POST', body: d }); location.hash = '#/'; await reload();
      });
    }
  });
  return h('div', { class: 'pad', style: 'text-align:center;padding-top:8vh' }, h('h1', {}, 'Who’s watching?'),
    h('div', { style: 'display:flex;gap:24px;justify-content:center;flex-wrap:wrap;margin:30px 0' },
      me.profiles.map(p => h('div', {}, h('button', { style: 'background:none;flex-direction:column', onclick: () => select(p) }, avatar(p, true), p.name, p.kids && h('span', { class: 'badge' }, 'Kids')),
        !locked && h('div', {}, h('button', { class: 'small', onclick: () => editProfile(p, reload) }, 'Edit'), (p.kids || p.maxAge < 99) && h('a', { class: 'btn small', href: `#/activity/${p.id}` }, 'Activity'),
          me.profiles.length > 1 && h('button', { class: 'small danger', onclick: guard(async () => { if (confirm(`Delete profile ${p.name}?`)) { await api(`/profiles/${p.id}`, { method: 'DELETE' }); await reload(); } }) }, '✕'))))),
    h('label', { style: 'max-width:260px;margin:0 auto 20px' }, 'Text and picture size', h('select', { onchange: e => { textSize.value = e.target.value; } },
      [['1', 'Normal'], ['1.15', 'Large'], ['1.3', 'Extra large']].map(([v, t]) => h('option', { value: v, selected: v === textSize.value }, t)))),
    h('label', { style: 'max-width:260px;margin:0 auto 20px' }, 'Colors', h('select', { onchange: e => { theme.value = e.target.value; } }, [['dark', 'Black'], ['light', 'Light']].map(([v, t]) => h('option', { value: v, selected: v === theme.value }, t)))),
    me.mail && !me.verified && h('p', { class: 'muted' }, 'Your email address is not confirmed yet. ', h('button', { class: 'small', onclick: guard(async () => { await api('/verify/send', { method: 'POST' }); toast('Email sent'); }) }, 'Send the link again')),
    !locked && me.profiles.length < 5 && h('button', { onclick: () => editProfile(null, reload) }, '+ Add profile'),
    h('div', { class: 'actions', style: 'justify-content:center' }, installButton(),
      h('button', { onclick: guard(async () => { await api('/logout', { method: 'POST' }); localStorage.removeItem('owner'); location.hash = '#/login'; await reload(); }) }, 'Sign out'),
      !locked && h('button', { class: 'danger', onclick: () => dialog('Delete account permanently', [field('Password', { name: 'password', type: 'password' })], 'Delete my account', async d => { await api('/account', { method: 'DELETE', body: d }); location.reload(); }) }, 'Delete account')));
}
