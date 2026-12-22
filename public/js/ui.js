// DOM helper: all dynamic text goes through text nodes, never through innerHTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'bg') el.style.backgroundImage = `url(${JSON.stringify(v)})`;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: { 'x-requested-with': 'app', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  } catch { throw Object.assign(new Error('No connection to the server'), { offline: true }); }
  const data = await res.json().catch(() => null);
  if (res.status === 423) window.dispatchEvent(new Event('timeup')); // screen time is used up
  if (!res.ok) throw Object.assign(new Error(data?.error || `Error ${res.status}`), { status: res.status });
  if (method !== 'GET') ahead = null; // fetched before this change, so out of date
  return data;
}

// Pages open at once from memory and are refreshed in the background.
const memory = new Map();
export function cachedApi(path) {
  const load = () => api(path).then(data => { memory.set(path, { data, at: Date.now() }); return data; });
  const hit = memory.get(path);
  if (!hit || Date.now() - hit.at > 10 * 60e3) return load();
  if (Date.now() - hit.at > 30e3) load().catch(() => {});
  return Promise.resolve(hit.data);
}
export const forgetPages = () => memory.clear();

// Resting on a card fetches its detail page ahead of the click.
let ahead = null, resting;
const prefetch = id => { if (ahead?.id !== id || Date.now() - ahead.at > 20e3) ahead = { id, at: Date.now(), data: api(`/titles/${id}`).catch(() => null) }; };
export async function takeTitle(id) {
  clearTimeout(resting); // a late prefetch would hold data from before the viewer's next action
  const hit = ahead; ahead = null;
  return hit && String(hit.id) === String(id) && Date.now() - hit.at < 20e3 && await hit.data || api(`/titles/${id}`);
}

// Text size chosen by the viewer, kept on this device.
export const textSize = {
  get value() { return localStorage.getItem('size') || '1'; },
  set value(v) { localStorage.setItem('size', v); this.apply(); },
  apply() { document.documentElement.style.zoom = this.value; }
};

// Pure black by default (saves power on OLED screens), light on request.
export const theme = {
  get value() { return localStorage.getItem('theme') || 'dark'; },
  set value(v) { localStorage.setItem('theme', v); this.apply(); },
  apply() { document.documentElement.classList.toggle('light', this.value === 'light'); }
};

let timer;
export function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message; t.classList.add('show');
  clearTimeout(timer); timer = setTimeout(() => t.classList.remove('show'), 3500);
}
export const guard = fn => async (...args) => { try { await fn(...args); } catch (e) { toast(e.message); } };

