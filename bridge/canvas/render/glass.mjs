// Canvas glass system (round 3): Liquid-Glass / visionOS-style panels made of light for the G2.
// The display is additive green over the world: black is see-through, so "glass" is drawn as light:
//   rim       1-2 px edge, level set by a fixed light from the top left (bright top, dim bottom)
//   specular  a brighter, thicker arc where the rim faces the light (top-left corner), fading along it
//   glow      sparse ordered-dither dots just inside the rim, falling off over GLOW.w px
//   frost     very sparse lowest-level dots near the rim, gone well before the text area
//   bloom     sparse dots just outside the rim (a halo); between stacked panels a see-through gap
//             ring plays the part of a drop shadow
//   ghosts    1-2 receding panels behind the front one (multi-page items): rim only, dimmer,
//             offset up/right, visible only outside the front panel + gap
// Everything is computed per pixel from a signed distance field into a "level buffer"
// (Uint8Array 576x288 of visible levels 0..8; composited with max, i.e. additive-ish light) and
// dithered with a 4x4 Bayer matrix (ordered: crisp and LZ4-friendly). Frame.build() maxes this
// buffer with the canvas content and cuts tiles.
// style 'lite': rim + specular only (no glow, frost, bloom or ghosts).
export const W = 576, H = 288;

// ---------- tokens ----------
// Visible levels 0..8 (gfx.mjs sends 1..7 as gray4 1..7 and 8 as 15). Measured simulator transfer
// (r3-research): gray4 0..9 -> alpha 0,96,131,157,179,197,214,230,244,255, i.e. ~sqrt: level 1 already
// reads ~38 % bright, so low levels are only ever used as sparse dots.
export const LV = { off: 0, frost: 1, glow: 2, rimLow: 2, rim: 3, rimMid: 4, rimHi: 6, spec: 8, content: 8, dim: 5 };
export const RADIUS = { panel: 20, chip: 11, small: 8 };
export const LIGHT = norm(-0.42, -0.91);          // light from the top left (screen y grows down)
export const RIM = { w: 2.4, specW: 3.2 };
export const GLOW = { w: 10, d: 0.45 };
export const FROST = { d: 0.10, fall: 7, max: 16 };
export const BLOOM = { w: 9, d: 0.38 };
export const GAP = 4;                               // see-through ring between a panel and what is behind
export const GHOSTS = [{ dx: 5, dy: -4, l: 3 }, { dx: 9, dy: -8, l: 2 }];
// native text vibrancy (container bright 0..4): title 4, body 3, secondary 2, caption 1
export const VIBRANCY = { title: 4, body: 3, secondary: 2, caption: 1 };
// type scale for text drawn into images (only large sizes survive the gray depth)
export const TYPE = { hero: 32, heroLh: 42, display: 112, value: 46, chipValue: 20, label: 14 };

// geometry of the front panel (fixed for every glass page: LAYOUT RULE) and the ghost margin
export const FRONT = { x: 4, y: 10, w: 558, h: 278, r: RADIUS.panel };

function norm(x, y) { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }

// Ordered 4x4 Bayer thresholds in (0,1). r3-research: ordered 4x4 compresses best under LZ4 among
// dithers (288x144 glow tile: plain 1.6 KB, Bayer4 2.1 KB, blue noise 4.0 KB) and was picked on real G2.
const B4 = Float32Array.from([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16));
export const bayer = (x, y) => B4[((y & 3) << 2) | (x & 3)];

export function levels() { return new Uint8Array(W * H); }
const put = (L, x, y, l) => { if (x < 0 || y < 0 || x >= W || y >= H || l <= 0) return; const i = y * W + x; if (L[i] < l) L[i] = l; };

