// Canvas chrome (round 3, glass): the parts every page shares, and the rules that keep them cheap.
//
// Fixed geometry (LAYOUT RULE: ids, rects and tiles depend only on item + page, never on ctx):
//   text 1  capture   0,0 576x288, always ' ' (behind everything, never overflows)
//   text 2  corner    top right inside the front panel: history position / NEW / toast / peek (dim)
//   text 3  strip     bottom row: page counter `2/5  »` or the hub's strip text (dim, right-aligned);
//                     on multi-page items it sits in an open-left glass pill (drawn from page COUNT only)
//   text 4  title     header row, right of the glass header pill (spark + HEADER word)
//   text 5-8          content
//   images 10-13      ALWAYS the four 288x144 quadrants (TL, TR, BL, BR): one canonical image layout
//                     for every glass page, so paging / same-kind switching never rebuilds and only
//                     quadrants whose hash changed are re-sent.
// Only texts 2 and 3 change with ctx, so the hub can update position, NEW, toasts and peeks as
// text-only upgrades.
const V = new URL(import.meta.url).search;
const G = await import('./gfx.mjs' + V);
const T = await import('./text.mjs' + V);
const I = await import('./icons.mjs' + V);
const GL = await import('./glass.mjs' + V);

export const M = 24;
export const CAPTURE = { x: 0, y: 0, w: 576, h: 288 };
export const CORNER = { x: 352, y: 12, w: 198, h: 30 };
export const STRIP = { x: 24, y: 258, w: 520, h: 27 };
export const STRIP_PILL = { x: 392, y: 259, w: 162, h: 25 };
export const TITLE_Y = 12, TITLE_H = 30;
export const BODY_Y = 42;            // first content line (8 native lines end at 258 = strip top)
export const BODY_W = 520;           // x 24..544 (front panel rim at 562)
export const BODY_R = M + BODY_W;
export const BODY_LINES = 8;
export const CONTENT_BOTTOM = 256;   // image content stays above the strip
export const CORNER_BRIGHT = 2, STRIP_BRIGHT = 2;
export const QUADS = [{ x: 0, y: 0, w: 288, h: 144 }, { x: 288, y: 0, w: 288, h: 144 }, { x: 0, y: 144, w: 288, h: 144 }, { x: 288, y: 144, w: 288, h: 144 }];

// ---------- header words ----------
const STATUS_WORD = { ok: 'Done', warn: 'Heads up', error: 'Problem', busy: 'Working on it', info: 'FYI' };
/** Auto header by kind (item.header overrides, max 24 chars). */
export function headerWord(it, deck) {
  const own = T.cleanImg(it?.header || '').slice(0, 24);
  if (own) return own;
  if (deck) { const d = T.cleanImg(deck.header || '').slice(0, 24); return d || 'Briefing'; }
  switch (it?.kind) {
    case 'status': return STATUS_WORD[it.state] || 'FYI';
    case 'card': return 'Note';
    case 'list': return (Array.isArray(it.items) && it.items.some((x) => x && typeof x.checked === 'boolean')) ? 'To do' : 'List';
    case 'number': return 'By the numbers';
    case 'chart': return it.chart === 'table' ? 'Table' : 'Trend';
    case 'image': return 'Look';
    case 'deck': return 'Briefing';
    default: return 'Claude';
  }
}

// ---------- the signature spark ----------
// A Claude-style burst: 11 tapered rays of uneven length around a small hub. Drawn, not a glyph.
const RAYS = [1, 0.74, 0.93, 0.68, 0.98, 0.78, 0.9, 0.7, 0.96, 0.76, 0.86];
export function spark(s, cx, cy, r, l = 8) {
  const g = s.g; g.fillStyle = G.lv(l);
  const n = RAYS.length;
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n + (i % 3 === 1 ? 0.05 : 0);
    const len = r * RAYS[i], w0 = Math.max(1.2, r * 0.17), w1 = Math.max(0.6, r * 0.05);
    const ca = Math.cos(a), sa = Math.sin(a), px = -sa, py = ca;
    const x0 = cx + ca * r * 0.12, y0 = cy + sa * r * 0.12, x1 = cx + ca * len, y1 = cy + sa * len;
    g.beginPath();
    g.moveTo(x0 + px * w0 / 2, y0 + py * w0 / 2); g.lineTo(x1 + px * w1 / 2, y1 + py * w1 / 2);
    g.arc(x1, y1, w1 / 2, a + Math.PI / 2, a - Math.PI / 2, true);
    g.lineTo(x0 - px * w0 / 2, y0 - py * w0 / 2); g.closePath(); g.fill();
  }
  s.dot(cx, cy, Math.max(1.5, r * 0.2), l);
}

