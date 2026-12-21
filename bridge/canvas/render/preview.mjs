// Preview (round 3, glass): renders every visual type and every navigation state to PNGs that simulate the
// glasses, validates each view against the hub contract, and writes a manifest for the report PDF.
//   node render/preview.mjs [shotName ...]   -> render/_preview/{*.png, manifest.json, _sheet*.png}
// Simulation: black = see-through, green; image level L shown at sqrt(L/8) (measured on round-1 Even
// simulator screenshots), native text drawn at its rect with the firmware's advances, text brightness
// 0-4 as dimmer greens.
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import * as R from './index.mjs';
import { SAMPLES } from './samples.mjs';
import { width as fwWidth } from '../../textfit.mjs';
import * as glass from '../../glassimg.mjs';

GlobalFonts.registerFromPath('/System/Library/Fonts/HelveticaNeue.ttc');
const OUT = join(dirname(fileURLToPath(import.meta.url)), '_preview');
const GREEN = [88, 255, 147];
// measured by r3-research on the Even simulator 0.9.5: gray4 0..9 -> alpha below (saturates at 9);
// native textColor 0..4 = gray4 2/4/5/7/15
const ALPHA = [0, 96, 131, 157, 179, 197, 214, 230, 244, 255, 255, 255, 255, 255, 255, 255];
const TEXT_LEVEL = [2, 4, 5, 7, 15].map((g) => ALPHA[g] / 255);

// ---------- hub contract (mirror of validateView in canvas/index.mjs, plus round-2 rules) ----------
function validate(v) {
  const errs = [];
  if (!v || typeof v.key !== 'string' || !v.key) errs.push('missing key');
  const T = v.texts || [], I = v.images || [];
  if (T.length < 1 || T.length > 8) errs.push('texts 1-8');
  if (I.length > 4) errs.push('images 0-4');
  if (T.length + I.length > 12) errs.push('>12 containers');
  if (T.filter((t) => t.capture === true).length !== 1) errs.push('capture count');
  const ids = new Set();
  for (const t of T) {
    if (!Number.isInteger(t.id) || t.id < 1 || t.id > 8 || typeof t.text !== 'string') errs.push('bad text ' + t.id);
    if (ids.has(t.id)) errs.push('dup ' + t.id); ids.add(t.id);
    if (t.text.endsWith('\n')) errs.push(`text ${t.id} ends with newline`);
    if (Buffer.byteLength(t.text) > 999) errs.push(`text ${t.id} > 999 bytes`);
    const lines = t.text.split('\n').length; if (lines * 27 > t.h + 3 && !t.capture) errs.push(`text ${t.id} overflows (${lines} lines in ${t.h}px)`);
    if (t.capture && t.text.includes('\n')) errs.push('capture has newlines');
  }
  for (const im of I) {
    if (!Number.isInteger(im.id) || im.id < 10 || im.id > 13) errs.push('bad image id');
    if (!(Number.isInteger(im.w) && Number.isInteger(im.h) && im.w >= 20 && im.w <= 288 && im.h >= 20 && im.h <= 144)) errs.push(`image ${im.id} size ${im.w}x${im.h}`);
    if (im.x < 0 || im.y < 0 || im.x + im.w > 576 || im.y + im.h > 288) errs.push(`image ${im.id} off screen`);
    if (Buffer.byteLength(im.raw, 'base64') !== im.w * im.h) errs.push(`image ${im.id} raw size`);
    if (ids.has(im.id)) errs.push('dup ' + im.id); ids.add(im.id);
  }
  if (v.anim && (!Number.isInteger(v.anim.id) || !Array.isArray(v.anim.steps) || v.anim.steps.length > 6 || v.anim.ms < 120)) errs.push('bad anim');
  // round 3: native glyphs replace the image pixels under them (r3-research), so text may sit over
  // sparse dim glass, but never over bright image pixels (level >= 6: glyphs vanish). Checked on the
  // glyph band of every line (x from pad to the line's firmware width, y +4..+24), not the whole rect.
  const ov = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const raws = I.map((im) => ({ im, raw: Buffer.from(im.raw, 'base64') }));
  for (const t of T) {
    if (t.capture || !t.text.trim()) continue;
    let bright = 0, dim = 0;
    t.text.split('\n').forEach((line, k) => {
      const lw = fwWidth(line.replace(/^ +/, '')), lead = fwWidth(line) - lw;
      if (!line.trim()) return;
      const gx0 = t.x + (t.pad ?? 4) + lead, gx1 = Math.min(t.x + t.w, gx0 + lw), gy0 = t.y + (t.pad ?? 4) + 4 + k * 27, gy1 = gy0 + 20;
      for (const { im, raw } of raws) {
        for (let y = Math.max(gy0, im.y); y < Math.min(gy1, im.y + im.h); y++) for (let x = Math.max(gx0, im.x); x < Math.min(gx1, im.x + im.w); x++) {
          const l = Math.round(raw[(y - im.y) * im.w + (x - im.x)] / 17);
          if (l >= 6) bright++; else if (l >= 2) dim++;
        }
      }
    });
    if (bright > 3) errs.push(`text ${t.id} glyphs over bright image pixels (${bright})`);
    if (dim > 24) errs.push(`text ${t.id} glyphs over level>=2 glass (${dim})`);
  }
  for (let a = 0; a < T.length; a++) for (let b = a + 1; b < T.length; b++) if (!T[a].capture && !T[b].capture && T[a].text.trim() && T[b].text.trim() && ov(T[a], T[b])) errs.push(`texts ${T[a].id}/${T[b].id} overlap`);
  return errs;
}
const layoutSig = (v) => JSON.stringify({ t: v.texts.map((t) => [t.id, t.x, t.y, t.w, t.h, t.bright ?? 4]), i: v.images.map((i) => [i.id, i.x, i.y, i.w, i.h, i.hash]) });