/** Signed distance to a rounded rect (negative inside) and the outward normal at (px,py). */
function sdRR(px, py, cx, cy, hx, hy, r) {
  const dx = px - cx, dy = py - cy, ax = Math.abs(dx) - (hx - r), ay = Math.abs(dy) - (hy - r);
  let d, nx, ny;
  if (ax > 0 && ay > 0) { const l = Math.hypot(ax, ay); d = l - r; nx = ax / l; ny = ay / l; }
  else if (ax > ay) { d = ax - r; nx = 1; ny = 0; }
  else { d = ay - r; nx = 0; ny = 1; }
  return [d, Math.sign(dx) * nx || 0, Math.sign(dy) * ny || 0];
}
const shapeOf = (rc) => {
  const r = Math.min(rc.r ?? RADIUS.panel, rc.w / 2, rc.h / 2);
  return { cx: rc.x + rc.w / 2, cy: rc.y + rc.h / 2, hx: rc.w / 2, hy: rc.h / 2, r };
};
export const sd = (rc, x, y) => { const s = shapeOf(rc); return sdRR(x + 0.5, y + 0.5, s.cx, s.cy, s.hx, s.hy, s.r)[0]; };

/**
 * A glass sheet. rc {x,y,w,h,r}. opts (densities 0 disable; lite = rim + specular streak only):
 *   rim, hi, low   rim level at the sides, on the light-facing top, on the bottom; rimW rim thickness
 *                  (graded: the outer pixel carries the level, inner pixels fall off: a rim with body)
 *   spec, streak   level and length (px, measured from the top-left corner) of the specular streak
 *                  along the top-left edge (3 px wide, core at `spec`, tail fading into the rim)
 *   catch, catchLen  caught light: the same, dimmer and shorter, at the bottom-right
 *   sheen, sheenD  height / density of the frosted sheen band inside the top edge (levels 2 -> 1,
 *                  strongest at the top left)
 *   glow, glowW    inner glow falloff on all sides (level 2 near the rim, then 1; denser in corners)
 *   fill, lip      uniform frosted fill density (level 1), extra fill in the top third
 *   body           translucent glass body: level-1 Bayer gradient, densest at the top left and
 *                  fading to see-through toward the bottom right (level 2 only in the top-left corner)
 *   frost          extra sparse frost near the rim
 *   bloom, bloomW  outside halo (level 2 next to the rim, then 1; stronger under the bottom edge)
 *   bevel          level of a faint inner edge line on the lit side
 *   clip(x,y)      -> false to skip a pixel (ghost panels: only outside the front panel)
 *   fadeLeft       0..1: the sheet fades out toward the left over this fraction of its width (open pill)
 */
