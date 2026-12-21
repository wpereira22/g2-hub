// Canvas renderer: drawing surface, glasses levels, dither patterns, tiles, hashes, cost estimate.
// Everything is drawn on one 576x288 canvas in "visible levels" 0..8 (0 = black = see-through,
// 8 = full green), then cut into tiles. Every output pixel is a multiple of 17 (gray4 level * 17):
// raw gray8 values 1..15 are read by the host as gray4 levels (near-black lights up), and some
// byte prefixes are taken for image magic numbers; multiples of 17 avoid both.
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';

export const W = 576, H = 288;
export const M = 24; // outer margin, matches the design lab

// Register each weight as its own family (the .ttc faces are split out: napi-rs ignores CSS weight
// inside one collection). Done once per process, survives hot reloads.
if (!globalThis.__canvasFaces) {
  const { splitTTC } = await import('./ttc.mjs' + new URL(import.meta.url).search);
  for (const f of ['HelveticaNeue.ttc', 'Avenir Next.ttc']) {
    try { for (const [name, buf] of Object.entries(splitTTC('/System/Library/Fonts/' + f))) if (!/Italic|Condensed/.test(name)) GlobalFonts.register(buf, name); } catch { /* font missing: canvas falls back */ }
  }
  globalThis.__canvasFaces = true;
}
export const THIN = 'thin';   // Helvetica Neue: 100 UltraLight, 200 Thin, 300 Light, 400 Regular, 500 Medium
export const SANS = 'sans';   // Avenir Next: 300 UltraLight, 400 Regular, 500 Medium, 600 DemiBold, 700 Bold
const FACE = {
  thin: { 100: 'HelveticaNeue-UltraLight', 200: 'HelveticaNeue-Thin', 300: 'HelveticaNeue-Light', 400: 'HelveticaNeue', 500: 'HelveticaNeue-Medium', 700: 'HelveticaNeue-Bold' },
  sans: { 300: 'AvenirNext-UltraLight', 400: 'AvenirNext-Regular', 500: 'AvenirNext-Medium', 600: 'AvenirNext-DemiBold', 700: 'AvenirNext-Bold' },
};
export function face(weight, fam) { const t = FACE[fam] || FACE.sans; const k = Object.keys(t).map(Number).reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a)); return t[k]; }

