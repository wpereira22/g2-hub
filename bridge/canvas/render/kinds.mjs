// Layouts for every Item kind (round 3, glass). Each kind has paginate(item) -> page descriptors (no
// drawing) and draw(frame, item, page). The shared chrome (front glass panel, ghosts, header pill,
// title, corner, strip pill) comes from Frame; kinds draw only the content area: y 42..256, x 24..544.
// Glass elements go into f.L (glass.mjs: chips, discs, pills, beads, hairlines, glow fills); big
// type and marks into f.s. Native text rects depend only on the kind/mode (and item-wide measures),
// never on the page's content length, so paging keeps the layout and sends no rebuild.
const V = new URL(import.meta.url).search;
const G = await import('./gfx.mjs' + V);
const T = await import('./text.mjs' + V);
const I = await import('./icons.mjs' + V);
const C = await import('./chrome.mjs' + V);
const P = await import('./photo.mjs' + V);
const GL = await import('./glass.mjs' + V);
const { THIN, SANS } = G;
const { M, BODY_Y, BODY_W, BODY_LINES } = C;
const LH = T.LINE_H;
const th = (n) => n * LH;
const BR = C.BODY_R;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v));
export function fmt(v) {
  v = num(v); if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
  if (Number.isInteger(v)) return v.toLocaleString('en-US');
  return String(Math.round(v * (a < 1 ? 1000 : a < 10 ? 100 : 10)) / (a < 1 ? 1000 : a < 10 ? 100 : 10));
}
export function fmtFull(v) { v = num(v); if (!Number.isFinite(v)) return ''; return Math.abs(v) >= 1e7 ? fmt(v) : v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 1 }); }
function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out.length ? out : [[]]; }

// ---------- long text paging: whole lines, prefer paragraph / sentence breaks near the page end ----------
const SENT_END = /[.!?:;]["')\]]?$/;
const joinLines = (ls) => ls.reduce((a, l) => (a ? (a.endsWith('-') ? a + l : a + ' ' + l) : l), '');
/**
 * Split text into pages of at most `per` lines of width px. A page ends at a paragraph break or a
 * sentence end if one falls within its last 2 lines (a sentence ending mid-line is cut there and
 * the rest re-wrapped onto the next page). Never overlaps lines; never starts a page with a blank.
 */
export function pageText(text, px, per) {
  let paras = T.clean(text).split('\n').map((p) => p.replace(/ +/g, ' ').trim());
  // collapse runs of blanks, trim blanks at the ends
  paras = paras.filter((p, i) => p || (i > 0 && paras[i - 1]));
  while (paras.length && !paras[paras.length - 1]) paras.pop();
  const pages = [];
  while (paras.length) {
    while (paras.length && !paras[0]) paras.shift();
    if (!paras.length) break;
    const lines = []; // {t, p (para index), k (line index in para), end (last line of para)}
    const wrapped = [];
    for (let p = 0; p < paras.length && lines.length <= per; p++) {
      const ls = paras[p] ? T.lines(paras[p], px) : [''];
      wrapped[p] = ls;
      ls.forEach((t, k) => lines.push({ t, p, k, end: k === ls.length - 1 }));
    }
    if (lines.length <= per) { pages.push(lines.map((l) => l.t)); break; }
    // candidate break after line index c-1 (c lines on the page), c in per..per-2
    let cut = null;
    for (let c = per; c >= per - 2 && !cut; c--) { const l = lines[c - 1]; if (l && (l.end || !l.t)) cut = { c }; }
    for (let c = per; c >= per - 2 && !cut; c--) { const l = lines[c - 1]; if (l && SENT_END.test(l.t)) cut = { c }; }
    if (!cut) { // a sentence ending mid-line in the last 2 lines
      for (let c = per; c >= per - 1 && !cut; c--) {
        const l = lines[c - 1]; const re = /[.!?]["')\]]?\s/g; let m, pos = -1;
        while ((m = re.exec(l.t))) pos = m.index + m[0].length - 1;
        if (pos > l.t.length * 0.25) cut = { c, mid: pos, l };
      }
    }
    if (!cut) cut = { c: per };
    let page = lines.slice(0, cut.c).map((x) => x.t);
    const last = lines[cut.c - 1];
    let restOfPara;
    if (cut.mid != null) {
      page[page.length - 1] = last.t.slice(0, cut.mid).trimEnd();
      restOfPara = [last.t.slice(cut.mid).trim(), ...wrapped[last.p].slice(last.k + 1)];
    } else restOfPara = last.end ? null : wrapped[last.p].slice(last.k + 1);
    while (page.length && !page[page.length - 1]) page.pop();
    pages.push(page);
    const nextP = last.p + 1;
    paras = restOfPara && restOfPara.length ? [joinLines(restOfPara), ...paras.slice(nextP)] : paras.slice(nextP);
  }
  return pages.length ? pages : [[]];
}

function seriesOf(it) {
  return (Array.isArray(it.series) ? it.series : []).slice(0, 3).map((x) => ({
    name: T.cleanImg(x?.name || ''), values: (Array.isArray(x?.values) ? x.values : []).map(num).filter(Number.isFinite).slice(0, 60),
    labels: Array.isArray(x?.labels) ? x.labels.map((l) => T.cleanImg(l)) : null,
  })).filter((x) => x.values.length);
}
function stats(vals, unit) {
  const u = unit ? ' ' + T.clean1(unit) : '';
  return `now ${fmtFull(vals[vals.length - 1])}${u}   ·   high ${fmtFull(Math.max(...vals))}   ·   low ${fmtFull(Math.min(...vals))}`;
}

// ---------- shared glass helpers ----------
/** Bloom around big type: sparse lowest-level dots within 2 px of bright strokes drawn in f.s (glass only). */
function halo(f, r, dens = 0.2) {
  if (f.lite) return;
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y)), w = Math.min(576 - x0, Math.ceil(r.w)), h = Math.min(288 - y0, Math.ceil(r.h));
  if (w <= 0 || h <= 0) return;
  const d = f.s.g.getImageData(x0, y0, w, h).data, lit = new Uint8Array(w * h);
  for (let i = 0; i < lit.length; i++) lit[i] = d[i * 4] >= 150 ? 1 : 0;
  const near = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!lit[y * w + x]) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) near[yy * w + xx] = 1; }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (near[i] && !lit[i] && d[i * 4] < 20 && GL.bayer(x0 + x + 1, y0 + y + 2) < dens) { const j = (y0 + y) * 576 + x0 + x; if (!f.L[j]) f.L[j] = 1; }
  }
}
/** Hairline (glass style only: lite keeps just rims and specular highlights). */
const hl = (f, ...a) => { if (!f.lite) GL.hairline(f.L, ...a); };
/** Glass checkbox / small lens square. */
function glassBox(f, x, y, s, checked) {
  GL.sheet(f.L, { x, y, w: s, h: s, r: 4.5 }, { lite: f.lite, rim: 3, hi: 6, low: 2, spec: 8, streak: 12, catch: 4, catchLen: 6, rimW: 1.5, specW: 2, glow: 0, fill: 0.14, lip: 0.2, bloom: 0 });
  if (checked) {
    if (!f.lite) GL.fillDensity(f.L, { x: x + 2, y: y + 2, w: s - 4, h: s - 4 }, () => 0.4, 2);
    f.s.line([[x + 4, y + s / 2], [x + 7, y + s / 2 + 3.5], [x + s - 3.5, y + 4]], 8, 2.5);
  }
}