export const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : null;
export const external = (href, text, cls = 'btn') => h('a', { class: cls, href: safeUrl(href) || '#', target: '_blank', rel: 'noopener noreferrer' }, text);
export const bytes = n => !n ? '—' : n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.ceil(n / 1e6)} MB`;
export const clock = s => { s = Math.max(0, Math.floor(s || 0)); const m = Math.floor(s / 60) % 60, hr = Math.floor(s / 3600); return `${hr ? hr + ':' + String(m).padStart(2, '0') : m}:${String(s % 60).padStart(2, '0')}`; };

const tile = t => h('div', { class: 'poster text', style: `--h:${((t.id || 1) * 47) % 360}` }, h('b', {}, t.name), t.year && h('small', {}, t.year));
const facts = t => [t.year, t.rating ? `★ ${t.rating.toFixed(1)}` : null, t.episode ? `S${t.season} E${t.episode}` : null].filter(Boolean).join(' · ');
// A picture that fails to load is tried once more elsewhere and then becomes the title tile used when no free poster exists.
export const poster = (t, src = t.poster) => { if (!src) return tile(t); const img = h('img', { class: `poster${isWide(src) ? ' land' : ''}`, src, alt: t.name, loading: 'lazy', decoding: 'async', onerror: () => { const other = img.src.replace('//upload.wikimedia.org/', '//thumb.wikimedia.org/').replace('/maxresdefault.jpg', '/hqdefault.jpg'); if (other !== img.src) img.src = other; else img.replaceWith(tile(t)); } }); return img; };
// Pictures of videos are wide, posters are tall. A picture is never cut to the other shape: the rest is filled with a blurred copy.
const isWide = src => /\bi\.ytimg\.com\//.test(src || '');
const blur = src => h('img', { class: 'blur', src: src.replace('/maxresdefault.jpg', '/mqdefault.jpg'), alt: '', loading: 'lazy', decoding: 'async', onerror: e => e.target.remove() });
const art = (t, wide) => { const src = wide && t.backdrop || t.poster; return src && isWide(src) !== !!wide && !(wide && t.backdrop) ? [blur(src), poster(t, src), !wide && h('b', { class: 'cap' }, t.name)] : [poster(t, src)]; };
// The label says what really happens after a tap: a whole video, clips, only a trailer, or another website.
const tag = t => t.playable ? h('i', { class: 'free-tag' }, t.clips ? '▶ CLIPS' : t.part ? `▶ ${t.part} EPISODE${t.part > 1 ? 'S' : ''}` : '▶ PLAY') : t.trailer ? h('i', { class: 'free-tag trailer' }, '▶ TRAILER') : h('i', { class: 'free-tag else' }, t.soon ? 'COMING SOON' : 'OTHER SITE ↗');
export const card = (t, rank, wide) => h('a', { class: `card${typeof rank === 'number' ? ' ranked' : ''}${wide ? ' wide' : ''}`, href: `#/title/${t.id}`,
  onpointerenter: e => { clearTimeout(resting); if (e.pointerType === 'mouse') resting = setTimeout(() => prefetch(t.id), 150); }, onpointerleave: () => clearTimeout(resting) },
  typeof rank === 'number' && h('b', { class: 'rank', 'aria-label': `Number ${rank + 1}` }, rank + 1),
  h('div', { class: 'art' }, art(t, wide), tag(t), h('div', { class: 'over' }, h('strong', {}, t.name), h('small', {}, facts(t)), h('small', {}, (t.genres || []).slice(0, 2).join(' · ')))),
  t.percent !== undefined && h('div', { class: 'bar' }, h('i', { style: `width:${t.percent}%` })),
  h('span', {}, t.name), h('small', {}, t.note || facts(t)));
export function strip(items) {
  const track = h('div', { class: 'strip' }, items);
  const move = d => () => track.scrollBy({ left: d * track.clientWidth * 0.85, behavior: 'smooth' });
  return h('div', { class: 'rail' }, h('button', { class: 'arrow left', 'aria-label': 'Previous titles', onclick: move(-1) }, '‹'), track,
    h('button', { class: 'arrow right', 'aria-label': 'Next titles', onclick: move(1) }, '›'));
}
export const row = (title, items, more, ranked) => h('section', { class: 'row' }, h('h2', { class: 'pad' }, title, more && h('a', { class: 'all', href: more }, 'See all ›')),
  strip(items.map((t, i) => card(t, ranked ? i : null, !ranked && items.filter(x => isWide(x.poster)).length > items.length / 2))));
export const grid = items => h('div', { class: 'grid' }, items.map(t => card(t)));

export function field(label, props) {
  const input = props.options ? h('select', { name: props.name }, props.options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(props.value ?? '') }, t)))
    : h(props.type === 'textarea' ? 'textarea' : 'input', { ...props, type: props.type === 'textarea' ? null : props.type || 'text' });
  if (props.type === 'checkbox') return h('label', { class: 'check' }, input, label);
  return h('label', {}, label, input);
}

export function formData(form) {
  const out = {};
  for (const el of form.elements) if (el.name) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  return out;
}

export function dialog(title, fields, submitText, onSubmit) {
  const error = h('div', { class: 'bad' });
  const d = h('dialog', { onclose: () => d.remove() }, h('form', { onsubmit: async e => {
    e.preventDefault();
    try { await onSubmit(formData(e.target)); d.close(); } catch (err) { error.textContent = err.message; }
  } }, h('h3', {}, title), fields, error,
  h('div', { class: 'actions' }, h('button', { class: 'primary' }, submitText), h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'))));
  document.body.append(d); d.showModal();
  return d;
}
