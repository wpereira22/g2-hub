// Tabs: follow the singing. The brief was: "it should just wait to find the lyrics and go to the next."
// No clock. The hub hears a few seconds of singing at a time, whisper writes down the words, and this file finds them in the
// song's lyrics. The place moves only on a match, so intros, solos and chatter leave the sheet where it is.
// Pure logic, no I/O: createFollower(sc) for a scroll made by buildScroll(); feed it transcripts, read `block`.
import { isChordLine } from './tabs-layout.mjs';

const STOP = new Set('a an and are as at be been but by can do for from get got had has have he her him his i if im in is it its just me my no not of oh on or our out so she that the their them then there they this to up was we were what when will with yeah you your youre ooh ah la na hey'.split(' '));
const norm = (w) => { const s = w.toLowerCase().replace(/[^a-z0-9']/g, '').replace(/in'$/, 'ing').replace(/'/g, ''); return s; };
export const wordsOf = (text) => String(text || '').replace(/\[[^\]]*\]|\*[^*]*\*|\((?:[^)]*(?:music|playing|silence|applause|blank)[^)]*)\)/gi, ' ').replace(/[‘’]/g, "'").split(/[\s\-–—]+/).map(norm).filter(Boolean);

function lev(a, b) {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[b.length];
}
/** How alike two words are: 1 the same, 0.7 nearly (sung words are often written down a little wrong), 0 different. */
export function alike(a, b) {
  if (a === b) return 1;
  const n = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 2) return 0;
  return lev(a, b) <= (n >= 7 ? 2 : 1) ? 0.7 : 0;
}
const weight = (w) => (STOP.has(w) ? 0.4 : w.length >= 4 ? 1 : 0.7);

const NEAR_LINES = 4;   // the next few lines: an ordinary match is enough
const NEAR_MIN = 1.7;   // two real words, or one and a few small ones
const FAR_MIN = 4;      // a jump (skipped verse, back to the chorus) needs most of a line, heard twice in a row
const GAP_HEARD = 0.35, GAP_LYRIC = 0.3;

/** The lyrics of a sheet, word by word: [{w, line}] and lines: [{block, from, to}]. Chords, tab and [Section] marks are not lyrics. */
export function lyricsOf(sc) {
  const words = [], lines = [];
  sc.blocks.forEach((b, block) => {
    if (b.kind !== 'text') return;
    const ws = sc.lines.slice(b.start, b.start + b.n).filter((l) => l.trim() && !isChordLine(l) && !/^\s*\[.*\]\s*$/.test(l))
      .flatMap((l) => wordsOf(l.replace(/\b(?:x\s?\d+|\d+\s?x)\b/gi, ' ')));
    if (!ws.length) return;
    lines.push({ block, from: words.length, to: words.length + ws.length });
    for (const w of ws) words.push({ w, line: lines.length - 1 });
  });
  return { words, lines };
}
/** Enough lyrics to follow? A tab without words keeps the timed scroll. */
export const canFollow = (sc) => lyricsOf(sc).words.length >= 12;

