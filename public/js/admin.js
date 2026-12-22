import { h, api, toast, guard, field, formData, dialog, bytes } from './ui.js';

const when = t => t ? new Date(t).toLocaleString('en-GB') : '—';
const table = (heads, rows) => h('div', { class: 'tablewrap' }, h('table', {}, h('tr', {}, heads.map(x => h('th', {}, x))), rows.map(r => h('tr', {}, r.map(c => h('td', {}, c))))));
const btn = (text, fn, cls = '') => h('button', { class: `small ${cls}`, onclick: guard(fn) }, text);
const call = (path, method, body) => api(`/admin${path}`, { method, body });
const KINDS = [['free', 'Free'], ['ads', 'Free with ads'], ['subscription', 'Subscription'], ['rent', 'Rent'], ['buy', 'Buy']];

function uploadDialog(titleId, done) {
  const file = h('input', { type: 'file', accept: 'video/*,.mkv', required: true }), bar = h('i', { style: 'width:0%' });
  dialog('Upload video', [h('label', {}, 'Video file', file), field('Why may you show this video? (own work, licence, permission)', { name: 'license', required: true }),
    field('Season (series)', { name: 'season', type: 'number' }), field('Episode', { name: 'episode', type: 'number' }), field('Allow downloads', { name: 'downloadable', type: 'checkbox' }), h('div', { class: 'bar' }, bar)], 'Upload', d => new Promise((ok, bad) => {
    const f = file.files[0], x = new XMLHttpRequest();
    x.open('POST', `/api/admin/upload?${new URLSearchParams({ titleId, name: f.name, license: d.license, season: d.season, episode: d.episode, downloadable: d.downloadable ? 1 : 0 })}`);
    x.setRequestHeader('x-requested-with', 'app');
    x.upload.onprogress = e => { bar.style.width = `${e.loaded / e.total * 100}%`; };
    x.onerror = () => bad(new Error('Upload failed'));
    x.onload = () => { if (x.status < 300) { toast('Uploaded. Converting and upscaling runs in the background.'); done(); ok(); } else { let m; try { m = JSON.parse(x.responseText).error; } catch { /* no body */ } bad(new Error(m || 'Upload failed')); } };
    x.send(f);
  }));
}

function subtitleDialog(id) {
  const file = h('input', { type: 'file', accept: '.srt,.vtt', required: true });
  dialog('Add subtitles', [h('label', {}, 'Subtitle file (.srt or .vtt)', file), field('Language code', { name: 'lang', value: 'en' }), field('Name', { name: 'label', value: 'English' })], 'Add', async d => {
    await call(`/sources/${id}/subtitles`, 'PUT', { ...d, text: await file.files[0].text() }); toast('Subtitles added');
  });
}

function sourceDialog(titleId, done) {
  dialog('Add video source', [
    field('Title ID', { name: 'titleId', type: 'number', value: titleId || '', required: true }),
    field('Type', { name: 'kind', options: [['mp4', 'MP4 file'], ['hls', 'HLS stream (.m3u8)'], ['youtube', 'YouTube embed (official channel)']] }),
    field('Address (https or YouTube link)', { name: 'url', required: true }),
    field('Licence or permission (required)', { name: 'license', required: true, placeholder: 'e.g. CC BY 4.0, public domain, own recording' }),
    field('Aanbieder/label', { name: 'label' }), field('Quality', { name: 'quality', placeholder: '1080p' }), field('Audio languages', { name: 'audio' }),
    field('Subtitles: one per line as  language|name|https address (.vtt or .srt)', { name: 'subs', type: 'textarea', rows: 3 }),
    field('Season (series)', { name: 'season', type: 'number' }), field('Episode', { name: 'episode', type: 'number' }),
    field('Intro starts (seconds)', { name: 'introStart', type: 'number' }), field('Intro ends', { name: 'introEnd', type: 'number' }),
    field('The licence allows downloading (MP4 only)', { name: 'downloadable', type: 'checkbox' })
  ], 'Add', async d => {
    d.subtitles = d.subs.split('\n').filter(Boolean).map(l => { const [lang, label, url] = l.split('|').map(x => x?.trim()); return { lang, label, url }; });
    const r = await call('/sources', 'POST', d);
    toast(r.status === 'ok' ? 'Source added and reachable' : 'Source added, but the check failed');
    done();
  });
}

