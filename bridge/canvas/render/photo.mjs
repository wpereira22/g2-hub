// Photo tone for the G2 (round 2, pass 2). The display is additive green over the world: black is
// see-through. Measured on Even-simulator screenshots, gray4 level L shows at ~sqrt(L/8) green
// (levels 2/3/4/5 = 51/62/70/77 %), so even low levels look bright and a large flat bright region
// (overcast sky, snow, a wall) became a solid green slab. Pass 2 tone-maps LOCALLY:
//   - letterbox bars are cut off first (no false edges); light unsharp mask; stretch 2..99.5 % -> t
//   - v = base + global + detail, where
//       base   = 0.08 * wide_blur(t)^1.6            (radius 1/8 of the picture: a faint floor)
//       global = 0.55 * texture * t^2.2              (texture = how busy the neighbourhood is, 0.15..1:
//                                                     flat sky/walls get little, the subject gets tone)
//       detail = 5 * (t - small_blur(t)) beyond a 0.015 deadband   (edges and texture, both signs)
//   - v below 0.13 -> 0 (see-through); ceiling = gray4 level 4
//   - ordered dither in perceived brightness over levels {0,2,3,4}: below level 2 a pixel is either
//     off or a level-2 dot (density = brightness); level 1 is never used
// On picsum 1018 (overcast mountain): mean perceived brightness 0.255 -> 0.102, lit pixels 40 % -> 19 %.
// Modes: photo (above) | bitmap (1-bit at level 4 from the same local tone) | flat (global tone,
//        posterized, for line art) | edge (tone-band contours + difference-of-Gaussians detail at
//        levels 4/6, no fills; unchanged).
// Every output pixel is level*17 (see gfx.mjs).
export const TONE = { ceil: 4, baseGain: 0.08, baseGamma: 1.6, globalGain: 0.55, globalGamma: 2.2, detailGain: 5, deadband: 0.015, shadow: 0.13, radius: 0.125, detailRadius: 0.02, flatFloor: 0.15, lo: 0.02, hi: 0.995, sharpen: 0.6 };
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const PERCEIVED = (L) => Math.sqrt(L / 8);
const LADDER = [0, 2, 3, 4, 5, 6];

function blur3(src, w, h) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let a = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; a += src[yy * w + xx]; n++; } }
    out[y * w + x] = a / n;
  }
  return out;
}
/** Separable box blur of radius r (edge-clamped), 3 passes ~ Gaussian. */
function boxBlur(src, w, h, r) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) { // horizontal
      let acc = 0; const row = y * w;
      for (let x = -r; x <= r; x++) acc += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) { b[row + x] = acc / (2 * r + 1); acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x++) { // vertical
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += b[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) { a[y * w + x] = acc / (2 * r + 1); acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]; }
    }
  }
  return a;
}
function stretch(f, lo, hi) {
  const sorted = Float32Array.from(f).sort();
  const a = sorted[Math.floor(lo * (sorted.length - 1))], b = sorted[Math.floor(hi * (sorted.length - 1))];
  const d = b - a < 8 ? 255 : b - a;
  const out = new Float32Array(f.length);
  for (let i = 0; i < f.length; i++) { const t = (f[i] - a) / d; out[i] = t < 0 ? 0 : t > 1 ? 1 : t; }
  return out;
}

/** gray8 (Uint8Array w*h) -> levels*17, toned for the glasses. Letterbox bars (all-black border
 * rows/columns from a 'contain' fit) are cut off first so they do not create false edges and halos. */
