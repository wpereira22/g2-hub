// Image pipeline for the G2 glasses display.
//
// The G2 shows 576x288 pixels in 16 levels of green (the SDK converts images to 4-bit gray).
// One image container is at most 288x144, so a full-screen picture is sent as a grid of tiles.
// Pipeline: any image / URL -> ffmpeg (fit, grayscale) -> auto-levels -> dither -> tiles -> PNG.
import { spawn } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { homedir } from 'node:os';

export const SCREEN_W = 576;
export const SCREEN_H = 288;
export const TILE_MAX_W = 288;
export const TILE_MAX_H = 144;
const FFMPEG = process.env.FFMPEG_BIN || '/opt/homebrew/bin/ffmpeg';
const MAX_DOWNLOAD = 30 * 1024 * 1024;
// The display's brightness saturates around level 8 of 15 (measured with a gradient in the official
// simulator, which mirrors the glasses' conversion): everything above looks like full green.
// So photos are tone-mapped into 0..TONE_CEIL of the range, where each level still looks different.
export const TONE_CEIL = Number(process.env.G2_TONE_CEIL || 0.55);

function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exit ${code}: ${err.trim()}`)));
    if (input) child.stdin.end(input); else child.stdin.end();
  });
}

/** Read a source (local path, ~/path, http(s) URL, data: URL, or Buffer) into a Buffer or a path ffmpeg can open. */
async function resolveSource(source) {
  if (Buffer.isBuffer(source)) return { stdin: source };
  const s = String(source || '').trim();
  if (!s) throw new Error('image source required');
  if (s.startsWith('data:')) {
    const comma = s.indexOf(',');
    if (comma < 0) throw new Error('bad data URL');
    return { stdin: Buffer.from(s.slice(comma + 1), s.slice(0, comma).includes(';base64') ? 'base64' : 'utf8') };
  }
  if (/^https?:\/\//i.test(s)) {
    const res = await fetch(s, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'g2-bridge/0.2 (personal smart-glasses display; node fetch)' } });
    if (!res.ok) throw new Error(`download HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_DOWNLOAD) throw new Error('image too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD) throw new Error('image too large');
    return { stdin: buf };
  }
  return { path: s.startsWith('~/') ? homedir() + s.slice(1) : s };
}

/** Decode, fit into w x h and convert to 8-bit gray. fit: 'contain' (letterbox) | 'cover' (crop). seek: seconds, for videos. */
export async function loadGray(source, w, h, { fit = 'contain', seek = null } = {}) {
  const src = await resolveSource(source);
  const vf = fit === 'cover'
    ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
    : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`;
  const args = ['-v', 'error'];
  if (seek != null) args.push('-ss', String(seek));
  args.push('-i', src.path || 'pipe:0', '-frames:v', '1', '-vf', `${vf},format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1');
  const px = await run(FFMPEG, args, src.stdin);
  if (px.length !== w * h) throw new Error(`decoded ${px.length} bytes, expected ${w * h}`);
  return new Uint8Array(px);
}

/** Stretch contrast so the 1st..99th percentile spans the full range (small displays need punch). */
export function autoLevels(px, { gamma = 1 } = {}) {
  const hist = new Uint32Array(256);
  for (const v of px) hist[v]++;
  const n = px.length; let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.01) { hi = i; break; } }
  if (hi - lo < 16) return px;
  const out = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) {
    let t = (px[i] - lo) / (hi - lo);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    out[i] = Math.round(Math.pow(t, gamma) * 255);
  }
  return out;
}

