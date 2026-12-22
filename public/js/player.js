import { h, api, clock, toast, forgetPages } from './ui.js';
import * as downloads from './downloads.js';
import { upscaler } from './upscale.js';

let cleanup = null;
export function closePlayer() { cleanup?.(); cleanup = null; }

const loadHls = () => window.Hls ? Promise.resolve() : new Promise((ok, bad) => document.head.append(h('script', { src: '/vendor/hls.min.js', onload: ok, onerror: bad })));
const same = (a, b) => a.season === b.season && a.episode === b.episode;

// Plays a source of `title`. With `offline` set, the video and subtitles come from the download library.
export async function openPlayer(title, source, { offline, onClose } = {}) {
  closePlayer();
  const root = h('div', { class: 'player' });
  const label = source.episode ? ` · S${source.season} E${source.episode}` : '';
  const top = h('div', { class: 'top' }, h('button', { onclick: () => onClose(), 'aria-label': 'Close' }, '✕ Close'), h('b', {}, title.name + label));
  document.body.append(root);
  let urls = [], hls = null, enhance = null, timers = [];
  const stop = () => { timers.forEach(clearTimeout); hls?.destroy(); enhance?.stop(); urls.forEach(u => URL.revokeObjectURL(u)); root.remove(); };
  cleanup = stop;

  if (source.kind === 'youtube') {
    top.lastChild.remove(); // YouTube shows the title itself
    top.style.cssText = 'top:auto;bottom:70px;background:none;right:auto';
    root.append(top, h('iframe', { src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(source.url)}?autoplay=1&rel=0`, allow: 'autoplay; fullscreen; encrypted-media; picture-in-picture', allowfullscreen: true, title: title.name }));
    return;
  }

  const video = h('video', { playsInline: true, autoplay: true });
  if (!offline && downloads.openHost(source.url)) video.crossOrigin = 'anonymous'; // keeps upscaling possible
  const variants = (title.sources || [source]).filter(s => same(s, source) && s.kind === source.kind);
  const playBtn = h('button', { 'aria-label': 'Play or pause', onclick: () => video.paused ? video.play() : video.pause() }, '⏸');
  const time = h('span', {}, '0:00 / 0:00');
  const seek = h('input', { type: 'range', class: 'timeline', min: 0, max: 1000, value: 0, 'aria-label': 'Timeline', oninput: () => { if (video.duration) video.currentTime = seek.value / 1000 * video.duration; } });
  const volume = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: video.volume, 'aria-label': 'Volume', style: 'width:90px', oninput: () => { video.volume = +volume.value; video.muted = false; } });
  const skip = d => () => { video.currentTime = Math.min(Math.max(video.currentTime + d, 0), video.duration || 0); };
  const subs = h('select', { 'aria-label': 'Subtitles', onchange: () => { localStorage.setItem('subs', subs.selectedOptions[0].dataset.lang || 'off'); applySubs(); } }, h('option', { value: '' }, 'Subtitles off'));
  // Captions are drawn by the app so they stay above the upscaled picture.
  const caption = h('div', { class: 'caption' });
  const showCues = () => { const t = video.textTracks[+subs.value]; caption.replaceChildren(...(subs.value === '' ? [] : [...(t?.activeCues || [])].map(c => h('span', {}, c.text.replace(/<[^>]*>/g, ''))))); };
  const applySubs = () => { [...video.textTracks].forEach((t, i) => { t.mode = String(i) === subs.value ? 'hidden' : 'disabled'; t.oncuechange = showCues; }); showCues(); };
  const enhanceMode = localStorage.getItem('upscale') ?? '1080';
  const state = h('span', { class: 'muted' });
  const upscale = h('select', { 'aria-label': 'Upscaling', onchange: () => { localStorage.setItem('upscale', upscale.value); enhance.set(+upscale.value); } },
    [['1080', 'Upscale: Auto 1080p'], ['2160', 'Upscale: 4K'], ['0', 'Upscale: Off']].map(([v, t]) => h('option', { value: v, selected: v === enhanceMode }, t)));
  const speed = h('select', { 'aria-label': 'Playback speed', onchange: () => { video.playbackRate = +speed.value; } }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(v => h('option', { value: v, selected: v === 1 }, `${v}×`)));
  enhance = upscaler(video, text => { if (state.textContent !== text) state.textContent = text; });
  const direct = s => !offline && downloads.openHost(s.url) ? s.url : !offline && s.kind === 'mp4' && new URL(s.url, location.href).origin !== location.origin ? `/api/stream/${s.id}` : s.url;
  const audio = h('select', { 'aria-label': 'Audio track', hidden: true });
  const quality = h('select', { 'aria-label': 'Video quality', hidden: true });
  const full = () => document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen ? root.requestFullscreen() : video.webkitEnterFullscreen?.();
  const next = (title.sources || []).filter(s => s.season > source.season || (s.season === source.season && s.episode > source.episode))[0];
  const playNext = () => openPlayer(title, next, { offline: false, onClose });
  const skipIntro = h('button', { class: 'floating primary', hidden: true, onclick: () => { video.currentTime = source.introEnd; } }, 'Skip intro');

  const controls = h('div', { class: 'controls' }, seek, playBtn,
    h('button', { onclick: skip(-10), 'aria-label': 'Back 10 seconds' }, '⟲ 10'), h('button', { onclick: skip(10), 'aria-label': 'Forward 10 seconds' }, '10 ⟳'),
    h('button', { onclick: () => { video.muted = !video.muted; }, 'aria-label': 'Mute or unmute' }, '🔊'), volume, time, h('span', { style: 'flex:1' }),
    state, subs, audio, quality, upscale, speed, next && h('button', { onclick: playNext }, 'Next episode ⏭'),
    document.pictureInPictureEnabled && h('button', { onclick: () => video.requestPictureInPicture().catch(() => toast('Picture-in-picture not available')) }, 'PiP'),
    h('button', { onclick: full }, 'Full screen'));
  root.append(video, enhance.canvas, caption, top, skipIntro, controls);

  const resume = title.progress?.find(p => same(p, source));
  let lastSaved = 0;
  const save = () => {
    if (!video.duration || !isFinite(video.duration)) return;
    const p = { titleId: title.id, season: source.season, episode: source.episode, position: video.currentTime, duration: video.duration, updated: Date.now() };
    title.progress = [p, ...(title.progress || []).filter(x => !same(x, p))];
    // Keep positions made while offline and send them later.
    api('/progress', { method: 'PUT', body: p }).catch(e => {
      if (!e.offline) return;
      const queue = JSON.parse(localStorage.getItem('pending') || '[]').filter(x => !(x.titleId === p.titleId && same(x, p)));
      localStorage.setItem('pending', JSON.stringify([...queue, { ...p, owner: downloads.owner() }]));
    });
  };

  const addTrack = (t, src) => {
    subs.append(h('option', { value: String(subs.options.length - 1) }, t.label));
    const el = h('track', { kind: 'subtitles', label: t.label, srclang: t.lang, src });
    video.append(el);
    // English subtitles are on by default; the viewer's own choice is remembered.
    subs.options[subs.options.length - 1].dataset.lang = t.lang;
    const wanted = localStorage.getItem('subs') || 'en';
    if (subs.value === '' && t.lang.slice(0, 2) === wanted.slice(0, 2)) { subs.value = String(subs.options.length - 2); applySubs(); }
  };
  const addQuality = (options, value, onchange) => {
    if (options.length < 2) return;
    quality.replaceChildren(...options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
    quality.hidden = false; quality.onchange = () => onchange(quality.value);
  };

  video.addEventListener('loadedmetadata', () => {
    enhance.set(+upscale.value); video.playbackRate = +speed.value;
    const at = video.dataset.at ? +video.dataset.at : resume && resume.position < resume.duration * 0.95 ? resume.position : 0;
    if (at > 0 && at < video.duration) video.currentTime = at;
    delete video.dataset.at;
  });
  const busy = on => () => root.classList.toggle('buffering', on);
  for (const e of ['loadstart', 'waiting', 'seeking']) video.addEventListener(e, busy(true));
  for (const e of ['playing', 'canplay', 'seeked', 'error']) video.addEventListener(e, busy(false));
  video.addEventListener('timeupdate', () => {
    time.textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
    if (video.duration) seek.value = video.currentTime / video.duration * 1000;
    skipIntro.hidden = !(source.introEnd && video.currentTime >= (source.introStart || 0) && video.currentTime < source.introEnd);
    if (Math.abs(video.currentTime - lastSaved) > 10) { lastSaved = video.currentTime; save(); }
  });
  video.addEventListener('play', () => { playBtn.textContent = '⏸'; });
  video.addEventListener('pause', () => { playBtn.textContent = '▶'; save(); });
  video.addEventListener('ended', () => {
    save(); downloads.watched(title, source);
    if (next && !offline) { toast('Next episode starts in 5 seconds'); timers.push(setTimeout(playNext, 5000)); }
  });
  video.addEventListener('click', () => playBtn.click());
  const tried = new Set();
  let retried = false, relayed = false;
  video.addEventListener('error', () => {
    // Straight from an open archive first, then through our own relay.
    if (!offline && !relayed && video.crossOrigin && source.id) { relayed = true; video.dataset.at = video.currentTime; video.src = `/api/stream/${source.id}`; return; }
    // If our own relay fails, play straight from the source; upscaling is then unavailable.
    if (!offline && !retried && video.src.includes('/api/stream/') && !source.url.startsWith('/')) { retried = true; video.removeAttribute('crossorigin'); upscale.value = '0'; enhance.set(0); video.dataset.at = video.currentTime; video.src = source.url; return; }
    const other = !offline && variants.find(v => v.id !== source.id && !tried.has(v.id) && tried.add(v.id));
    if (other) { video.crossOrigin = downloads.openHost(other.url) ? 'anonymous' : null; video.src = direct(other); return; }
    toast('This video cannot be played');
    if (!offline) api(`/report/${source.id}`, { method: 'POST' }).catch(() => {});
  });

  const wake = () => { root.classList.remove('idle'); clearTimeout(wake.t); wake.t = setTimeout(() => !video.paused && !controls.matches(':focus-within') && root.classList.add('idle'), 3500); timers.push(wake.t); };
  root.addEventListener('pointermove', wake); root.addEventListener('pointerdown', wake); wake();
  const keys = e => {
    if (['SELECT', 'INPUT'].includes(e.target.tagName)) return;
    const actions = { ' ': () => playBtn.click(), k: () => playBtn.click(), ArrowLeft: skip(-10), ArrowRight: skip(10), f: full, m: () => { video.muted = !video.muted; },
      ArrowUp: () => { video.volume = Math.min(1, video.volume + 0.1); }, ArrowDown: () => { video.volume = Math.max(0, video.volume - 0.1); }, Escape: () => !document.fullscreenElement && onClose() };
    if (actions[e.key]) { e.preventDefault(); actions[e.key](); wake(); }
  };
  document.addEventListener('keydown', keys);
  cleanup = () => { save(); forgetPages(); document.removeEventListener('keydown', keys); stop(); };

  if (offline) {
    const url = URL.createObjectURL(await downloads.blobFor(offline.key)); urls.push(url); video.src = url;
    for (const t of offline.subtitles) { const u = URL.createObjectURL(new Blob([t.text], { type: 'text/vtt' })); urls.push(u); addTrack(t, u); }
    return;
  }
  for (const t of source.subtitles) addTrack(t, t.src);
  if (source.kind === 'hls') await loadHls();
  if (!root.isConnected) return;
  // hls.js first: it offers quality and audio choices and allows upscaling. iPhones fall back to native HLS.
  if (source.kind === 'hls' && window.Hls.isSupported()) {
    hls = new window.Hls();
    hls.on(window.Hls.Events.MANIFEST_PARSED, () => addQuality([['-1', 'Automatic'], ...hls.levels.map((l, i) => [String(i), `${l.height}p`])], '-1', v => { hls.currentLevel = +v; }));
    hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, () => {
      if (hls.audioTracks.length < 2) return;
      audio.replaceChildren(...hls.audioTracks.map((t, i) => h('option', { value: i }, t.name || t.lang)));
      audio.hidden = false; audio.onchange = () => { hls.audioTrack = +audio.value; };
    });
    hls.on(window.Hls.Events.ERROR, (_, d) => d.fatal && toast('The stream cannot be reached'));
    hls.loadSource(source.url); hls.attachMedia(video);
  } else {
    video.src = direct(source);
    addQuality(variants.map(v => [String(v.id), v.quality || 'Standard']), String(source.id), id => {
      video.dataset.at = video.currentTime; video.src = direct(variants.find(v => String(v.id) === id));
    });
    // Native multi-audio is only exposed by some browsers (Safari).
    video.addEventListener('loadeddata', () => {
      const tracks = video.audioTracks;
      if (!tracks || tracks.length < 2) return;
      audio.replaceChildren(...[...tracks].map((t, i) => h('option', { value: i }, t.label || t.language || `Track ${i + 1}`)));
      audio.hidden = false; audio.onchange = () => [...tracks].forEach((t, i) => { t.enabled = i === +audio.value; });
    });
  }
}
