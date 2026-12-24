// YouTube stills: fetch a low-resolution copy of a video with yt-dlp, find the frames that matter
// (scene changes, spread over the video or a time window), and return them as glasses image cards.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const YTDLP = process.env.YTDLP_BIN || '/opt/homebrew/bin/yt-dlp';
const FFMPEG = process.env.FFMPEG_BIN || '/opt/homebrew/bin/ffmpeg';
const FFPROBE = process.env.FFPROBE_BIN || '/opt/homebrew/bin/ffprobe';

function run(cmd, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; if (out.length > 4e6) out = out.slice(-4e6); });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('close', (code) => { clearTimeout(t); code === 0 ? resolve({ out, err }) : reject(new Error(`${cmd} exit ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`)); });
  });
}

const fmt = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(r).padStart(2, '0')}`; };

/**
 * target: a YouTube URL or a search phrase. opts: {count=6, start, end} (seconds).
 * Returns { title, url, duration, stills: [{path, t, label}] , dir } — caller removes dir when done.
 */
export async function youtubeStills(target, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'g2yt-'));
  try { return await stillsInto(dir, target, opts); } catch (e) { cleanup(dir); throw e; } // a failed run must not leave the video behind
}
async function stillsInto(dir, target, opts) {
  const count = Math.max(1, Math.min(12, opts.count || 6));
  const isUrl = /^https?:\/\//i.test(String(target).trim());
  const query = isUrl ? String(target).trim() : `ytsearch1:${String(target).trim()}`;

  // Metadata first (title, duration, chapters, resolved URL).
  const meta = JSON.parse((await run(YTDLP, ['-J', '--no-playlist', '--no-warnings', query], 60000)).out.trim().split('\n').pop());
  const info = meta.entries ? meta.entries[0] : meta;
  if (!info) throw new Error('no video found');
  const duration = Number(info.duration || 0);
  const start = Math.max(0, Number(opts.start ?? 0));
  const end = Math.min(duration || Infinity, Number(opts.end ?? (duration || 600)));
  if (!(end > start)) throw new Error('empty time window');

  // Low-res, video-only, size-capped. (YouTube rejects ffmpeg range downloads, so the window is cut locally.)
  const dlArgs = ['--no-playlist', '--no-warnings', '-f', 'bv*[height<=240]/bv*[height<=360]/b[height<=360]/worst',
    '--max-filesize', '400M', '-o', join(dir, 'v.%(ext)s'), info.webpage_url || query];
  await run(YTDLP, dlArgs, 240000);
  const file = readdirSync(dir).map((f) => join(dir, f)).find((f) => /^v\./.test(f.split('/').pop()) && statSync(f).size > 0);
  if (!file) throw new Error('download produced no file');

  // Scene-change timestamps (relative to the clip).
  let scenes = [];
  try {
    const r = await run(FFMPEG, ['-hide_banner', '-ss', String(start), '-to', String(end), '-i', file, '-vf', "select='gt(scene,0.30)',showinfo", '-an', '-f', 'null', '-'], 180000);
    scenes = [...r.err.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
  } catch { /* fall back to even spacing */ }
  const clipLen = end - start;
  // Pick `count` timestamps: chapters if present in the window, else scene changes spread evenly, else even spacing.
  let picks = [];
  const chapters = (info.chapters || []).filter((c) => c.start_time >= start && c.start_time < end);
  if (chapters.length >= Math.min(3, count)) {
    picks = chapters.slice(0, count).map((c) => ({ t: c.start_time - start + Math.min(3, (c.end_time - c.start_time) / 3), label: c.title }));
  } else {
    const slot = clipLen / count;
    for (let i = 0; i < count; i++) {
      const lo = i * slot, hi = (i + 1) * slot;
      const inSlot = scenes.filter((s) => s >= lo + 0.5 && s < hi);
      picks.push({ t: inSlot.length ? inSlot[0] + 0.4 : lo + slot / 2 });
    }
  }
  const stills = [];
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i]; const out = join(dir, `s${i}.png`);
    await run(FFMPEG, ['-v', 'error', '-y', '-ss', String(Math.max(0, start + p.t)), '-i', file, '-frames:v', '1', out], 60000);
    stills.push({ path: out, t: start + p.t, label: `${fmt(start + p.t)}${p.label ? ' ' + p.label : ''}` });
  }
  return { title: info.title || 'video', url: info.webpage_url || String(target), duration, stills, dir };
}

export function cleanup(dir) { try { rmSync(dir, { recursive: true, force: true }); } catch {} }