/** Sparkline into rect: line, glass glow under it (dithered, fading down), bead on the last value. */
function spark(f, vals, r, { glow = true, lw = 2.5, l = 8, dot = true, lo, hi, floor } = {}) {
  const s = f.s;
  vals = vals.map(num).filter(Number.isFinite); if (vals.length < 2) return null;
  lo = lo ?? Math.min(...vals); hi = hi ?? Math.max(...vals); if (hi === lo) { hi += 1; lo -= 1; }
  const xs = (i) => r.x + (i * r.w) / (vals.length - 1), ys = (v) => r.y + r.h - ((v - lo) / (hi - lo)) * r.h;
  const pts = vals.map((v, i) => [xs(i), ys(v)]);
  if (glow && !f.lite) {
    const bottom = floor ?? r.y + r.h + 6;
    const yAt = (x) => { const t = (x - r.x) / r.w * (vals.length - 1), i = Math.max(0, Math.min(vals.length - 2, Math.floor(t))); const k = t - i; return pts[i][1] * (1 - k) + pts[i + 1][1] * k; };
    GL.fillDensity(f.L, { x: Math.ceil(r.x), y: r.y - 4, w: Math.floor(r.w), h: bottom - r.y + 4 }, (x, y) => {
      const yl = yAt(x); if (y < yl + 3) return 0;
      const t = (y - yl) / Math.max(8, bottom - yl); return t >= 1 ? 0 : 0.5 * (1 - t) * (1 - t);
    }, 2);
  }
  s.line(pts, l, lw);
  if (dot) { const p = pts[pts.length - 1]; GL.disc(f.L, p[0], p[1], 7, { lite: f.lite, glow: 0, bloom: 0.3, bloomW: 4, rim: 4, hi: 6 }); s.dot(p[0], p[1], 3.2, 8); }
  return pts;
}