// ---------- header row: spark + HEADER word inside a glass pill (image), title native after it ----------
const WORD = { size: 12, weight: 600, track: 1.6, level: 6 };
function tracked(s, str, x, y, l) {
  s.font(WORD.size, WORD.weight); const g = s.g; g.fillStyle = G.lv(l); g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  let cx = x; for (const ch of str) { g.fillText(ch, cx, y); cx += g.measureText(ch).width + WORD.track; }
  return cx - x - WORD.track;
}
const PILL_Y = 17, PILL_H = 23, PILL_X = 13;
/**
 * Draw the header pill onto surface s (content) and level buffer L (glass). Returns where the
 * native title may start. lite: rim only.
 */
export function drawHead(s, L, word, { icon, lite } = {}) {
  const cy = PILL_Y + PILL_H / 2;
  if (s) spark(s, PILL_X + 13, cy, 8, 8);
  let x = PILL_X + 27;
  const w = word ? T.cleanImg(word).toUpperCase() : '';
  const meas = s || new G.Surface();
  const fitW = w ? meas.fit(w, 190, WORD.size, WORD.weight) : '';
  if (fitW) { const ww = s ? tracked(s, fitW, x, cy + 4.5, WORD.level) : trackedW(meas, fitW); x += ww + 4; }
  if (icon && I.ICONS[icon]) { if (s) I.drawIcon(s, icon, x + 11, cy, 6); x += 24; }
  const pw = Math.ceil(x + 9 - PILL_X);
  if (L) GL.pill(L, { x: PILL_X, y: PILL_Y, w: pw, h: PILL_H }, { lite });
  return { titleX: PILL_X + pw + 9 };
}
function trackedW(s, str) { s.font(WORD.size, WORD.weight); let w = 0; for (const ch of str) w += s.g.measureText(ch).width + WORD.track; return Math.max(0, w - WORD.track); }

// ---------- corner + strip text ----------
// The hub writes strip/corner override text; it is cleaned like any untrusted text, but our own cue
// glyphs (▲ ▼) are kept.
function cleanChrome(s) {
  const keep = String(s ?? '').replace(/[\r\n\t]+/g, ' ').split(/([▲▼])/);
  return keep.map((p) => (p === '▲' || p === '▼' ? p : T.clean1(p))).join('').replace(/\s{2,}/g, ' ').trim();
}
const ARROW_W = 20; // ▲/▼ are not in textfit's verified set; pretext still measures them
function wOf(s) { let w = 0; for (const part of s.split(/([▲▼])/)) w += part === '▲' || part === '▼' ? ARROW_W : T.width(part); return w; }
function fitChrome(s, px) {
  if (wOf(s) <= px) return s;
  while (s.length > 1 && wOf(s + '...') > px) s = s.slice(0, -1);
  return s.trimEnd() + '...';
}
/** Right-align a short string in a container of width w (proportional font: pad with spaces). */
export function right(s, w) {
  s = fitChrome(s, w - 6); if (!s) return ' ';
  return T.padTo('', Math.max(0, w - 6 - wOf(s))) + s;
}
export function centre(s, w) { s = T.fit(s, w - 6); return T.padTo('', Math.max(0, (w - 6 - T.width(s)) / 2)) + s; }

export function cornerText(ctx = {}) {
  if (ctx.corner && ctx.corner.text) return cleanChrome(ctx.corner.text);
  if (ctx.isNew) return ctx.newCount > 1 && ctx.newIndex ? `● NEW ${ctx.newIndex}/${ctx.newCount}` : '● NEW';
  let n = ctx.pos?.n, count = ctx.pos?.count;
  if (n == null && ctx.history && ctx.history.count) { count = ctx.history.count; n = count - (ctx.history.index ?? count - 1); }
  if (n > 1 && count > 1) return `${n} of ${count}`;
  return '';
}
export function stripText(ctx = {}, page = { index: 0, count: 1 }) {
  if (ctx.strip && ctx.strip.text) return cleanChrome(ctx.strip.text);
  const p = ctx.page || page;
  if (p && p.count > 1) return `${p.index + 1}/${p.count}` + (p.index < p.count - 1 ? '  »' : '  end');
  return '';
}
/** The new-push pulse: corner blinks a dot, then settles on its own text. */
export function pulseAnim(ctx, finalText) {
  if (!ctx || !ctx.pulse) return undefined;
  const w = CORNER.w;
  return { id: 2, ms: 180, steps: [right('●', w), right('○', w), right('●', w), right('○', w), finalText || ' '] };
}