/** Mini version of the hub's normalization: tool args -> Item (fetch image sources once). */
const fetched = new Map();
async function toItem(name, tool, args, i = 0) {
  const kind = tool.replace(/^canvas_/, '');
  const it = { id: `${name}${i ? '-' + i : ''}`, ts: Date.now(), kind, ...args };
  if (kind === 'image') {
    const src = String(args.source || '');
    if (src.startsWith('data:')) { const c = src.indexOf(','); it.imageBuffer = Buffer.from(src.slice(c + 1), src.slice(0, c).includes(';base64') ? 'base64' : 'utf8'); }
    else {
      if (!fetched.has(src)) { const r = await fetch(src, { headers: { 'user-agent': 'g2-canvas-preview/0.2 (personal smart-glasses display)' }, signal: AbortSignal.timeout(20000) }); fetched.set(src, Buffer.from(await r.arrayBuffer())); }
      it.imageBuffer = fetched.get(src);
    }
    it.fit = args.fit || 'contain'; it.mode = args.mode || 'photo';
    delete it.source;
  }
  if (kind === 'deck') it.pages = await Promise.all(args.pages.map(async (p, k) => p.kind === 'image' ? toItem(name, 'canvas_image', p, k + 1) : { ...p }));
  return it;
}

function simulate(view, { boxes = false, textOverride } = {}) {
  const c = createCanvas(576, 288), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 576, 288);
  const img = g.getImageData(0, 0, 576, 288), d = img.data;
  for (const t of view.images) {
    const raw = Buffer.from(t.raw, 'base64');
    for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) {
      const v = raw[y * t.w + x], k = ALPHA[Math.round(v / 17)] / 255, o = ((t.y + y) * 576 + t.x + x) * 4;
      d[o] = GREEN[0] * k; d[o + 1] = GREEN[1] * k; d[o + 2] = GREEN[2] * k;
    }
  }
  g.putImageData(img, 0, 0);
  g.font = '400 19px "Helvetica Neue"'; g.textBaseline = 'alphabetic';
  for (const t0 of view.texts) {
    const t = textOverride && textOverride[t0.id] != null ? { ...t0, text: textOverride[t0.id] } : t0;
    const k = TEXT_LEVEL[t.bright ?? 4], pad = t.pad ?? 4;
    g.fillStyle = `rgb(${GREEN.map((v) => Math.round(v * k)).join(',')})`;
    g.save(); g.beginPath(); g.rect(t.x, t.y, t.w, t.h); g.clip();
    t.text.split('\n').forEach((l, i) => { const cps = [...l]; let pre = ''; for (const ch of cps) { g.fillText(ch, t.x + pad + fwWidth(pre), t.y + pad + 20 + i * 27); pre += ch; } });
    g.restore();
  }
  if (boxes) {
    g.lineWidth = 1; g.setLineDash([3, 3]);
    g.strokeStyle = 'rgba(255,60,60,.8)'; for (const t of view.images) g.strokeRect(t.x + 0.5, t.y + 0.5, t.w - 1, t.h - 1);
    g.strokeStyle = 'rgba(90,140,255,.8)'; for (const t of view.texts) if (!t.capture) g.strokeRect(t.x + 0.5, t.y + 0.5, t.w - 1, t.h - 1);
    g.setLineDash([]);
  }
  return c;
}