/** Floyd-Steinberg dither to `levels` evenly spaced gray levels (16 = what the G2 shows, 2 = pure 1-bit). */
export function dither(px, w, h, levels = 16) {
  const buf = new Float32Array(px);
  const out = new Uint8Array(px.length);
  const step = 255 / (levels - 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const old = buf[i];
      const q = Math.max(0, Math.min(255, Math.round(old / step) * step));
      out[i] = q;
      const e = old - q;
      if (x + 1 < w) buf[i + 1] += e * 7 / 16;
      if (y + 1 < h) {
        if (x > 0) buf[i + w - 1] += e * 3 / 16;
        buf[i + w] += e * 5 / 16;
        if (x + 1 < w) buf[i + w + 1] += e * 1 / 16;
      }
    }
  }
  return out;
}

/**
 * Ordered (Bayer 4x4) dither to `levels` gray levels. A regular pattern instead of error-diffusion
 * speckle: steadier on a small display and far more compressible, so it crosses Bluetooth faster.
 */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export function orderedDither(px, w, h, levels = 16) {
  const out = new Uint8Array(px.length);
  const step = 255 / (levels - 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const t = (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5; // -0.5..0.5
    out[i] = Math.max(0, Math.min(255, Math.round(px[i] / step + t) * step));
  }
  return out;
}

/** Quantize without dithering (clean for line art, text, UI). */
export function posterize(px, levels = 16) {
  const step = 255 / (levels - 1);
  return px.map((v) => Math.round(Math.round(v / step) * step));
}

// ---------- minimal PNG encoder (8-bit grayscale) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function encodePngGray(px, w, h) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; Buffer.from(px.buffer, px.byteOffset + y * w, w).copy(raw, y * (w + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Split an area into a grid of tiles no larger than 288x144 (equal sizes). */
export function tileGrid(w, h) {
  const cols = Math.ceil(w / TILE_MAX_W), rows = Math.ceil(h / TILE_MAX_H);
  if (w % cols || h % rows) throw new Error(`area ${w}x${h} does not split evenly into ${cols}x${rows} tiles`);
  return { cols, rows, tw: w / cols, th: h / rows };
}
export function cutTile(px, w, x0, y0, tw, th) {
  const out = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) out.set(px.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + tw), y * tw);
  return out;
}

/**
 * Render a source into glasses tiles.
 * opts.mode: 'photo' (16-level ordered dither, default) | 'diffuse' (16-level Floyd-Steinberg, finest detail, slowest)
 *           | 'bitmap' (1-bit dither) | 'flat' (16 levels, no dither, for UI/line art)
 * opts.area: {x,y,w,h} on the 576x288 screen (default full screen).
 * Returns { area, tiles: [{x,y,w,h,raw(base64 gray8)}], preview: Buffer(PNG of the whole area) }.
 */
export async function renderForGlasses(source, opts = {}) {
  const area = opts.area || { x: 0, y: 0, w: SCREEN_W, h: SCREEN_H };
  let px = opts.gray || await loadGray(source, area.w, area.h, { fit: opts.fit || 'contain', seek: opts.seek ?? null });
  if (opts.invert) px = px.map((v) => 255 - v);
  if (opts.levels !== false) px = autoLevels(px, { gamma: opts.gamma ?? 1 });
  const mode = opts.mode || 'photo';
  if (mode !== 'bitmap') { const k = opts.toneCeil ?? TONE_CEIL; px = px.map((v) => Math.round(v * k)); }
  px = mode === 'bitmap' ? orderedDither(px, area.w, area.h, 2)
    : mode === 'flat' ? posterize(px, 16)
    : mode === 'diffuse' ? dither(px, area.w, area.h, 16)
    : orderedDither(px, area.w, area.h, 16);
  const { cols, rows, tw, th } = tileGrid(area.w, area.h);
  const tiles = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const t = cutTile(px, area.w, c * tw, r * th, tw, th);
    // raw: 8-bit gray pixels, row-major (what the SDK expects; it LZ4-compresses them for Bluetooth).
    tiles.push({ x: area.x + c * tw, y: area.y + r * th, w: tw, h: th, raw: Buffer.from(t).toString('base64') });
  }
  return { area, tiles, preview: encodePngGray(px, area.w, area.h) };
}
