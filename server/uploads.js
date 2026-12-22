// Owner uploads: stored locally, probed with ffprobe and, when below the target, upscaled with ffmpeg.
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, mkdirSync, statSync, unlinkSync, readFileSync } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DATA_DIR, get, run, now, log, setting } from './db.js';
import { fail } from './auth.js';

const DIR = join(DATA_DIR, 'uploads');
mkdirSync(DIR, { recursive: true });
const MAX = 20e9;
export const isUpload = url => /^upload:[\w-]+\.(mp4|webm)$/.test(url);
export const pathOf = url => join(DIR, url.slice(7));

const exec = (cmd, args) => new Promise((ok, bad) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err = (err + d).slice(-1500); });
  p.on('error', bad); p.on('close', code => code ? bad(new Error(err || `${cmd} exited with ${code}`)) : ok(out));
});
export const tools = await exec('ffprobe', ['-version']).then(() => exec('ffmpeg', ['-version'])).then(() => true, () => false);

const probe = async file => {
  const d = JSON.parse(await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const video = d.streams.find(s => s.codec_type === 'video');
  if (!video) throw new Error('No video track');
  return { height: video.height, codec: video.codec_name, duration: +d.format.duration, subs: d.streams.filter(s => s.codec_type === 'subtitle' && ['subrip', 'ass', 'mov_text', 'webvtt'].includes(s.codec_name)), format: d.format.format_name };
};

export async function receive(req, { titleId, license, name, season, episode, downloadable }) {
  if (!get('SELECT 1 FROM titles WHERE id=?', +titleId)) throw fail(404, 'Title not found');
  if (String(license || '').trim().length < 3) throw fail(400, 'State why you may show this video (own work, licence, permission)');
  const ext = String(name || '').match(/\.(mp4|m4v|webm|mkv|mov|avi)$/i)?.[1].toLowerCase();
  if (!ext) throw fail(400, 'Use an MP4, WebM, MKV, MOV or AVI file');
  if (!tools && !['mp4', 'm4v', 'webm'].includes(ext)) throw fail(400, 'Install ffmpeg on the server to upload this format, or use MP4');
  const id = randomBytes(12).toString('hex'), raw = join(DIR, `${id}.part`);
  let size = 0;
  const limit = new Transform({ transform(c, _, cb) { size += c.length; cb(size > MAX ? fail(413, 'The file is larger than 20 GB') : null, c); } });
  let info = null;
  try {
    await pipeline(req, limit, createWriteStream(raw));
    if (!size) throw fail(400, 'The file is empty');
    if (tools) info = await probe(raw).catch(() => { throw fail(400, 'This file is not a readable video'); });
  } catch (e) { try { unlinkSync(raw); } catch { /* nothing written */ } throw e; }
  const row = get(`INSERT INTO sources(title_id,season,episode,kind,url,label,quality,license,downloadable,active,status,size) VALUES(?,?,?,'mp4',?,'Upload',?,?,?,0,'processing',?) RETURNING id`,
    +titleId, +season | 0, +episode | 0, `upload:${id}.mp4`, info ? `${info.height}p` : 'Original', license.trim(), downloadable === '1' ? 1 : 0, size);
  queue = queue.then(() => process(row.id, id, raw, ext, info)).catch(e => { run(`UPDATE sources SET status='broken' WHERE id=?`, row.id); log('error', 'upload', e.message); });
  return { id: row.id };
}

let queue = Promise.resolve(); // one conversion at a time

async function process(sourceId, id, raw, ext, info) {
  const publish = (source, file, quality) => run(`UPDATE sources SET url=?,quality=?,size=?,status='ok',active=1,checked=? WHERE id=?`, `upload:${file}`, quality, statSync(join(DIR, file)).size, now(), source);
  if (!info) { const { renameSync } = await import('node:fs'); const file = `${id}.${ext === 'webm' ? 'webm' : 'mp4'}`; renameSync(raw, join(DIR, file)); return publish(sourceId, file, 'Original'); }
  const subtitles = [];
  for (const [i, s] of info.subs.entries()) {
    const out = join(DIR, `${id}-${i}.vtt`);
    try { await exec('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-map', `0:${s.index}`, out]); subtitles.push({ lang: s.tags?.language || 'und', label: s.tags?.title || s.tags?.language || `Subtitles ${i + 1}`, text: readFileSync(out, 'utf8') }); unlinkSync(out); }
    catch (e) { log('warn', 'upload', e.message); }
  }
  run('UPDATE sources SET subtitles=? WHERE id=?', JSON.stringify(subtitles), sourceId);
  const encode = (file, filter) => exec('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-map', '0:v:0', '-map', '0:a:0?', ...filter, '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', join(DIR, file)]);
  // Original quality: copied when browsers can play it, otherwise converted at the same size.
  const original = `${id}.mp4`;
  if (info.codec === 'h264') await exec('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', join(DIR, original)]);
  else await encode(original, ['-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2']);
  publish(sourceId, original, `${info.height}p`);
  const target = +setting('upscale_to') || 1080;
  if (info.height < target) {
    const file = `${id}-${target}.mp4`;
    await encode(file, ['-vf', `hqdn3d=1:1:3:3,scale=-2:${target}:flags=lanczos,unsharp=5:5:0.6`]);
    const s = get('SELECT * FROM sources WHERE id=?', sourceId);
    if (s) { const { id: up } = get(`INSERT INTO sources(title_id,season,episode,kind,url,label,quality,license,downloadable,subtitles) VALUES(?,?,?,'mp4','upload:','Upload · upscaled',?,?,?,?) RETURNING id`, s.title_id, s.season, s.episode, '', s.license, s.downloadable, s.subtitles); publish(up, file, `${target}p`); }
  }
  unlinkSync(raw);
  log('info', 'upload', `Upload ${sourceId} ready`);
}

export function removeFile(url) { if (isUpload(url)) try { unlinkSync(pathOf(url)); } catch { /* already gone */ } }

export function sendFile(req, res, url, filename) {
  const file = pathOf(url), { size } = statSync(file);
  const headers = { 'Content-Type': file.endsWith('.webm') ? 'video/webm' : 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
  if (filename) headers['Content-Disposition'] = `attachment; filename="${filename}"`;
  const m = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); } else start = Math.max(0, size - +m[2]);
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(headers['Content-Range'] ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
  pipeline(createReadStream(file, { start, end }), res).catch(() => {});
}
