// Canvas history persistence (round 2). One JSON index plus one file per image source buffer.
// Dir: $G2_CANVAS_HISTORY_DIR or ~/.config/g2-canvas/history (0700, files 0600). Atomic writes (tmp + rename).
// Image files are immutable (named by item id), written once; orphans are removed on every save.
import { mkdirSync, chmodSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { imageBlocks } from './deliver.mjs';

const INDEX = 'history.json';
const POSITION = 'position.json'; // last view position {id, page, ts} (round 3 nav: resume where you were)
const ID_RE = /^c[0-9a-z]{4,40}$/;
const IMG_RE = /^c[0-9a-z]{4,40}(-[pi]\d{1,2})?\.img$/;
export const MAX_W = 1152, MAX_H = 576;
const KEEP_ORIGINAL_BYTES = 400 * 1024;

export function historyDir(override) {
  return override || process.env.G2_CANVAS_HISTORY_DIR || join(homedir(), '.config/g2-canvas/history');
}

/** Downscale an image source buffer for storage (<= 1152x576 contain, or enough for cover). Returns a Buffer, or null if it cannot be decoded. */
export async function prepareImage(buf, { mode = 'photo', fit = 'contain' } = {}) {
  let napi;
  try { napi = await import('@napi-rs/canvas'); } catch { return null; }
  let img;
  try { img = await napi.loadImage(buf); } catch { return null; }
  const w = img.width, h = img.height;
  if (!(w > 0 && h > 0)) return null;
  const s = fit === 'cover' ? Math.min(1, Math.max(MAX_W / w, MAX_H / h)) : Math.min(1, MAX_W / w, MAX_H / h);
  const isPngLike = buf[0] === 0x89 && buf[1] === 0x50; // PNG
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (s >= 1 && buf.length <= KEEP_ORIGINAL_BYTES && (isPngLike || isJpeg)) return buf; // small PNG/JPEG: keep as is
  const tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
  if (tw * th > 4096 * 4096) return null;
  const c = napi.createCanvas(tw, th);
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = true;
  try { g.imageSmoothingQuality = 'high'; } catch {}
  g.drawImage(img, 0, 0, tw, th);
  const photo = !['bitmap', 'flat'].includes(mode) || !isPngLike; // line art kept lossless only if it came as PNG
  try { return photo ? await c.encode('jpeg', 85) : await c.encode('png'); } catch { return null; }
}

export function createStore(dir, log = () => {}) {
  function ensure() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch {}
  }
  function atomicWrite(file, data) {
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try { writeFileSync(tmp, data, { mode: 0o600 }); renameSync(tmp, file); }
    catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
  }

  /** -> items (oldest..newest) with imageBuffer restored where the file exists. */
  function load() {
    let j;
    try { j = JSON.parse(readFileSync(join(dir, INDEX), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') log(`canvas: history load failed: ${String(e.message).slice(0, 120)}`); return []; }
    const items = [];
    for (const m of Array.isArray(j?.items) ? j.items : []) {
      if (!m || typeof m !== 'object' || !ID_RE.test(String(m.id)) || typeof m.kind !== 'string' || !Number.isFinite(m.ts)) continue;
      const it = { ...m };
      const restore = (o) => {
        const f = o._img; delete o._img;
        if (typeof f !== 'string' || !IMG_RE.test(f)) return;
        try { o.imageBuffer = readFileSync(join(dir, f)); } catch { /* missing image: renderer shows its placeholder */ }
      };
      restore(it);
      if (it.kind === 'deck' && Array.isArray(it.pages)) it.pages = it.pages.map((p) => { const q = { ...p }; restore(q); return q; });
      try { for (const b of imageBlocks(it)) restore(b); } catch { /* malformed new-kind item: shown without pictures */ }
      items.push(it);
    }
    items.sort((a, b) => a.ts - b.ts);
    return items;
  }

  /** Write the index and any new image files; remove orphans. -> total bytes of the stored history. */
  function save(items) {
    ensure();
    const keep = new Set([INDEX]);
    const imgOut = (o, name) => {
      if (!Buffer.isBuffer(o.imageBuffer)) return undefined;
      const p = join(dir, name);
      if (!existsSync(p)) atomicWrite(p, o.imageBuffer);
      keep.add(name);
      return name;
    };
    const strip = (o) => { const c = { ...o }; delete c.imageBuffer; delete c.imageDropped; return c; };
    const meta = items.map((it) => {
      if (['message', 'artifact', 'app'].includes(it.kind)) { // nested pictures: deep copy without buffers, one file each
        const m = JSON.parse(JSON.stringify(it, (k, v) => (k === 'imageBuffer' || k === 'imageDropped' ? undefined : v)));
        const src = imageBlocks(it), dst = imageBlocks(m);
        src.forEach((b, i) => { const n = imgOut(b, `${it.id}-i${i}.img`); if (n && dst[i]) dst[i]._img = n; });
        return m;
      }
      const m = strip(it);
      const n = imgOut(it, `${it.id}.img`); if (n) m._img = n;
      if (it.kind === 'deck' && Array.isArray(it.pages)) m.pages = it.pages.map((p, i) => { const q = strip(p); const pn = imgOut(p, `${it.id}-p${i}.img`); if (pn) q._img = pn; return q; });
      return m;
    });
    atomicWrite(join(dir, INDEX), JSON.stringify({ v: 1, saved: Date.now(), items: meta }));
    let total = 0;
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (!keep.has(f)) { if (IMG_RE.test(f) || f.includes('.tmp-')) { try { unlinkSync(p); } catch {} } continue; }
      try { total += statSync(p).size; } catch {}
    }
    return total;
  }

  /** Last view position (round 3 nav): {id, page, ts} or null. Never content. */
  function loadPosition() {
    try {
      const j = JSON.parse(readFileSync(join(dir, POSITION), 'utf8'));
      if (!j || typeof j !== 'object' || !Number.isFinite(j.ts)) return null;
      const id = j.id === null ? null : String(j.id);
      if (id !== null && !ID_RE.test(id)) return null;
      return { id, page: Number.isInteger(j.page) && j.page >= 0 ? j.page : 0, ts: j.ts };
    } catch (e) { if (e.code !== 'ENOENT') log(`canvas: position load failed: ${String(e.message).slice(0, 120)}`); return null; }
  }
  function savePosition(pos) {
    ensure();
    atomicWrite(join(dir, POSITION), JSON.stringify({ v: 1, id: pos.id ?? null, page: pos.page | 0, ts: pos.ts }));
  }

  return { dir, load, save, loadPosition, savePosition };
}
