// Text that fits the G2 text container exactly.
// Widths come from Even's @evenrealities/pretext (MIT), the firmware's own LVGL font metrics.
// wrapG2() is ported from b-d (https://github.com/b-d-io/b-d, src/g2.ts, Apache-2.0,
// see third_party/b-d-LICENSE): line breaking that matches the firmware on top of pretext widths.
import { getTextWidth, pxTruncate } from '@evenrealities/pretext';

export const LINE_H = 27; // firmware line height in px
export const SCREEN_W = 576;
export const SCREEN_H = 288;

// Glyphs verified to render on the G2 font (Claude on G2 testing). Everything else outside ASCII is mapped or dropped.
const ALLOWED = new Set([...'●○•·■□█▐━─┃│═◀▶‹›«»←→①②③◆']);
const MAP = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '°': '', '×': 'x', ' ': ' ' };
export function clean(s) {
  let out = '';
  for (const ch of String(s ?? '').normalize('NFC')) {
    const cp = ch.codePointAt(0);
    if (ch === '\n' || (cp >= 0x20 && cp <= 0x7e) || ALLOWED.has(ch)) out += ch;
    else if (MAP[ch] !== undefined) out += MAP[ch];
    else { const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, ''); if (/^[\x20-\x7e]+$/.test(base)) out += base; }
  }
  return out.replace(/\t/g, ' ');
}

export const width = (s) => getTextWidth(s);
export function fit(s, px) { s = clean(s); return getTextWidth(s) <= px ? s : pxTruncate(s, px); }
const SPACE = Math.max(1, getTextWidth('a a') - getTextWidth('aa'));
/** Pad with spaces so the string is at least px wide (proportional font: columns by pixels, not characters). */
export function padTo(s, px) { let w = getTextWidth(s); while (w + SPACE <= px) { s += ' '; w += SPACE; } return s; }
/** left text, then right text starting at column px (left is truncated to make room). */
export function col(left, px, right = '') { const l = fit(left, px - SPACE * 2); return padTo(l, px) + right; }
/** left ... right, with right ending at px. */
export function spread(left, right, px) {
  right = fit(right, px); const rw = getTextWidth(right);
  const l = fit(left, Math.max(0, px - rw - SPACE * 2));
  return padTo(l, px - rw) + right;
}

function advance(cp, next) {
  const g = String.fromCodePoint(cp);
  if (next === undefined) return getTextWidth(g);
  const a = String.fromCodePoint(next);
  return getTextWidth(g + a) - getTextWidth(a);
}
const isCJK = (cp) => (cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xac00 && cp <= 0xd7af);
const isBreakable = (cp) => cp === 32 || cp === 45 || isCJK(cp);
/** The lines the G2 firmware makes of text within maxWidth pixels (port of b-d wrapG2). */
export function wrapG2(text, maxWidth) {
  const cps = Array.from(text, (c) => c.codePointAt(0));
  if (!cps.length) return [];
  const slice = (a, b) => String.fromCodePoint(...cps.slice(a, Math.max(a, b)));
  const lines = []; let cur = 0, start = 0, lastBreak = -1, lastBreakW = 0, i = 0;
  while (i < cps.length) {
    const cp = cps[i];
    if (cp === 10) { lines.push(slice(start, i)); cur = 0; lastBreak = -1; i++; start = i; continue; }
    if (cur === 0 && cp === 32) { i++; if (start === i - 1) start = i; continue; }
    const w = advance(cp, cps[i + 1]);
    if (cur + w > maxWidth) {
      if (cp === 32) { lines.push(slice(start, i)); cur = 0; lastBreak = -1; i++; start = i; }
      else if (lastBreak !== -1) { const end = cps[lastBreak] === 32 ? lastBreak : lastBreak + 1; lines.push(slice(start, end)); cur = 0; i = lastBreak + 1; start = i; lastBreak = -1; }
      else { lines.push(slice(start, i)); cur = w; lastBreak = -1; start = i; i++; }
    } else { cur += w; if (isBreakable(cp)) { lastBreak = i; lastBreakW = cp === 32 ? cur - w : cur; } i++; }
  }
  lines.push(slice(start, cps.length));
  void lastBreakW;
  return lines;
}
export const wrap = (text, px) => wrapG2(clean(text).replace(/ +/g, ' ').trim(), px);