/** Round-1 photo tone (glassimg ceiling 0.32, gamma 1.5, dust cut), for the before/after shot. */
async function round1Photo(buf) {
  const area = { x: 0, y: 36, w: 576, h: 216 };
  const px = await glass.loadGray(buf, area.w, area.h, { fit: 'cover' });
  const r = await glass.renderForGlasses(null, { gray: px, area, mode: 'photo', toneCeil: 0.32, gamma: 1.5 });
  const images = r.tiles.map((t, i) => { const p = Buffer.from(t.raw, 'base64'); for (let k = 0; k < p.length; k++) { p[k] = p[k] < 26 ? 0 : Math.round(p[k] / 17) * 17; } return { id: 10 + i, x: t.x, y: t.y, w: t.w, h: t.h, hash: 'r1', raw: p.toString('base64') }; });
  return { key: 'r1', texts: [{ id: 1, x: 0, y: 0, w: 576, h: 288, text: ' ', capture: true, pad: 0 }, { id: 2, x: 24, y: 7, w: 400, h: 30, text: 'Round 1 tone (before)', pad: 0, bright: 2 }], images };
}

// ---------- shots ----------
const ALL = Object.keys(SAMPLES);
const nth = (name) => ({ n: ALL.length - ALL.indexOf(name), count: ALL.length });
const SHOTS = [];
const add = (name, label, sample, page = 0, ctx = {}, extra = {}) => SHOTS.push({ name, label, sample, page, ctx, ...extra });
// every visual type, as the newest item (no corner), page 1
for (const n of ALL) add(`type_${n}`, `Type: ${n.replace(/_/g, ' ')}`, n, 0, { pos: { n: 1, count: ALL.length } });
// multi-page items: every page
add('page_card_long_p2', 'Long text, page 2 (continuation cue)', 'card_long', 1, { pos: { n: 1, count: 7 } });
add('page_card_long_last', 'Long text, last page (end)', 'card_long', -1, { pos: { n: 1, count: 7 } });
add('page_chart_table_p2', 'Table, page 2', 'chart_table', 1, {});
add('page_deck_p2', 'Deck, page 2', 'deck_3', 1, {});
add('page_deck_p3', 'Deck, page 3', 'deck_3', 2, {});
// navigation states
add('nav_new', 'NEW cue (one unseen push, arrival)', 'status_ok', 0, { pos: { n: 1, count: 7 }, isNew: true, newIndex: 1, newCount: 1, pulse: true });
add('nav_new_1of3', 'NEW 1/3 (three unseen on connect)', 'card_icon', 0, { pos: { n: 1, count: 7 }, isNew: true, newIndex: 1, newCount: 3 });
add('nav_history_pos', 'History position (3 of 7, not newest)', 'number_delta', 0, { pos: { n: 3, count: 7 } });
add('nav_boundary_older', 'Boundary bump: older', 'card_long', -1, { pos: { n: 1, count: 7 }, strip: { kind: 'older', text: '» older · Groceries' } });
add('nav_boundary_newer', 'Boundary bump: newer', 'list_checks', 0, { pos: { n: 3, count: 7 }, strip: { kind: 'newer', text: '« newer · Session notes' } });
add('nav_boundary_end', 'Boundary: end of history', 'status_info', 0, { pos: { n: 7, count: 7 }, strip: { kind: 'end', text: 'end of history' } });
add('nav_boundary_newest', 'Boundary: already newest', 'card_icon', 0, { pos: { n: 1, count: 7 }, strip: { kind: 'newest', text: '« top · newest' } });
add('nav_peek', 'Hold to peek', 'chart_bar', 0, { pos: { n: 3, count: 7 }, corner: { kind: 'peek', text: '3 of 7' }, strip: { kind: 'peek', text: '3 of 7 · 2 h ago · claude.ai' } });
add('nav_toast', 'New push while reading (toast)', 'card_long', 1, { pos: { n: 2, count: 8 }, corner: { kind: 'toast', text: '● new · Pick up Sam' }, strip: { kind: 'hint', text: 'double-tap for newest' } });
add('style_lite_card', 'style: lite (card)', 'card_text', 0, {}, { style: 'lite' });
add('style_lite_number', 'style: lite (number)', 'number_delta', 0, {}, { style: 'lite' });
add('style_lite_chart', 'style: lite (line chart)', 'chart_line', 0, {}, { style: 'lite' });
add('style_lite_long_p2', 'style: lite (long text, page 2)', 'card_long', 1, {}, { style: 'lite' });
add('photo_tone_after', 'Photo tone, round 2 (after)', 'image_full', 0, {});
add('photo_edge', 'Photo, edge mode', 'image_edge', 0, {});
add('photo_edge_portrait', 'Portrait, edge mode', 'image_portrait_edge', 0, {});
const SPECIALS = [
  ['special_hidden', 'Hidden (tap)', () => R.renderHidden()],
  ['special_idle_empty', 'Home, empty', () => R.renderIdle({ connected: true, historyCount: 0, unseenCount: 0 })],
  ['special_idle_history', 'Home, all caught up', () => R.renderIdle({ connected: true, historyCount: 7, unseenCount: 0, newestTitle: 'Backup complete', newestAge: 2 * 3600e3 })],
  ['special_idle_offline', 'Home, offline', () => R.renderIdle({ connected: false, historyCount: 7, unseenCount: 0, newestTitle: 'Backup complete', newestAge: '2 h ago' })],
  ['special_idle_legacy', 'Home, old hub (connected only)', () => R.renderIdle({ connected: true })],
  ['special_help', 'Gesture help card', () => R.renderHelp()],
];