// Visible level (0..8) -> drawing gray. Output is re-quantized in levels() below.
export const lv = (n) => { const v = Math.round(Math.max(0, Math.min(8, n)) / 8 * 255); return `rgb(${v},${v},${v})`; };
// Drawing gray -> gray4 level*17. Level 8 (full) is sent as 15*17 = 255 so it stays full even
// if the real glasses saturate later than the simulator; 1..7 map to gray4 1..7 (each looks different).
const OUT = new Uint8Array(256);
for (let v = 0; v < 256; v++) { const l = Math.round(v / 255 * 8); OUT[v] = l >= 8 ? 255 : l * 17; }

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export class Surface {
  constructor() {
    this.c = createCanvas(W, H);
    this.g = this.c.getContext('2d');
    this.g.fillStyle = '#000'; this.g.fillRect(0, 0, W, H);
    this.pats = {};
  }
  font(size, weight = 500, fam = SANS) { this.g.font = `${size}px "${face(weight, fam)}"`; }
  measure(s, size, weight = 500, fam = SANS) { this.font(size, weight, fam); return this.g.measureText(s).width; }
  text(s, x, y, size, l = 8, weight = 500, fam = SANS, align = 'left') {
    const g = this.g; this.font(size, weight, fam); g.fillStyle = lv(l); g.textAlign = align; g.textBaseline = 'alphabetic';
    g.fillText(s, x, y); return g.measureText(s).width;
  }
  /** Truncate s with an ellipsis so it is at most max px wide. */
  fit(s, max, size, weight = 500, fam = SANS) {
    this.font(size, weight, fam); const g = this.g;
    if (g.measureText(s).width <= max) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.measureText(s.slice(0, mid).trimEnd() + '…').width <= max) lo = mid; else hi = mid - 1; }
    return s.slice(0, lo).trimEnd() + '…';
  }
  wrap(s, max, size, weight = 500, fam = SANS) {
    this.font(size, weight, fam); const g = this.g, out = []; let cur = ''; s = String(s).slice(0, 400);
    for (const word of s.split(/\s+/).filter(Boolean)) {
      const t = cur ? cur + ' ' + word : word;
      if (g.measureText(t).width > max && cur) { out.push(cur); cur = word; } else cur = t;
      while (g.measureText(cur).width > max && cur.length > 1) { // a single over-long word: hard break
        let lo = 1, hi = cur.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.measureText(cur.slice(0, mid)).width <= max) lo = mid; else hi = mid - 1; } const k = lo;
        out.push(cur.slice(0, k)); cur = cur.slice(k);
      }
    }
    if (cur) out.push(cur);
    return out;
  }
  /** Wrap like wrap(), then narrow the measure as far as possible without adding a line (no orphans). */
  balance(s, max, size, weight = 500, fam = SANS) {
    const base = this.wrap(s, max, size, weight, fam); if (base.length < 2) return base;
    let lo = max * 0.4, hi = max, best = base;
    for (let k = 0; k < 10; k++) { const mid = (lo + hi) / 2, ls = this.wrap(s, mid, size, weight, fam); if (ls.length <= base.length) { best = ls; hi = mid; } else lo = mid; }
    return best;
  }
  /** Largest font size <= size at which s fits max px. */
  shrink(s, max, size, weight, fam, min = 12) { while (size > min && this.measure(s, size, weight, fam) > max) size -= 2; return size; }
  rr(x, y, w, h, r, l, lw = 2, fill) {
    const g = this.g; g.beginPath(); g.roundRect(x, y, w, h, r);
    if (fill != null) { g.fillStyle = fill; g.fill(); }
    if (l != null) { g.strokeStyle = lv(l); g.lineWidth = lw; g.stroke(); }
  }
  line(pts, l, lw = 2, cap = 'round') {
    const g = this.g; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    g.strokeStyle = lv(l); g.lineWidth = lw; g.lineJoin = 'round'; g.lineCap = cap; g.stroke();
  }
  arc(cx, cy, r, a0, a1, l, lw = 2) { const g = this.g; g.beginPath(); g.arc(cx, cy, r, a0, a1); g.strokeStyle = lv(l); g.lineWidth = lw; g.lineCap = 'round'; g.stroke(); }
  dot(cx, cy, r, l, fill = true, lw = 2) {
    const g = this.g; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2);
    if (fill) { g.fillStyle = lv(l); g.fill(); } else { g.strokeStyle = lv(l); g.lineWidth = lw; g.stroke(); }
  }
  poly(pts, l) { const g = this.g; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.fillStyle = lv(l); g.fill(); }
  /** Ordered-dither fill pattern: density 0..1 of pixels lit at level l (crisp, compresses well). */
  pat(d, l = 8) {
    const k = d + ':' + l;
    if (!this.pats[k]) {
      const c = createCanvas(4, 4), x = c.getContext('2d'); x.fillStyle = lv(l);
      BAYER.forEach((b, i) => { if (b < d * 16) x.fillRect(i % 4, i >> 2, 1, 1); });
      this.pats[k] = this.g.createPattern(c, 'repeat');
    }
    return this.pats[k];
  }
  clear(x, y, w, h) { this.g.fillStyle = '#000'; this.g.fillRect(x, y, w, h); }
  /** Cut rect out of the surface as gray8 (multiples of 17). */
  cut(r) {
    const d = this.g.getImageData(r.x, r.y, r.w, r.h).data, out = new Uint8Array(r.w * r.h);
    for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = OUT[d[i]];
    return out;
  }
}

/** Re-quantize arbitrary gray8 (photos) to multiples of 17. */
export function snap17(px) { const out = new Uint8Array(px.length); for (let i = 0; i < px.length; i++) out[i] = Math.round(px[i] / 17) * 17; return out; }

export function fnv1a(buf) { let h = 0x811c9dc5; for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); }

/**
 * Split a rect into the fewest equal tiles of <= 288 x 144 (width/height grown by a few px if needed
 * so they divide evenly, and kept on screen). Returns [{x,y,w,h}].
 */
export function split(r) {
  let { x, y, w, h } = r;
  w = Math.max(20, Math.round(w)); h = Math.max(20, Math.round(h)); x = Math.round(x); y = Math.round(y);
  const cols = Math.ceil(w / 288), rows = Math.ceil(h / 144);
  w = Math.ceil(w / cols) * cols; h = Math.ceil(h / rows) * rows;
  if (x + w > W) x = W - w; if (y + h > H) y = H - h; x = Math.max(0, x); y = Math.max(0, y);
  const tw = w / cols, th = h / rows, out = [];
  for (let rr = 0; rr < rows; rr++) for (let cc = 0; cc < cols; cc++) out.push({ x: x + cc * tw, y: y + rr * th, w: tw, h: th });
  return out;
}

/**
 * Rough Bluetooth cost of a tile (seconds): ~0.3 s fixed per tile (community reports + our own measurements), plus
 * a term for pixels that differ from their neighbours 4 px left/up (an LZ4-ish novelty proxy; same
 * heuristic the design lab used, calibrated on 4 photo tiles ~5 s, 2 sparse tiles ~0.25-1 s).
 */
export function tileStats(px, w, h) {
  let lit = 0, nov = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const v = px[i]; if (v) lit++;
    if (v !== (x > 3 ? px[i - 4] : 0) && v !== (y > 3 ? px[i - 4 * w] : 0)) nov++;
  }
  return { lit, nov, sec: 0.3 + (nov + 200) / 1024 * 0.03 };
}
