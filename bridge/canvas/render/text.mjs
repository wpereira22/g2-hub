// Untrusted text -> plain display text. Native (firmware) text uses Home World's textfit
// (firmware-accurate widths, wrapping, glyph whitelist); image-drawn text gets a wider but still
// conservative set (Latin-1 + a few symbols the system fonts carry). Nothing is ever interpreted:
// no markup, no escapes, no links. Control characters are dropped.
import * as tf from '../../textfit.mjs';

export const LINE_H = tf.LINE_H; // 27 px
const CTRL = new RegExp('[\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]', 'g');

/** Native text, one paragraph or multi-line (keeps \n). */
export function clean(s) { return tf.clean(String(s ?? '').replace(/\r\n?/g, '\n').replace(CTRL, '')).replace(/[ ]{2,}/g, ' '); }
/** Native text on one line. */
export function clean1(s) { return clean(String(s ?? '').replace(/\s+/g, ' ')).trim(); }

const IMG_EXTRA = new Set([...'€–—‘’“”…•·●○◆▶◀←→↑↓−±×÷°µ']);
/** Text for image fonts (Helvetica Neue / Avenir Next), one line. */
export function cleanImg(s) {
  let out = '';
  for (const ch of String(s ?? '').replace(/\s+/g, ' ').normalize('NFC')) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa1 && cp <= 0xff && cp !== 0xad) || IMG_EXTRA.has(ch)) out += ch;
    else { const base = ch.normalize('NFKD').replace(new RegExp('[\\u0300-\\u036f]', 'g'), ''); if (/^[\x20-\x7e]+$/.test(base)) out += base; }
  }
  return out.trim().slice(0, 400);
}

export const width = (s) => tf.width(s);
export const fit = (s, px) => tf.fit(s, px);
export const spread = (l, r, px) => tf.spread(l, r, px);
export const padTo = (s, px) => tf.padTo(s, px);

/** Wrap native text into lines no wider than px (firmware line breaking; explicit \n kept). */
export function lines(s, px) {
  const out = [];
  for (const para of clean(s).split('\n')) {
    const p = para.replace(/ +/g, ' ').trim();
    if (!p) { out.push(''); continue; }
    out.push(...tf.wrapG2(p, px));
  }
  while (out.length && !out[out.length - 1]) out.pop(); // never end with blank lines
  while (out.length && !out[0]) out.shift();
  return out.map((l) => l.trimEnd());
}

/** Join lines for a text container, capped to byte budget (firmware: <= 999 bytes on rebuild). */
export function join(ls, maxBytes = 900) {
  let s = ls.join('\n').replace(/\n+$/, '');
  while (Buffer.byteLength(s) > maxBytes) s = s.slice(0, -8);
  return s.replace(/\n+$/, '') || ' ';
}