// ---------- card ----------
const HERO = { size: GL.TYPE.hero, lh: GL.TYPE.heroLh, max: 3 };
const FOOT_Y = BODY_Y + 7 * LH; // 231
const card = {
  paginate(it) {
    const body = T.clean(it.body || '');
    const flat = T.cleanImg(it.body || '');
    if (flat && flat.length <= 120 && !body.includes('\n')) {
      const s = new G.Surface();
      for (const [w, n] of [[300, 2], [BODY_W - 8, 2], [300, 3], [BODY_W - 8, 3]]) { const ls = s.balance(flat, w, HERO.size, 300, THIN); if (ls.length <= n) return [{ hero: ls }]; }
    }
    const per = it.footer ? BODY_LINES - 1 : BODY_LINES; // the footer rides on every page (constant layout)
    const pages = pageText(body, BODY_W - 4, per);
    return pages.map((lines, i) => ({ lines, per, last: i === pages.length - 1 }));
  },
  draw(f, it, p) {
    const s = f.s;
    if (p.hero) {
      const n = p.hero.length, blockH = n * HERO.lh, top = Math.round(48 + (176 - blockH) / 2);
      let w = 0;
      p.hero.forEach((l, i) => { w = Math.max(w, s.text(l, M, top + 31 + i * HERO.lh, HERO.size, 8, 300, THIN)); });
      halo(f, { x: M - 4, y: top - 2, w: w + 10, h: blockH + 12 }, 0.16);
      // a caught highlight under the message: the glass "lip"
      hl(f, M, M + Math.min(BODY_W, w * 0.6 + 40), top + blockH + 10, 3);
    } else if (p.lines.length) {
      f.text({ x: M, y: BODY_Y, w: BODY_W, h: th(p.per) }, p.lines, { bright: GL.VIBRANCY.body });
    }
    if (it.footer) f.text({ x: M, y: FOOT_Y, w: BODY_W, h: th(1) }, [T.fit(T.clean1(it.footer), BODY_W - 4)], { bright: 2 });
  },
};

// ---------- number ----------
const RC = { x: 316, w: BR - 316 }; // right column
const number = {
  paginate() { return [{}]; },
  draw(f, it) {
    const s = f.s;
    const value = T.cleanImg(it.value) || '-';
    const unit = T.cleanImg(it.unit || '');
    const hasSpark = Array.isArray(it.spark) && it.spark.filter((v) => Number.isFinite(num(v))).length > 1;
    const right = !!(it.delta || hasSpark);
    const maxW = right ? 278 : BODY_W;
    const uW = unit ? s.measure(unit, 24, 500) + 10 : 0;
    const size = s.shrink(value, maxW - uW - 6, GL.TYPE.display, 200, THIN, 40);
    const top = 48, base = top + Math.round(size * 0.74) + 10;
    const vw = s.text(value, M - 3, base, size, 8, 200, THIN);
    if (unit) s.text(unit, M - 3 + vw + 10, base, 24, 5, 500);
    halo(f, { x: M - 6, y: top, w: vw + 12, h: base - top + 8 }, 0.18);
    hl(f, M, M + Math.max(120, Math.min(270, vw + uW)), base + 12, 3);
    if (right) {
      if (it.delta) {
        const d = T.cleanImg(it.delta), tr = it.trend || (/^\s*[-−]/.test(d) ? 'down' : /^\s*\+/.test(d) ? 'up' : 'flat');
        const ds = s.shrink(d, RC.w - 54, GL.TYPE.chipValue, 500, SANS, 15);
        const dt = s.fit(d, RC.w - 54, ds, 500);
        const pw = Math.min(RC.w, Math.ceil(s.measure(dt, ds, 500)) + 52), py = 52, ph = 34;
        GL.pill(f.L, { x: RC.x, y: py, w: pw, h: ph }, { lite: f.lite });
        const ax = RC.x + 20, ay = py + ph / 2;
        if (tr === 'up') s.poly([[ax, ay - 7], [ax + 7, ay + 5], [ax - 7, ay + 5]], 8);
        else if (tr === 'down') s.poly([[ax, ay + 7], [ax + 7, ay - 5], [ax - 7, ay - 5]], 8);
        else s.line([[ax - 7, ay], [ax + 7, ay]], 8, 3);
        s.text(dt, RC.x + 36, ay + ds * 0.36, ds, 7, 500);
      }
      if (hasSpark) {
        const well = { x: RC.x, y: it.delta ? 98 : 56, w: RC.w, h: it.delta ? 72 : 114 };
        GL.chip(f.L, well, { lite: f.lite });
        spark(f, it.spark, { x: well.x + 12, y: well.y + 14, w: well.w - 30, h: well.h - 26 }, { floor: well.y + well.h - 4 });
      }
    }
    // Fixed rects: label (bright) and caption (2 lines, dim). The label is the title when the pusher
    // gave none (see index.mjs), so it is not repeated here.
    const lab = f.o.labelInTitle ? '' : T.clean1(it.label || '');
    f.text({ x: M, y: 177, w: BODY_W, h: th(1) }, [lab ? T.fit(lab, BODY_W - 4) : ' ']);
    const ls = it.caption ? T.lines(it.caption, BODY_W - 4).slice(0, 2) : [];
    f.text({ x: M, y: 204, w: BODY_W, h: th(2) }, ls.length ? ls : [' '], { bright: 2 });
  },
};