export function sheet(L, rc, opts = {}) {
  const s = shapeOf(rc);
  const lite = !!opts.lite;
  const rimL = opts.rim ?? LV.rim, hi = opts.hi ?? LV.rimHi, low = opts.low ?? Math.max(1, rimL - 1);
  const spec = opts.spec ?? LV.spec, streak = opts.streak ?? Math.min(110, (rc.w + rc.h) * 0.3);
  const catchL = opts.catch ?? (lite ? 0 : Math.min(7, rimL + 2)), catchLen = opts.catchLen ?? streak * 0.5;
  const glowD = lite ? 0 : (opts.glow ?? GLOW.d), glowW = opts.glowW ?? GLOW.w;
  const frostD = lite ? 0 : (opts.frost ?? 0);
  const fillD = lite ? 0 : (opts.fill ?? 0), lipD = lite ? 0 : (opts.lip ?? 0), bodyD = lite ? 0 : (opts.body ?? 0);
  const sheenH = lite ? 0 : (opts.sheen ?? 0), sheenD = opts.sheenD ?? 0.5;
  const bloomD = lite ? 0 : (opts.bloom ?? BLOOM.d), bloomW = opts.bloomW ?? BLOOM.w;
  const bevel = lite ? 0 : (opts.bevel ?? 0);
  const rimW = opts.rimW ?? RIM.w, specW = opts.specW ?? RIM.specW;
  const pad = Math.ceil(bloomD ? bloomW + 1 : 2);
  const x0 = Math.max(0, Math.floor(rc.x - pad)), x1 = Math.min(W - 1, Math.ceil(rc.x + rc.w + pad));
  const y0 = Math.max(0, Math.floor(rc.y - pad)), y1 = Math.min(H - 1, Math.ceil(rc.y + rc.h + pad));
  const clip = opts.clip, fadeLeft = opts.fadeLeft || 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (clip && !clip(x, y)) continue;
    const px = x + 0.5, py = y + 0.5;
    const [d, nx, ny] = sdRR(px, py, s.cx, s.cy, s.hx, s.hy, s.r);
    if (d > (bloomD ? bloomW : 0.6)) continue;
    const facing = nx * LIGHT[0] + ny * LIGHT[1];   // 1 = faces the light
    const sp = facing > 0 ? facing : 0;
    let fade = 1;
    if (fadeLeft) { const t = (x - rc.x) / (rc.w * fadeLeft); fade = t >= 1 ? 1 : t <= 0 ? 0 : t * t; }
    if (fade < 1 && bayer(x + 1, y) > fade) continue;
    const sTL = (px - rc.x) + (py - rc.y), sBR = (rc.x + rc.w - px) + (rc.y + rc.h - py);
    const inStreak = spec && streak > 0 && facing > 0.15 && sTL < streak;
    const inCatch = catchL && catchLen > 0 && facing < -0.15 && sBR < catchLen;
    const band = inStreak ? specW : inCatch ? (rimW + specW) / 2 : rimW;
    if (d <= 0.6 && d > -band) {                    // rim (graded: outer pixel brightest)
      let l = facing >= 0 ? rimL + (hi - rimL) * Math.pow(sp, 1.5) : rimL + (low - rimL) * Math.min(1, -facing * 1.3);
      if (inStreak) {
        const t = sTL / streak; // 0..1 along the streak
        const core = t < 0.55 ? spec : spec - (spec - l) * ((t - 0.55) / 0.45);
        if (t < 0.55 || bayer(x, y) > (t - 0.55) / 0.45 * 0.7) l = Math.max(l, core);
      } else if (inCatch) {
        const t = sBR / catchLen; l = Math.max(l, t < 0.5 ? catchL : catchL - (catchL - l) * ((t - 0.5) / 0.5));
      }
      const depth = -d;                              // 0 at the outer edge
      if (depth > 1.1) l -= depth > 2.1 ? 2.5 : 1.2;
      put(L, x, y, Math.max(1, Math.round(l)));
      continue;
    }
    if (d > 0) {                                    // bloom (outside)
      const t = d / bloomW, dens = bloomD * (1 - t) * (1 - t) * (0.55 + 0.45 * sp) * (ny > 0.5 ? 1.5 : 1);
      if (dens > bayer(x + 3, y + 5)) put(L, x, y, d < 2.5 && dens > 0.3 ? 2 : 1);
      continue;
    }
    const din = -d - band;                          // distance inside the rim
    if (bevel && din >= 1.2 && din < 2.2 && facing > 0.35) { put(L, x, y, Math.max(1, Math.round(bevel * (facing - 0.35) / 0.65))); continue; }
    if (sheenH) {                                   // frosted sheen band inside the top edge
      const ty = (py - rc.y - rimW) / sheenH;
      if (ty >= 0 && ty < 1) {
        const hx = Math.max(0, 1 - (px - rc.x) / (rc.w * 0.85));
        const dens = sheenD * Math.pow(1 - ty, 1.5) * (0.3 + 0.7 * hx);
        if (dens > bayer(x + 2, y + 1)) { put(L, x, y, ty < 0.14 ? 2 : 1); continue; }
      }
    }
    if (glowD && din < glowW) {
      const corner = Math.abs(px - s.cx) > s.hx - s.r && Math.abs(py - s.cy) > s.hy - s.r;
      const t = din / glowW, dens = glowD * (1 - t) * (1 - t) * (0.65 + 0.35 * sp) * (corner ? 1.5 : 1);
      if (dens > bayer(x, y)) { put(L, x, y, din < 2.8 ? 2 : 1); continue; }
    }
    if (fillD || lipD || bodyD) {
      const u = (px - rc.x) / rc.w, v = (py - rc.y) / rc.h;
      const g = Math.max(0, 1 - (0.55 * u + 0.8 * v));
      const dens = fillD + (v < 0.33 ? lipD * (1 - v / 0.33) : 0) + bodyD * Math.pow(g, 1.3);
      if (dens > bayer(x + 1, y + 3)) { put(L, x, y, bodyD && g > 0.88 && din > 3 ? 2 : 1); continue; }
    }
    if (frostD && din < 16) {
      const dens = frostD * Math.exp(-din / 7);
      if (dens > bayer(x + 5, y + 2)) put(L, x, y, 1);
    }
  }
}