const only = process.argv.slice(2);
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const results = [], problems = [];
const items = {};
for (const sh of SHOTS) {
  if (only.length && !only.includes(sh.name)) continue;
  const { tool, args } = SAMPLES[sh.sample];
  let item = items[sh.sample] || (items[sh.sample] = await toItem(sh.sample, tool, args));
  if (sh.style) item = { ...item, id: item.id + '-' + sh.style, style: sh.style };
  const n = await R.pages(item);
  const p = sh.page < 0 ? n - 1 : Math.min(sh.page, n - 1);
  const ctx = { history: { index: 0, count: 1 }, pos: { n: 1, count: 1 }, page: { index: p, count: n }, isNew: false, newIndex: null, newCount: 0, strip: null, corner: null, pulse: false, ...sh.ctx };
  ctx.page = { index: p, count: n };
  const t0 = performance.now();
  const view = await R.renderPage(item, p, ctx);
  const ms = Math.round(performance.now() - t0);
  // LAYOUT RULE: the same item+page with a plain ctx must give the same layout
  const plain = await R.renderPage(item, p, { page: { index: p, count: n }, pos: { n: 1, count: 1 } });
  const errs = validate(view); if (layoutSig(plain) !== layoutSig(view)) errs.push('layout depends on ctx');
  results.push({ name: sh.name, label: sh.label, view, ms, errs, pages: `${p + 1}/${n}` });
}
for (const [name, label, fn] of SPECIALS) {
  if (only.length && !only.includes(name)) continue;
  const view = await fn();
  results.push({ name, label, view, ms: 0, errs: validate(view), pages: '' });
}
if (!only.length || only.includes('photo_tone_before')) {
  const view = await round1Photo(items.image_full?.imageBuffer || (await toItem('image_full', SAMPLES.image_full.tool, SAMPLES.image_full.args)).imageBuffer);
  results.push({ name: 'photo_tone_before', label: 'Photo tone, round 1 (before)', view, ms: 0, errs: [], pages: '' });
}
const manifest = [];
for (const r of results) {
  const file = r.name + '.png';
  writeFileSync(join(OUT, file), await simulate(r.view).encode('png'));
  // pulse: also render the first animation frame
  if (r.view.anim) writeFileSync(join(OUT, r.name + '_anim0.png'), await simulate(r.view, { textOverride: { [r.view.anim.id]: r.view.anim.steps[0] } }).encode('png'));
  const st = r.view.stats || { tiles: r.view.images.length, sec: 0 };
  if (!r.view.stats) { let sec = 0; for (const im of r.view.images) sec += 0.3 + 0.03 * (deflateSync(Buffer.from(im.raw, 'base64'), { level: 1 }).length / 2048); st.sec = Math.round(sec * 100) / 100; }
  r.st = st;
  r.litPct = Math.round(r.view.images.reduce((a, t) => a + [...Buffer.from(t.raw, 'base64')].filter(Boolean).length, 0) / (576 * 288) * 1000) / 10;
  r.lz = r.view.images.reduce((a, t) => a + deflateSync(Buffer.from(t.raw, 'base64'), { level: 1 }).length, 0);
  manifest.push({ name: r.name, label: r.label, png: join(OUT, file), tiles: r.view.images.length, texts: r.view.texts.length, estSeconds: st.sec, deflateBytes: r.lz, litPct: r.litPct, pages: r.pages, errors: r.errs, anim: r.view.anim ? r.view.anim.steps : undefined });
  if (r.errs.length) problems.push(`${r.name}: ${r.errs.join('; ')}`);
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));