// ---------- status ----------
const STATE_WORD = { ok: 'Done', warn: 'Needs you', busy: 'Working', error: 'Failed', info: 'Note' };
const STEP_Y = BODY_Y + LH + 3, STEP_ROWS = 6;
const status = {
  paginate(it) {
    const steps = Array.isArray(it.steps) ? it.steps.filter((x) => x && x.text) : [];
    if (!steps.length) return [{ hero: true }];
    const det = it.detail ? T.lines(it.detail, BODY_W - 4).slice(0, 1) : [];
    return chunk(steps, STEP_ROWS).map((c, i) => ({ steps: c, det: i === 0 ? det : [] }));
  },
  draw(f, it, p) {
    const s = f.s, st = ['ok', 'warn', 'busy', 'error', 'info'].includes(it.state) ? it.state : 'info';
    if (p.hero) {
      f.titleText = ' '; // the hero carries the title
      const title = T.cleanImg(it.title) || STATE_WORD[st];
      const tx = 170, tw = BR - tx;
      let size = 34, ls = null;
      outer: for (; size >= 22; size -= 4) for (const w of [290, tw]) { const l = s.balance(title, w, size, 300, THIN); if (l.length <= 3) { ls = l; break outer; } }
      if (!ls) { size = 22; ls = s.wrap(title, tw, size, 300, THIN).slice(0, 3); ls[2] = s.fit(ls[2] + ' …', tw, size, 300, THIN); }
      const lh = Math.round(size * 1.28);
      // the state glyph floats in a glowing glass lens
      const cx = M + 58, cy = 150, R = 52;
      GL.disc(f.L, cx, cy, R, { lite: f.lite });
      if (!f.lite) GL.disc(f.L, cx, cy, R - 12, { rim: 1, hi: 3, low: 1, spec: 4, streak: 30, catch: 0, rimW: 1.2, specW: 1.6, glow: 0, fill: 0, lip: 0, bloom: 0, bevel: 0 });
      I.stateGlyph(s, st, cx, cy, st === 'warn' ? 24 : 28, 8, 3.5);
      // title block bottom-aligned to y 166; detail in a fixed rect below
      const bottom = 166, y0 = bottom - ls.length * lh;
      let w = 0; ls.forEach((l, i) => { w = Math.max(w, s.text(l, tx, y0 + size + 2 + i * lh - 6, size, 8, 300, THIN)); });
      halo(f, { x: tx - 4, y: y0 - 4, w: w + 10, h: ls.length * lh + 8 }, 0.16);
      const det = it.detail ? T.lines(it.detail, tw - 4).slice(0, 3) : [];
      f.text({ x: tx, y: 176, w: tw, h: th(3) }, det.length ? det : [' '], { bright: 2 });
      return;
    }
    f.text({ x: M, y: BODY_Y, w: BODY_W, h: th(1) }, p.det.length ? p.det : [' '], { bright: 2 });
    const n = p.steps.length, gx = M + 12;
    for (let i = 0; i < n; i++) {
      const cy = STEP_Y + i * LH + 14, stt = p.steps[i].state;
      if (i < n - 1) GL.vline(f.L, gx, cy + 9, cy + LH - 9, 2);
      if (stt === 'done') { GL.disc(f.L, gx, cy, 7.5, { lite: f.lite, glow: 0, bloom: 0, rim: 3, hi: 5, spec: 6 }); s.line([[gx - 3.2, cy], [gx - 1, cy + 2.6], [gx + 3.4, cy - 2.6]], 7, 2); }
      else if (stt === 'active') { GL.disc(f.L, gx, cy, 9, { lite: f.lite, glow: 0.5, glowW: 3, bloom: 0.45, bloomW: 5, rim: 5, hi: 7 }); GL.bead(f.L, gx, cy, 4, 7); }
      else if (stt === 'fail') { s.line([[gx - 5, cy - 5], [gx + 5, cy + 5]], 8, 2.5); s.line([[gx + 5, cy - 5], [gx - 5, cy + 5]], 8, 2.5); }
      else GL.sheet(f.L, { x: gx - 5, y: cy - 5, w: 10, h: 10, r: 5 }, { rim: 2, hi: 3, low: 1, spec: 0, catch: 0, rimW: 1.3, glow: 0, bloom: 0 });
    }
    const ls = p.steps.map((x) => T.fit(T.clean1(x.text), BODY_W - 44));
    f.text({ x: M + 36, y: STEP_Y, w: BODY_W - 36, h: th(STEP_ROWS) }, ls);
  },
};