/** Erase (set to 0) everything within `gap` px outside rc: the see-through ring around a panel. */
export function gapRing(L, rc, gap = GAP) {
  const s = shapeOf(rc);
  for (let y = Math.max(0, Math.floor(rc.y - gap - 1)); y <= Math.min(H - 1, rc.y + rc.h + gap + 1); y++)
    for (let x = Math.max(0, Math.floor(rc.x - gap - 1)); x <= Math.min(W - 1, rc.x + rc.w + gap + 1); x++) {
      const d = sdRR(x + 0.5, y + 0.5, s.cx, s.cy, s.hx, s.hy, s.r)[0];
      if (d > 0.6 && d <= gap) L[y * W + x] = 0;
    }
}

/** Front panel + ghosts behind it. ghosts: 0..2. */
export function stack(L, front, ghosts, { lite } = {}) {
  if (!lite) {
    for (let g = Math.min(2, ghosts) - 1; g >= 0; g--) {
      const k = GHOSTS[g], rc = { ...front, x: front.x + k.dx, y: front.y + k.dy };
      const fs = shapeOf(front);
      const clip = (x, y) => sdRR(x + 0.5, y + 0.5, fs.cx, fs.cy, fs.hx, fs.hy, fs.r)[0] > GAP;
      sheet(L, rc, { rim: k.l, hi: k.l + 1, low: k.l - 1, spec: k.l + 2, streak: 90, catch: 0, rimW: 1.6, glow: 0.35, glowW: 3, bloom: 0, clip });
    }
  }
  sheet(L, front, { lite, rim: 4, hi: 7, low: 3, spec: 8, streak: 120, catch: 6, catchLen: 70, sheen: 22, sheenD: 0.55, body: 0.2, glow: GLOW.d, glowW: GLOW.w, bloom: BLOOM.d, bloomW: BLOOM.w, bevel: 0 });
  if (!lite && ghosts) gapRing(L, front, 2);
}