const PER = 8, CW = 576, CH = 288 + 30;
for (let s = 0; s * PER < results.length; s++) {
  const part = results.slice(s * PER, s * PER + PER), rows = Math.ceil(part.length / 2);
  const c = createCanvas(CW * 2 + 30, rows * (CH + 10) + 10), g = c.getContext('2d');
  g.fillStyle = '#1a1d1c'; g.fillRect(0, 0, c.width, c.height);
  part.forEach((r, i) => {
    const x = 10 + (i % 2) * (CW + 10), y = 10 + Math.floor(i / 2) * (CH + 10);
    g.drawImage(simulate(r.view, { boxes: true }), x, y + 26);
    g.fillStyle = r.errs.length ? '#f88' : '#ddd'; g.font = '500 14px "Helvetica Neue"';
    g.fillText(`${r.name}  ·  ${r.st.tiles} tiles  ·  deflate ${r.lz} B  ·  ~${r.st.sec}s BLE${r.errs.length ? '  ·  ' + r.errs[0] : ''}`, x, y + 17);
  });
  writeFileSync(join(OUT, `_sheet${s + 1}.png`), await c.encode('png'));
}
for (const r of results) console.log(`${r.name.padEnd(28)} ${r.pages.padEnd(5)} lit ${String(r.litPct).padStart(4)}% tiles ${r.st.tiles}  deflate ${String(r.lz).padStart(6)}  ~${r.st.sec}s  texts ${r.view.texts.length}  ${r.ms} ms${r.errs.length ? '  ERR ' + r.errs.join('; ') : ''}`);
console.log(problems.length ? `\n${problems.length} views with problems` : '\nall views valid');