// ---------- list ----------
const CELLS = [[M, 48], [290, 48], [M, 152], [290, 152]], CELL = { w: 254, h: 96 };
function valueGrid(f, it, items) {
  const s = f.s;
  items.slice(0, 4).forEach((x, i) => {
    const [cx, cy] = CELLS[i];
    GL.chip(f.L, { x: cx, y: cy, w: CELL.w, h: CELL.h, r: 13 }, { lite: f.lite });
    const v = T.cleanImg(x.value ?? '') || '-', size = s.shrink(v, CELL.w - 34, GL.TYPE.value, 200, THIN, 22);
    const vw = s.text(v, cx + 15, cy + 80, size, 8, 200, THIN);
    halo(f, { x: cx + 10, y: cy + 34, w: vw + 12, h: 56 }, 0.14);
  });
  // labels are native (crisp), one container per cell
  for (let i = 0; i < 4; i++) {
    const [cx, cy] = CELLS[i], x = items[i];
    f.text({ x: cx + 16, y: cy + 6, w: CELL.w - 32, h: th(1) }, [x ? T.fit(T.clean1(x.text), CELL.w - 36) : ' '], { bright: 2 });
  }
}

const list = {
  paginate(it) {
    const items = (Array.isArray(it.items) ? it.items : []).filter((x) => x && (x.text || x.value));
    const checks = items.some((x) => typeof x.checked === 'boolean');
    const values = !checks && items.some((x) => x.value != null && x.value !== '');
    const rows = BODY_LINES;
    if (values) {
      if (items.length <= 4 && items.length >= 2 && items.every((x) => T.cleanImg(x.text).length <= 24 && T.cleanImg(x.value ?? '').length <= 11)) return [{ mode: 'grid', items }];
      const vals = items.map((x) => T.clean1(x.value ?? '')), labs = items.map((x) => T.clean1(x.text));
      const vw = Math.min(220, Math.max(40, ...vals.map((v) => T.width(v)))) + 8;
      const pg = chunk([...items.keys()], rows);
      return pg.map((c) => ({ mode: 'values', vw, vals: c.map((i) => C.right(T.fit(vals[i], vw - 6), vw + 6)), labs: c.map((i) => T.fit(labs[i], BODY_W - vw - 24)) }));
    }
    const tw = BODY_W - 36;
    const pages = []; let cur = [], used = 0;
    for (const x of items) {
      let ls = T.lines(x.text, tw - 4); if (ls.length > 2) { ls = ls.slice(0, 2); ls[1] = T.fit(ls[1] + '...', tw - 4); }
      if (!ls.length) ls = [' '];
      if (used + ls.length > rows) { pages.push(cur); cur = []; used = 0; }
      cur.push({ lines: ls, checked: !!x.checked }); used += ls.length;
    }
    if (cur.length || !pages.length) pages.push(cur);
    const rowsOf = (c) => c.reduce((a, x) => a + x.lines.length, 0);
    if (!checks && pages.length === 1 && rowsOf(pages[0]) * 2 - 1 <= rows && pages[0].length <= 4) return [{ mode: 'plain', items: pages[0], gap: true }];
    return pages.map((c) => ({ mode: checks ? 'checks' : 'plain', items: c }));
  },
  draw(f, it, p) {
    if (p.mode === 'grid') return valueGrid(f, it, p.items);
    const s = f.s;
    if (p.mode === 'values') {
      // label (dim) on the left, value (bright) right-aligned, a caught-light hairline between rows
      f.text({ x: M, y: BODY_Y, w: BODY_W - p.vw - 8, h: th(BODY_LINES) }, p.labs, { bright: 2 });
      f.text({ x: BR - p.vw - 6, y: BODY_Y, w: p.vw + 6, h: th(BODY_LINES) }, p.vals);
      for (let k = 1; k < p.labs.length; k++) hl(f, M, BR, BODY_Y + k * LH + 1, 2);
      return;
    }
    const out = []; let row = 0; const marks = [], gaps = [];
    for (const x of p.items) {
      if (p.gap && row) { gaps.push(row); out.push(' '); row++; }
      marks.push({ row, checked: x.checked });
      x.lines.forEach((l) => out.push(l));
      row += x.lines.length;
    }
    for (const m of marks) {
      const cy = BODY_Y + m.row * LH + 13, x0 = M + 3;
      if (p.mode === 'plain') { GL.bead(f.L, x0 + 8, cy, 4.5, 5); continue; }
      glassBox(f, x0, cy - 8, 17, m.checked);
    }
    for (const g of gaps) hl(f, M + 36, M + 36 + 300, BODY_Y + g * LH + 13, 2);
    f.text({ x: M + 36, y: BODY_Y, w: BODY_W - 36, h: th(BODY_LINES) }, out.length ? out : [' ']);
  },
};