/** Glass pill (r = h/2): frosted fill, bright top lip, dimmer bottom rim. */
export function pill(L, rc, opts = {}) {
  sheet(L, { ...rc, r: rc.h / 2 }, { rim: 3, hi: 6, low: 2, spec: 8, streak: Math.min(70, rc.w * 0.45), catch: 5, catchLen: Math.min(30, rc.w * 0.2), glow: 0.32, glowW: 4, fill: 0.06, lip: 0.18, body: 0.16, bloom: 0.22, bloomW: 4, ...opts });
}
/** Inner chip / well (panel inside a panel). */
export function chip(L, rc, opts = {}) {
  sheet(L, { r: RADIUS.chip, ...rc }, { rim: 3, hi: 6, low: 2, spec: 8, streak: Math.min(80, (rc.w + rc.h) * 0.25), catch: 5, catchLen: 36, glow: 0.38, glowW: 6, fill: 0.03, lip: 0.14, body: 0.17, bloom: 0.16, bloomW: 4, bevel: 2, ...opts });
}
/** Glass disc (lens) centred on (cx,cy). */
export function disc(L, cx, cy, r, opts = {}) {
  sheet(L, { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, r }, { rim: 3, hi: 6, low: 2, spec: 8, streak: r * 1.7, catch: 6, catchLen: r * 1.1, glow: 0.45, glowW: Math.max(3, r * 0.25), fill: 0.04, lip: 0.15, body: 0.18, bloom: 0.34, bloomW: Math.max(4, r * 0.18), bevel: r > 20 ? 3 : 0, rimW: r > 12 ? RIM.w : 1.4, specW: r > 12 ? RIM.specW : 2, ...opts });
}
/** Glass bead: a tiny lit lens with a specular point (bullets, steps). */
export function bead(L, cx, cy, r, l = 5) {
  for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d = Math.hypot(dx, dy) - r;
    if (d > 0.5) continue;
    const f = (dx * LIGHT[0] + dy * LIGHT[1]) / Math.max(1, r);
    let lv = d > -1.2 ? Math.round(l - 1 + 2 * Math.max(0, f)) : (f > 0.35 ? l + 2 : Math.max(1, l - 3));
    put(L, x, y, Math.min(8, Math.max(1, lv)));
  }
}
/** Hairline separator: brightest in the middle (a caught highlight), fading to sparse dots at the ends. */
export function hairline(L, x0, x1, y, peak = 3) {
  const n = x1 - x0;
  for (let x = Math.round(x0); x <= x1; x++) {
    const t = Math.abs((x - x0) / n * 2 - 1), v = peak * (1 - t * t);
    if (v >= 1) put(L, x, y, Math.round(v)); else if (v > bayer(x, y) * 1.2) put(L, x, y, 1);
  }
}
/** Vertical hairline. */
export function vline(L, x, y0, y1, peak = 3) {
  const n = y1 - y0;
  for (let y = Math.round(y0); y <= y1; y++) {
    const t = Math.abs((y - y0) / n * 2 - 1), v = peak * (1 - t * t);
    if (v >= 1) put(L, x, y, Math.round(v)); else if (v > bayer(x, y) * 1.2) put(L, x, y, 1);
  }
}
/** Dithered fill of a polygon-ish region given by a per-pixel density function (glow under a line). */
export function fillDensity(L, rect, densFn, l = 2) {
  for (let y = Math.max(0, rect.y | 0); y < Math.min(H, rect.y + rect.h); y++)
    for (let x = Math.max(0, rect.x | 0); x < Math.min(W, rect.x + rect.w); x++) {
      const dd = densFn(x, y); if (dd > 0 && dd > bayer(x, y)) put(L, x, y, l);
    }
}
/** Max-composite a level array (w x h) into L at (x,y), optionally clipped to rounded rect clipRc. */
export function blit(L, src, x0, y0, w, h, clipRc) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const l = src[y * w + x]; if (!l) continue;
    if (clipRc && sd(clipRc, x0 + x, y0 + y) > -0.5) continue;
    put(L, x0 + x, y0 + y, l);
  }
}
/** Zero a rounded-rect region (used to keep a quiet, see-through area). */
export function clearRect(L, rc) {
  for (let y = Math.max(0, rc.y | 0); y < Math.min(H, rc.y + rc.h); y++) L.fill(0, y * W + Math.max(0, rc.x | 0), y * W + Math.min(W, rc.x + rc.w));
}

// ---------- in-process memo of rendered backdrops (bounded) ----------
const MEMO = globalThis.__canvasGlassMemo || (globalThis.__canvasGlassMemo = new Map());
export function memo(key, build) {
  let v = MEMO.get(key);
  if (!v) { v = levels(); build(v); MEMO.set(key, v); if (MEMO.size > 48) MEMO.delete(MEMO.keys().next().value); }
  return Uint8Array.from(v);
}

/** Item style -> 'glass' | 'lite' (unknown = glass). */
export const styleOf = (it, deck) => ((it && it.style) || (deck && deck.style)) === 'lite' ? 'lite' : 'glass';