export function createFollower(sc) {
  const { words: L, lines } = lyricsOf(sc);
  let pos = 0;        // the next lyric word expected
  let base = 0;       // where pos was when the stretch of sound being matched began
  let block = 0, far = null;

  /** Best place in L[lo, hi) for what was heard. `cost(j)` is what it costs to start at word j; ties go to the earliest end
   *  after `prefer`, so a line that repeats is not counted as sung twice. */
  function align(heard, lo, hi, cost, prefer = lo) {
    const n = hi - lo, zero = { s: 0, hits: 0, big: 0, first: -1 };
    let prev = Array(n + 1).fill(zero), best = null;
    for (const h of heard) {
      const cur = [zero];
      for (let j = 1; j <= n; j++) {
        const at = lo + j - 1, a = alike(h, L[at].w), diag = prev[j - 1];
        let c = zero;
        if (a) {
          const gain = a * weight(h);
          c = diag.s > 0 ? { s: diag.s + gain, hits: diag.hits + 1, big: diag.big + (STOP.has(h) ? 0 : 1), first: diag.first }
            : { s: gain, hits: 1, big: STOP.has(h) ? 0 : 1, first: at };
          const d = at >= prefer ? at - prefer : 1e4 + prefer - at, v = c.s - cost(c.first);
          if (!best || v > best.v + 1e-9 || (Math.abs(v - best.v) <= 1e-9 && d < best.d)) best = { ...c, v, end: at, d };
        }
        if (prev[j].s - GAP_HEARD > c.s) c = { ...prev[j], s: prev[j].s - GAP_HEARD };
        if (cur[j - 1].s - GAP_LYRIC > c.s) c = { ...cur[j - 1], s: cur[j - 1].s - GAP_LYRIC };
        cur.push(c);
      }
      prev = cur;
    }
    return best;
  }

  /** Sung up to and including word `end`: the place is that line, or what comes after it once the line is done. */
  function moveTo(end) {
    const ln = lines[L[end].line], left = ln.to - 1 - end;
    const done = left === 0 || (left === 1 && ln.to - ln.from >= 4); // the last word of a line is the one most often lost
    pos = done ? ln.to : end + 1;
    block = done ? Math.min(sc.blocks.length - 1, ln.block + 1) : ln.block;
  }

  return {
    get block() { return block; },
    get pos() { return pos; },
    get finished() { return pos >= L.length; },
    /** What was heard in the current stretch of sound (the whole stretch each time). Returns {moved, matched}; matched = the
     *  last word heard is in the lyrics, so the stretch may be cut exactly here (see cut). */
    hear(text) {
      const heard = wordsOf(text).slice(-60), was = block, wasPos = pos;
      if (!heard.length || !L.length) return { moved: false, matched: false };
      const curLine = Math.min(lines.length - 1, pos < L.length ? L[pos].line : lines.length - 1);
      const lo = Math.max(0, Math.min(base, L.length - 1)), hi = lines[Math.min(lines.length - 1, curLine + NEAR_LINES)].to;
      const near = align(heard, lo, hi, (j) => Math.min(1.5, (j - lo) * 0.06), lo);
      // one long word is enough when it is exactly the next one (short lines), otherwise it takes two or more
      const nearOk = near && near.s >= NEAR_MIN && near.hits >= 2 && near.big >= 1;
      const nextOk = near && near.end === pos && L[pos].w.length >= 5 && heard.at(-1) === L[pos].w && lines[L[pos].line].to - lines[L[pos].line].from <= 2;
      const whole = align(heard.slice(-16), 0, L.length, () => 0, pos);
      const tail = heard.length;
      if (whole && whole.s >= FAR_MIN && whole.big >= 3 && whole.s > (near?.s || 0) + 1.5 && (whole.end < lo || whole.end >= hi)) {
        const line = L[whole.end].line;
        if (far && Math.abs(far.line - line) <= 1 && far.heard !== heard.join(' ')) { far = null; moveTo(whole.end); base = whole.first; return { moved: true, matched: true, jump: true }; }
        far = { line, heard: heard.join(' ') };
        return { moved: false, matched: false };
      }
      far = null;
      if ((nearOk || nextOk) && near.end >= pos) moveTo(near.end);
      const last = near ? L[near.end].w : '';
      return { moved: block !== was || pos !== wasPos, matched: !!(nearOk || nextOk) && near.end === pos - 1 && tail > 0 && alike(heard.at(-1), last) > 0 };
    },
    /** The stretch of sound now begins where the place was `at` (a pos noted when a transcript ended on a match). */
    cut(at = pos) { base = Math.max(0, Math.min(at, L.length)); far = null; },
    /** Moved by hand: expect the first lyric at or after this block. */
    setBlock(i) {
      block = Math.max(0, Math.min(sc.blocks.length - 1, i));
      const ln = lines.find((l) => l.block >= block); pos = base = ln ? ln.from : L.length; far = null;
    },
  };
}