// ---------- chart ----------
// One text layout for bar / line / sparkline (switching between them never rebuilds):
//   text 5: axis labels (native, centred under the marks by padding)  y 177
//   text 6: stats / legend / caption, 2 lines, dim                     y 204
const WELL = { x: 16, y: 46, w: 536, h: 128, r: 14 };
const CH = { x: 30, y: 58, w: 506, h: 106 };
const AXIS_Y = 177, FOOT2_Y = 204;
function axisLine(marks) {
  // marks: [{x, text}] screen x of each label centre -> one native line padded to those centres
  let line = '';
  for (const m of marks) {
    const t = T.clean1(m.text); if (!t) continue;
    const want = Math.max(0, m.x - M - T.width(t) / 2);
    if (T.width(line) > want - 6 && line) continue; // would collide: skip
    line = T.padTo(line, Math.min(want, BODY_W - 6 - T.width(t))) + t;
  }
  return line || ' ';
}
function chartFooter(f, it, ser, extra = []) {
  const out = [...extra];
  if (ser.length > 1) out.push(T.fit(ser.map((x, i) => `${['■', '□', '·'][i]} ${T.clean1(x.name || 'Series ' + (i + 1))}`).join('    '), BODY_W - 4));
  if (it.caption) out.push(...T.lines(it.caption, BODY_W - 4));
  const ls = out.slice(0, 2);
  f.text({ x: M, y: FOOT2_Y, w: BODY_W, h: th(2) }, ls.length ? ls : [' '], { bright: 2 });
}
function bar(f, it, ser) {
  const s = f.s, n = Math.max(...ser.map((x) => x.values.length)), groups = ser.length;
  const all = ser.flatMap((x) => x.values); let lo = Math.min(0, ...all), hi = Math.max(0, ...all); if (hi === lo) hi = lo + 1;
  const top = CH.y + 18, bot = CH.y + CH.h;
  const yOf = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
  const slot = CH.w / n, bw = Math.max(5, Math.min(40, Math.floor((slot * 0.6 - (groups - 1) * 5) / groups)));
  const labels = ser[0].labels;
  const showVals = n * groups <= 14;
  const iMax = ser[0].values.indexOf(Math.max(...ser[0].values));
  GL.chip(f.L, WELL, { lite: f.lite });
  hl(f, CH.x, CH.x + CH.w, Math.round(yOf(0)) + 2, 3);
  const marks = [];
  for (let i = 0; i < n; i++) {
    const gx = CH.x + i * slot + (slot - (bw * groups + (groups - 1) * 5)) / 2;
    ser.forEach((x, g) => {
      const v = x.values[i]; if (v === undefined) return;
      const x0 = Math.round(gx + g * (bw + 5)), y1 = yOf(v), y0 = yOf(0), ya = Math.round(Math.min(y0, y1)), h = Math.max(4, Math.round(Math.abs(y1 - y0)));
      const peak = g === 0 && i === iMax && groups === 1;
      const r = Math.min(bw / 2, 6);
      // glass capsule: rim + specular + inner glow; the peak bar is filled with more light
      if (g === 0) GL.sheet(f.L, { x: x0, y: ya, w: bw, h, r }, { lite: f.lite, rim: peak ? 5 : 4, hi: 7, low: 3, spec: 8, streak: Math.min(44, bw * 0.6 + h * 0.4), catch: 6, catchLen: 12, rimW: bw < 14 ? 1.5 : 2.2, specW: bw < 14 ? 2 : 3, glow: peak ? 0.6 : 0.4, glowW: Math.min(6, bw / 2), fill: 0.1, lip: 0.18, bloom: peak ? 0.4 : 0.18, bloomW: peak ? 6 : 4 });
      else GL.sheet(f.L, { x: x0, y: ya, w: bw, h, r }, { lite: f.lite, rim: g === 1 ? 3 : 2, hi: 5, low: 2, spec: 6, streak: Math.min(30, bw * 0.5 + h * 0.3), catch: 0, rimW: 1.5, specW: 2, glow: 0, fill: 0.06, bloom: 0 });
      if (peak && !f.lite) GL.fillDensity(f.L, { x: x0 + 3, y: ya + 3, w: bw - 6, h: h - 6 }, () => 0.5, 3);
      if (showVals) s.text(fmt(v), x0 + bw / 2, v >= 0 ? ya - 6 : ya + h + 15, 14, peak ? 8 : 6, 600, SANS, 'center');
    });
    if (labels && labels[i]) marks.push({ x: CH.x + i * slot + slot / 2, text: labels[i] });
  }
  f.text({ x: M, y: AXIS_Y, w: BODY_W, h: th(1) }, [axisLine(marks)], { bright: 2 });
  chartFooter(f, it, ser);
}
function lineChart(f, it, ser, sparkOnly) {
  const s = f.s, all = ser.flatMap((x) => x.values);
  let lo = Math.min(...all), hi = Math.max(...all); if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const r = { x: CH.x + 4, y: CH.y + 8, w: CH.w - 84, h: CH.h - 18 };
  const maxN = Math.max(...ser.map((q) => q.values.length));
  GL.chip(f.L, WELL, { lite: f.lite });
  ser.forEach((x, g) => {
    if (g === 0) return;
    const sub = { ...r, w: (r.w * (x.values.length - 1)) / Math.max(1, maxN - 1) };
    s.g.setLineDash(g === 1 ? [7, 6] : [2, 6]);
    spark(f, x.values, sub, { glow: false, lw: 2, l: g === 1 ? 6 : 5, dot: false, lo, hi });
    s.g.setLineDash([]);
  });
  const x0 = ser[0];
  const sub = { ...r, w: (r.w * (x0.values.length - 1)) / Math.max(1, maxN - 1) };
  const pts = spark(f, x0.values, sub, { lw: sparkOnly ? 2.5 : 3, lo, hi, floor: WELL.y + WELL.h - 5 });
  if (pts) {
    const p = pts[pts.length - 1];
    const endLbl = fmtFull(x0.values[x0.values.length - 1]);
    const lw = s.measure(endLbl, 18, 600);
    if (p[0] + 14 + lw <= WELL.x + WELL.w - 10) s.text(endLbl, p[0] + 14, p[1] + 6, 18, 8, 600);
    else s.text(endLbl, WELL.x + WELL.w - 12, p[1] < r.y + 24 ? p[1] + 26 : p[1] - 12, 18, 8, 600, SANS, 'right');
    if (sparkOnly) {
      const iH = x0.values.indexOf(Math.max(...x0.values)), iL = x0.values.indexOf(Math.min(...x0.values));
      if (iH !== x0.values.length - 1) GL.bead(f.L, pts[iH][0], pts[iH][1], 3.5, 5);
      if (iL !== x0.values.length - 1) GL.bead(f.L, pts[iL][0], pts[iL][1], 3.5, 5);
    }
  }
  const marks = [];
  const labels = x0.labels; const n = x0.values.length;
  if (!sparkOnly && labels && n > 1) {
    const idx = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : [0, n - 1];
    for (const i of idx) if (labels[i]) marks.push({ x: r.x + (i * sub.w) / (n - 1), text: labels[i] });
  }
  f.text({ x: M, y: AXIS_Y, w: BODY_W, h: th(1) }, [marks.length ? axisLine(marks) : ' '], { bright: 2 });
  chartFooter(f, it, ser, [T.fit(stats(x0.values, it.unit), BODY_W - 4)]);
}
const TABLE_ROWS = 6, TROW_Y = BODY_Y + LH + 4;
function table(f, it, ser, p) {
  const labels = ser[0].labels || [];
  const ncol = ser.length;
  const lblW = Math.min(260, Math.max(80, ...p.rows.map((i) => T.width(T.clean1(labels[i] ?? `#${i + 1}`)) + 20)));
  const right = Array.from({ length: ncol }, (_, j) => Math.round(lblW + ((BODY_W - 4 - lblW) * (j + 1)) / ncol));
  // header: native, dim; a caught-light hairline under it
  let hdr = '';
  ser.forEach((x, j) => { const nm = T.fit(T.clean1(x.name || (ncol === 1 ? (it.unit || 'Value') : `Col ${j + 1}`)), 140); hdr = T.padTo(hdr, right[j] - T.width(nm)) + nm; });
  f.text({ x: M, y: BODY_Y, w: BODY_W, h: th(1) }, [hdr || ' '], { bright: 2 });
  hl(f, M - 4, BR + 4, BODY_Y + LH + 1, 4);
  const lines = p.rows.map((i) => {
    let line = T.fit(T.clean1(labels[i] ?? `#${i + 1}`), lblW - 12);
    ser.forEach((x, j) => { const v = x.values[i]; const t = v === undefined ? '' : fmt(v); line = T.padTo(line, right[j] - T.width(t)) + t; });
    return line;
  });
  if (it.caption && p.last && lines.length < TABLE_ROWS) lines.push(T.fit(T.clean1(it.caption), BODY_W - 4));
  f.text({ x: M, y: TROW_Y, w: BODY_W, h: th(TABLE_ROWS) }, lines.length ? lines : [' ']);
}
const chart = {
  paginate(it) {
    const ser = seriesOf(it);
    if (it.chart === 'table' && ser.length) {
      const n = Math.max(...ser.map((x) => x.values.length));
      const pages = chunk([...Array(n).keys()], TABLE_ROWS);
      return pages.map((rows, i) => ({ rows, last: i === pages.length - 1 }));
    }
    return [{}];
  },
  draw(f, it, p) {
    const ser = seriesOf(it);
    if (!ser.length) { f.text({ x: M, y: BODY_Y, w: BODY_W, h: th(1) }, ['No data']); return; }
    if (it.chart === 'table') return table(f, it, ser, p);
    if (it.chart === 'bar') return bar(f, it, ser);
    return lineChart(f, it, ser, it.chart === 'sparkline');
  },
};