const tabs = {
  async overview(draw) {
    const [s, status] = await Promise.all([call('/stats'), call('/status')]);
    const names = { users: 'Users', profiles: 'Profiles', movies: 'Movies', series: 'Series', anime: 'Anime', sources: 'Active sources', brokenSources: 'Broken sources', pendingSources: 'Off / to review', downloads: 'Downloads', hoursWatched: 'Hours watched', playableMovies: 'Movies that play here', playableSeries: 'Series that play here', episodes: 'Episodes and videos', trailers: 'Trailers', kidsTitles: 'Kids titles', providers: 'Services', activeWeek: 'Profiles active this week', errorsToday: 'Errors today', reports: 'Reports this week' };
    return [h('div', { class: 'stats' }, Object.entries(names).map(([k, v]) => h('div', { class: 'panel' }, h('b', {}, s[k]), v))),
      h('h3', {}, 'Server and database'), h('p', {}, `Database: ${s.database === 'ok' ? 'healthy' : s.database} (${bytes(s.dbBytes)}) · running for ${Math.floor(s.uptime / 3600)} h ${Math.floor(s.uptime / 60) % 60} min · memory ${bytes(s.memoryBytes)} · Node ${s.node}`),
      h('h3', {}, 'API-status'), table(['Service', 'Status', 'Detail', 'ms'], status.map(x => [x.name, h('span', { class: x.ok ? 'good' : 'bad' }, x.ok ? 'OK' : 'Problem'), x.detail, x.ms ?? '—'])),
      h('h3', {}, 'Catalogue'), h('p', {}, s.open.running ? `Free catalogue: ${s.open.step} · ${s.open.titles} titles` : `Free catalogue updated: ${when(s.open.finished)}`), h('p', {}, s.sync.running ? `Busy: ${s.sync.done}/${s.sync.total} (${s.sync.errors} errors)` : `Last TMDB sync: ${when(s.sync.finished)}`),
      h('div', { class: 'actions' }, btn('Sync now', async () => { await call('/sync', 'POST'); toast('Started'); draw(); }), btn('Refresh', draw), btn('Check all links', async () => { const r = await call('/check-all', 'POST'); toast(`${r.checked} checked, ${r.broken} broken`); draw(); })),
      h('h3', {}, 'Most watched'), table(['Title', 'Profiles'], s.topWatched.map(t => [t.name, t.viewers]))];
  },
  async users(draw) {
    const list = await call('/users');
    return [table(['E-mail', 'Role', 'Profiles', 'Last sign-in', 'Actions'], list.map(u => [u.email + (u.blocked ? ' (blocked)' : ''), u.role, u.profiles, when(u.last_login), h('div', { class: 'actions' },
      btn(u.blocked ? 'Unblock' : 'Block', async () => { await call(`/users/${u.id}`, 'PUT', { blocked: !u.blocked }); draw(); }),
      btn(u.role === 'admin' ? 'Make user' : 'Make admin', async () => { await call(`/users/${u.id}`, 'PUT', { role: u.role === 'admin' ? 'user' : 'admin' }); draw(); }),
      btn('Reset link', async () => { const r = await call(`/users/${u.id}/reset`, 'POST'); prompt('Give this link (valid for 1 hour) to the user:', r.link); }),
      btn('Delete', async () => { if (confirm(`${u.email}: delete?`)) { await call(`/users/${u.id}`, 'DELETE'); draw(); } }, 'danger'))]))];
  },
  async content(draw, q = '') {
    const list = await call(`/titles?q=${encodeURIComponent(q)}`);
    return [h('form', { class: 'actions', onsubmit: e => { e.preventDefault(); draw(e.target.q.value); } }, h('input', { name: 'q', value: q, placeholder: 'Search catalogue' }), h('button', {}, 'Search'),
      h('button', { type: 'button', onclick: () => dialog('Add own title', [field('Name', { name: 'name', required: true }), field('Type', { name: 'type', options: [['movie', 'Movie'], ['tv', 'Series']] }), field('Year', { name: 'year', type: 'number' }), field('Poster (https)', { name: 'poster' }), field('Age rating (empty = unknown)', { name: 'age', type: 'number' }), field('Description', { name: 'overview', type: 'textarea' })], 'Add', async d => { await call('/titles', 'POST', d); draw(d.name); }) }, '+ Own title')),
    table(['ID', 'Title', 'Type', 'Year', 'Age', 'Sources', 'Actions'], list.map(t => [t.id, h('a', { href: `#/title/${t.id}` }, t.name), t.type, t.year, t.certification, t.sources, h('div', { class: 'actions' },
      btn(t.hidden ? 'Show' : 'Hide', async () => { await call(`/titles/${t.id}`, 'PUT', { hidden: !t.hidden }); draw(q); }),
      btn(t.featured ? 'Unfeature' : 'Feature', async () => { await call(`/titles/${t.id}`, 'PUT', { featured: !t.featured }); draw(q); }),
      btn(t.kids === null ? 'Kids: no' : `Kids: ${t.kids}+`, () => dialog(`Kids pick: ${t.name}`, [h('p', { class: 'muted' }, 'Your own choice, shown as “Kids pick”. The official age rating is not changed.'), field('Suitable from', { name: 'kids', value: t.kids ?? '', options: [['', 'Not a kids pick'], [0, 'All ages'], [6, '6'], [9, '9'], [12, '12']] })], 'Save', async d => { await call(`/titles/${t.id}`, 'PUT', { kids: d.kids === '' ? null : +d.kids }); draw(q); })),
      btn('+ Source', () => sourceDialog(t.id, () => draw(q))), btn('⬆ Upload', () => uploadDialog(t.id, () => draw(q))),
      btn('+ Service', async () => { const providers = await call('/providers'); if (!providers.length) throw new Error('Add a service first'); dialog(`Availability: ${t.name}`, [field('Service', { name: 'providerId', options: providers.map(p => [p.id, p.name]) }), field('Kind', { name: 'kind', options: KINDS }), field('Official link', { name: 'link', type: 'url', required: true })], 'Save', d => call('/availability', 'POST', { ...d, titleId: t.id })); }),
      t.source === 'tmdb' && btn('Refresh', async () => { await call(`/titles/${t.id}/refresh`, 'POST'); toast('Refreshed'); draw(q); }),
      btn('Delete', async () => { if (confirm(`${t.name}: delete?`)) { await call(`/titles/${t.id}`, 'DELETE'); draw(q); } }, 'danger'))]))];
  },
  async sources(draw) {
    const list = await call('/sources');
    const results = h('div');
    return [h('p', { class: 'muted' }, 'Only enable sources whose rights you have checked.'),
      h('div', { class: 'actions' }, btn('+ Source', () => sourceDialog(null, draw)), btn('Check all', async () => { const r = await call('/check-all', 'POST'); toast(`${r.broken} of ${r.checked} broken`); draw(); })),
      table(['Title', 'Type', 'Licence', 'Status', 'Actions'], list.map(s => [`${s.title}${s.episode ? ` S${s.season}A${s.episode}` : ''} ${s.quality || ''}`, s.kind,
        /^https?:/.test(s.license) ? h('a', { href: s.license, target: '_blank', rel: 'noopener' }, s.license) : s.license,
        h('span', { class: s.status === 'ok' ? 'good' : s.status === 'broken' ? 'bad' : 'muted' }, `${s.status}${s.active ? '' : ' · off'}`), h('div', { class: 'actions' },
        btn(s.active ? 'Disable' : 'Enable', async () => { await call(`/sources/${s.id}`, 'PUT', { active: !s.active }); draw(); }),
        s.kind === 'mp4' && btn(s.downloadable ? 'Download: on' : 'Download: off', async () => { await call(`/sources/${s.id}`, 'PUT', { downloadable: !s.downloadable }); draw(); }),
        btn('+ Subtitles', () => subtitleDialog(s.id)),
        btn('Check', async () => { await call(`/sources/${s.id}/check`, 'POST'); draw(); }),
        btn('Delete', async () => { await call(`/sources/${s.id}`, 'DELETE'); draw(); }, 'danger'))])),
      h('h3', {}, 'Import from Internet Archive (open licence)'),
      h('form', { class: 'actions', onsubmit: guard(async e => {
        e.preventDefault(); results.textContent = 'Searching…';
        const found = await call(`/archive?q=${encodeURIComponent(e.target.q.value)}`).catch(err => { results.textContent = ''; throw err; });
        results.replaceChildren(table(['Title', 'Year', 'Licence', ''], found.map(f => [h('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.title), f.year, f.license,
          f.imported ? 'Imported' : btn('Import', async () => { const r = await call('/archive', 'POST', { identifier: f.identifier }); toast(`${r.added} source(s) ready for review`); draw(); })])));
      }) }, h('input', { name: 'q', placeholder: 'Title (empty = popular feature films)' }), h('button', {}, 'Search')), results];
  },
  async providers(draw) {
    const [list, adapters] = await Promise.all([call('/providers'), call('/adapters')]);
    const roles = { metadata: 'Information', video: 'Video', link: 'Link only' };
    return [h('h3', {}, 'Connections'), h('p', { class: 'muted' }, '“Link only” means: this service offers no way to play its films elsewhere, so CineHub opens its own website.'),
      h('div', { class: 'actions' }, btn('Test all', async () => { toast('Testing…'); await Promise.all(adapters.map(a => call(`/adapters/${encodeURIComponent(a.id)}/check`, 'POST'))); draw(); })),
      table(['Name', 'Kind', 'Sign-in', 'Limit', 'Region', 'Titles', 'Health', 'Last sync', ''], adapters.map(a => [a.name, roles[a.role], a.auth, a.limit, a.region, a.items ?? '—', h('span', { class: a.health === 'ok' ? 'good' : a.health === 'problem' ? 'bad' : 'muted', title: a.detail || '' }, a.health + (a.checked ? ` · ${when(a.checked)}` : '')), when(a.synced),
        h('div', { class: 'actions' }, btn(a.enabled ? 'On' : 'Off', async () => { await call(`/adapters/${encodeURIComponent(a.id)}`, 'PUT', { enabled: !a.enabled }); draw(); }), btn('Test', async () => { await call(`/adapters/${encodeURIComponent(a.id)}/check`, 'POST'); draw(); }),
          a.syncs && btn('Sync', async () => { await call(`/adapters/${encodeURIComponent(a.id)}/sync`, 'POST'); toast('Started'); }))])),
      h('h3', {}, 'Services shown with titles'), h('div', { class: 'actions' }, btn('+ Service', () => dialog('Add service', [field('Name', { name: 'name', required: true }), field('Website (https)', { name: 'website', type: 'url', required: true })], 'Add', async d => { await call('/providers', 'POST', d); draw(); }))),
      table(['Name', 'Titles', 'Active'], list.map(p => [p.name, p.titles, btn(p.enabled ? 'On' : 'Off', async () => { await call(`/providers/${p.id}`, 'PUT', { enabled: !p.enabled }); draw(); })]))];
  },
  async homepage(draw) {
    const rows = await call('/rows');
    const edit = r => dialog(r ? 'Edit row' : 'New row', [field('Title', { name: 'title', value: r?.title || '', required: true }),
      field('Page', { name: 'page', options: [['home', 'Home'], ['movie', 'Movies'], ['tv', 'Series'], ['anime', 'Anime'], ['kids', 'Kids'], ['more', 'Other services']], value: r?.page }),
      field('Filter (JSON: type, genre, anime, language, sort, free, playable, yearTo…)', { name: 'query', type: 'textarea', value: r?.query || '{"type":"movie","sort":"popularity"}' }),
      field('Order', { name: 'position', type: 'number', value: r?.position ?? rows.length }), field('Visible', { name: 'enabled', type: 'checkbox', checked: r ? !!r.enabled : true })],
    'Save', async d => { await call(r ? `/rows/${r.id}` : '/rows', r ? 'PUT' : 'POST', d); draw(); });
    return [h('div', { class: 'actions' }, btn('+ Row / category', () => edit())), table(['#', 'Page', 'Title', 'Filter', ''], rows.map(r => [r.position, r.page, r.title + (r.enabled ? '' : ' (hidden)'), h('code', {}, r.query),
      h('div', { class: 'actions' }, btn('Edit', () => edit(r)), btn('Delete', async () => { await call(`/rows/${r.id}`, 'DELETE'); draw(); }, 'danger'))]))];
  },
  async settings(draw) {
    const s = await call('/settings');
    const labels = { tmdb_key: 'TMDB read token (optional: adds film posters and current local availability)', google_client_id: 'Google OAuth client ID', google_client_secret: 'Google OAuth client secret',
      smtp_host: 'SMTP server', smtp_port: 'SMTP port', smtp_user: 'SMTP user', smtp_pass: 'SMTP password', smtp_from: 'Sender address', public_url: 'Public address (https://…)',
      region: 'Region for availability', language: 'Metadata language', registration: 'Registration (open/closed)', upscale_to: 'Upscale uploads to (1080 or 2160; higher quality is kept as is)', sync_pages: 'Pages per list when syncing (20 titles per page, max 500)', sync_hours: 'Sync every … hours', site_name: 'Platform name' };
    return [h('form', { style: 'display:flex;flex-direction:column;gap:10px;max-width:520px', onsubmit: guard(async e => {
      e.preventDefault();
      const d = formData(e.target);
      // Empty secret fields mean "keep".
      for (const k of Object.keys(d)) if (s[k].secret && !d[k]) delete d[k];
      await call('/settings', 'PUT', d); toast('Saved'); draw();
    }) }, Object.entries(labels).map(([k, l]) => field(l, s[k].secret ? { name: k, type: 'password', placeholder: s[k].set ? 'set (empty = keep)' : 'not set', autocomplete: 'off' } : { name: k, value: s[k].value })),
    h('button', { class: 'primary' }, 'Save')), h('p', { class: 'muted' }, 'Secrets are stored encrypted and never sent back to the browser.')];
  },
  async logs() {
    const [logs, dl] = await Promise.all([call('/logs'), call('/downloads')]);
    return [h('h3', {}, 'Downloads'), table(['When', 'Account', 'Profile', 'Title', 'Quality'], dl.map(d => [when(d.created), d.email, d.profile, d.title, d.quality])),
      h('h3', {}, 'Log'), table(['When', 'Level', 'Area', 'Message'], logs.map(l => [when(l.at), h('span', { class: l.level === 'error' ? 'bad' : '' }, l.level), l.area, l.message]))];
  },
  async backups(draw) {
    const list = await call('/backups');
    return [h('div', { class: 'actions' }, btn('Create backup', async () => { await call('/backups', 'POST'); draw(); })),
      table(['File', 'Size', ''], list.map(b => [h('a', { href: `/api/admin/backups/${b.name}` }, b.name), bytes(b.size), btn('Restore', async () => { if (confirm('Go back to this backup at the next start of the server? The present data is kept as a file.')) { await call(`/backups/${b.name}/restore`, 'POST'); toast('Ready. Restart the server to restore this backup.'); } })])),
      h('p', { class: 'muted' }, 'Also keep data/secret.key: without it the saved API secrets cannot be read.')];
  }
};

export async function adminPage(tab = 'overview') {
  if (!tabs[tab]) tab = 'overview';
  const body = h('div');
  const draw = guard(async arg => body.replaceChildren(...await tabs[tab](draw, typeof arg === 'string' ? arg : undefined)));
  await draw();
  const names = { overview: 'Overview', users: 'Users', content: 'Movies and series', sources: 'Sources', providers: 'Services', homepage: 'Homepage', settings: 'APIs and settings', logs: 'Logs and downloads', backups: 'Backups' };
  return h('div', { class: 'pad' }, h('h1', {}, 'Admin'), h('div', { class: 'tabs' }, Object.entries(names).map(([k, v]) => h('a', { class: `btn${k === tab ? ' on' : ''}`, href: `#/admin/${k}` }, v))), body);
}