export function tonePhoto(gray, w, h, opts = {}) {
  const dark = (i) => gray[i] <= 2;
  let x0 = 0, x1 = w - 1, y0 = 0, y1 = h - 1;
  const colDark = (x) => { for (let y = y0; y <= y1; y++) if (!dark(y * w + x)) return false; return true; };
  const rowDark = (y) => { for (let x = x0; x <= x1; x++) if (!dark(y * w + x)) return false; return true; };
  while (y0 < y1 && rowDark(y0)) y0++;
  while (y1 > y0 && rowDark(y1)) y1--;
  while (x0 < x1 && colDark(x0)) x0++;
  while (x1 > x0 && colDark(x1)) x1--;
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  if (cw < 8 || ch < 8) return new Uint8Array(w * h);
  if (cw === w && ch === h) return toneInner(gray, w, h, opts);
  const sub = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) sub.set(gray.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + cw), y * cw);
  const t = toneInner(sub, cw, ch, opts), out = new Uint8Array(w * h);
  for (let y = 0; y < ch; y++) out.set(t.subarray(y * cw, (y + 1) * cw), (y0 + y) * w + x0);
  return out;
}
function toneInner(gray, w, h, { mode = 'photo', invert = false } = {}) {
  let f = Float32Array.from(gray);
  if (invert) for (let i = 0; i < f.length; i++) f[i] = 255 - f[i];
  if (mode === 'edge') return edgeArt(f, w, h);
  if (TONE.sharpen) { const b = blur3(f, w, h); for (let i = 0; i < f.length; i++) f[i] = f[i] + TONE.sharpen * (f[i] - b[i]); }
  const t = stretch(f, TONE.lo, TONE.hi);
  const out = new Uint8Array(gray.length);
  if (mode === 'flat') { // line art / diagrams: global tone, posterized
    for (let i = 0; i < t.length; i++) { const L = t[i] * 6; out[i] = L < 1 ? 0 : Math.max(2, Math.round(L)) * 17; }
    return out;
  }
  const r = Math.max(4, Math.round(Math.max(w, h) * TONE.radius));
  const base = boxBlur(t, w, h, r);
  const dr = Math.max(2, Math.round(Math.max(w, h) * TONE.detailRadius));
  const mid = boxBlur(t, w, h, dr);
  // texture map: how busy the neighbourhood is. Flat regions (sky, walls) get little global tone.
  const dev = new Float32Array(t.length); for (let i = 0; i < t.length; i++) dev[i] = Math.abs(t[i] - mid[i]);
  const act = boxBlur(dev, w, h, dr * 2);
  const as = Float32Array.from(act).sort(), a0 = Math.max(0.01, as[Math.floor(0.7 * (as.length - 1))]);
  const ceil = TONE.ceil;
  const lad = LADDER.filter((L) => L <= ceil), per = lad.map(PERCEIVED), pMax = per[per.length - 1];
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const d = t[i] - mid[i], dd = d > TONE.deadband ? d - TONE.deadband : d < -TONE.deadband ? d + TONE.deadband : 0;
    let v = TONE.baseGain * Math.pow(base[i], TONE.baseGamma) + TONE.globalGain * Math.min(1, Math.max(TONE.flatFloor, act[i] / a0)) * Math.pow(t[i], TONE.globalGamma) + TONE.detailGain * dd;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    const th = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
    if (mode === 'bitmap') { out[i] = v > th * 0.8 + 0.1 ? ceil * 17 : 0; continue; }
    if (v < TONE.shadow) { out[i] = 0; continue; }
    const p = v * pMax; // target perceived brightness
    let k = 0; while (k < per.length - 2 && p > per[k + 1]) k++;
    const frac = (p - per[k]) / (per[k + 1] - per[k]);
    out[i] = lad[frac > th ? k + 1 : k] * 17;
  }
  return out;
}

/**
 * Line art: contour lines between 5 tone bands of the softened picture (continuous outlines of
 * shapes, sky and ridges) plus the strongest ~4 % of a difference of Gaussians (thin structures such
 * as a lattice or branches). Lines at level 4, the brightest band's outline and DoG peaks at 6.
 * No fills: everything else is see-through, which is also cheap over Bluetooth.
 */
function edgeArt(f, w, h) {
  const small = blur3(f, w, h);
  let soft = small; for (let k = 0; k < 2; k++) soft = blur3(soft, w, h);
  let wide = soft; for (let k = 0; k < 3; k++) wide = blur3(wide, w, h);
  const t = stretch(soft, 0.02, 0.98);
  const band = new Uint8Array(f.length);
  for (let i = 0; i < f.length; i++) band[i] = Math.min(4, Math.floor(Math.pow(t[i], 1.1) * 5));
  const d = new Float32Array(f.length);
  for (let i = 0; i < f.length; i++) d[i] = Math.abs(wide[i] - small[i]);
  const sorted = Float32Array.from(d).sort();
  const q = (p) => sorted[Math.floor(p * (sorted.length - 1))];
  const t1 = Math.max(5, q(0.955)), t2 = Math.max(10, q(0.985));
  // contour only where the picture actually changes (gentle gradients such as sky give no lines)
  const gr = new Float32Array(f.length);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) gr[i] = (x < w - 1 ? Math.abs(soft[i + 1] - soft[i]) : 0) + (y < h - 1 ? Math.abs(soft[i + w] - soft[i]) : 0);
  const gs = Float32Array.from(gr).sort(), gMin = Math.max(2, gs[Math.floor(0.7 * (gs.length - 1))]);
  const out = new Uint8Array(f.length);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const b = band[i];
    const r = x < w - 1 ? band[i + 1] : b, dn = y < h - 1 ? band[i + w] : b;
    if ((r !== b || dn !== b) && gr[i] >= gMin) { out[i] = (Math.max(b, r, dn) >= 4 ? 6 : 4) * 17; continue; }
    if (d[i] >= t2) out[i] = 6 * 17; else if (d[i] >= t1) out[i] = 4 * 17;
  }
  const keep = new Uint8Array(out);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (!keep[i]) continue;
    let n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && keep[i + dy * w + dx]) n++;
    if (n < 2) out[i] = 0;
  }
  return out;
}