// ---------- image ----------
export function imageSize(buf) {
  try {
    if (buf[0] === 0x89 && buf[1] === 0x50) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    if (buf[0] === 0x47 && buf[1] === 0x49) return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const t = buf.toString('ascii', 12, 16);
      if (t === 'VP8X') return [1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3)];
      if (t === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
      if (t === 'VP8L') { const b = buf.readUInt32LE(21); return [1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff)]; }
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch { /* unknown */ }
  return null;
}
function fitBox(a, bw, bh, cover) {
  let w, h;
  if (cover) { w = bw; h = bh; } else if (a >= bw / bh) { w = bw; h = Math.round(bw / a); } else { h = bh; w = Math.round(bh * a); }
  return { w: Math.max(40, Math.min(bw, w)), h: Math.max(40, Math.min(bh, h)) };
}
// Photo area inside the front panel: between the header row and the strip.
const PH_TOP = 46, PH_BOT = 254;
const image = {
  paginate() { return [{}]; },
  async draw(f, it) {
    const glass = await import('../../glassimg.mjs');
    const buf = Buffer.isBuffer(it.imageBuffer) ? it.imageBuffer : null;
    const cap = T.clean1(it.caption || '');
    const dim = buf ? imageSize(buf) : null;
    const a = dim && dim[0] > 0 && dim[1] > 0 ? dim[0] / dim[1] : 1.5;
    const cover = it.fit === 'cover';
    const mode = ['photo', 'bitmap', 'flat', 'edge'].includes(it.mode) ? it.mode : 'photo';
    // Portrait-ish: picture left in its glass frame, caption right.
    const side = !cover && a < 1.25;
    let area;
    if (side) {
      const sz = fitBox(a, 268, PH_BOT - PH_TOP, false);
      area = { x: 18, y: PH_TOP + Math.round((PH_BOT - PH_TOP - sz.h) / 2), w: sz.w, h: sz.h };
    } else {
      const bh = cap ? 180 : PH_BOT - PH_TOP;
      const sz = fitBox(a, 532, bh, cover);
      area = { x: Math.round(18 + (532 - sz.w) / 2), y: PH_TOP + Math.round((bh - sz.h) / 2), w: sz.w, h: sz.h };
    }
    const frame = { ...area, r: 12 };
    let ok = false;
    if (buf) {
      try {
        const gray = await glass.loadGray(buf, area.w, area.h, { fit: cover ? 'cover' : 'contain' });
        const px = P.tonePhoto(gray, area.w, area.h, { mode, invert: !!it.invert });
        const lv = new Uint8Array(px.length); for (let i = 0; i < px.length; i++) lv[i] = Math.min(8, Math.round(px[i] / 17));
        GL.blit(f.L, lv, area.x, area.y, area.w, area.h, frame);
        // the photo sits in a glass frame: rim + specular over its edge, bloom outside
        GL.sheet(f.L, frame, { lite: f.lite, rim: 4, hi: 7, low: 3, spec: 8, streak: 110, catch: 6, catchLen: 60, glow: 0, bloom: 0.4, bloomW: 7 });
        ok = true;
      } catch (e) { if (process.env.CANVAS_DEBUG) console.warn('[canvas-render] image', e.message); }
    }
    if (!ok) {
      const s = f.s;
      GL.disc(f.L, M + 22, 82, 20, { lite: f.lite });
      I.stateGlyph(s, 'warn', M + 22, 82, 10, 8);
      s.text("Picture couldn't be shown", M + 56, 89, 20, 8, 500);
      f.text({ x: M, y: 120, w: BODY_W, h: th(1) }, [cap ? T.fit(cap, BODY_W - 4) : ' '], { bright: 2 });
      return;
    }
    if (side) {
      const x = area.x + area.w + 22, w = BR - x;
      const cl = cap ? T.lines(cap, w - 4).slice(0, 7) : [];
      const lead = Math.max(0, Math.round((8 - cl.length) / 2) - 1);
      f.text({ x, y: BODY_Y, w, h: th(BODY_LINES) }, cl.length ? [...Array(lead).fill(''), ...cl] : [' '], { bright: 2 });
    } else if (cap) {
      f.text({ x: M, y: FOOT_Y, w: BODY_W, h: th(1) }, [T.fit(cap, BODY_W - 4)], { bright: 2 });
    }
  },
};

export const KINDS = { card, number, status, list, chart, image };
