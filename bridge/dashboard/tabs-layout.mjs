// GENERATED from apps/guitar-tabs/src/layout.ts (Guitar Tabs 0.2.0) by stripping the TypeScript types. Do not edit here:
// change the source and regenerate (strip the types). The Dashboard "Tabs" screen uses it.
// Pixel-aware text layout for the G2's proportional font, plus tab/chord-sheet parsing and paging.
// Glyph widths were measured in Even's simulator (tools/measure).
import WIDTHS from './tabs-widths.json' with { type: 'json' };

export const SCREEN_W = 576;
export const MAX_W = 556; // keep clear of the right edge so the firmware never wraps a line
export const BODY_LINES = 8; // header line + playhead line + 8 lines of tab or lyrics
const W                         = WIDTHS                          ;
const DASH = W['-'];
const SPACE = W[' '];

export function charW(c        )         { return W[c] ?? 12; }
export function textW(s        )         { let w = 0; for (const c of s) w += charW(c); return w; }

/** Keep only characters the glasses font is known to draw. */
export function clean(s        )         {
  return s
    .replace(/[‘’‚′]/g, "'").replace(/[“”″]/g, '"')
    .replace(/[–—−]/g, '-').replace(/…/g, '...').replace(/♯/g, '#').replace(/♭/g, 'b')
    .replace(/\t/g, '    ').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\n\x20-\x7E]/g, '');
}
export function fit(s        , maxPx        )         {
  if (textW(s) <= maxPx) return s;
  let out = '', w = textW('..');
  for (const c of s) { if (w + charW(c) > maxPx) break; out += c; w += charW(c); }
  return out.trimEnd() + '..';
}
/** Pad with spaces until the string is about `px` wide. */
export function padTo(s        , px        )         {
  const n = Math.round((px - textW(s)) / SPACE);
  return n > 0 ? s + ' '.repeat(n) : s;
}

// ---------- song model ----------
                                                                                                     
                                                                                                                                                           
/** track: for tab pages, the beat (from the page start) and pixel x at which each column begins. */
                                                                                                                                                                                                        
                                                   

                                                                                                  
                                                                                                                  
                                

const TAB_RE = /^\s*[A-Ga-g]?[#b]?\s*[|:]?[-\d|hpbrxXsS/\\~()<>*.=^v: ]{6,}$/;
function isTabLine(l        )          { return TAB_RE.test(l) && (l.match(/-/g) || []).length >= 4; }
const CHORD_RE = /^\(?[A-G][#b]?(?:maj|min|m|M|dim|aug|sus|add)?\d*(?:(?:sus|add|maj|dim|aug|no|b|#|\+|-)\d*)*(?:\/[A-G][#b]?)?\)?$/;
const FILLER_RE = /^(?:\||%|-|x\d+|\d+x|N\.?C\.?|\/+|\.+)$/i;
export function isChordLine(l        )          {
  const t = l.trim().split(/\s+/).filter(Boolean);
  if (!t.length) return false;
  let chords = 0;
  for (const tok of t) { if (CHORD_RE.test(tok)) chords++; else if (!FILLER_RE.test(tok)) return false; }
  return chords > 0;
}
const CHORD_DEF_RE = /^\s*[A-G][^\s]{0,9}\s+(?:[xX\d]{1,2}[-\s]?){6}\s*$/;
const DIRECTIVE_RE = /^\s*(title|artist|bpm|tempo|time|capo|tuning|linebeats|key)\s*[:=]\s*(.+?)\s*$/i;
const SECTION_RE = /^\s*\[([^\]]{1,40})\]\s*$/;
const PLAIN_SECTION_RE = /^\s*((?:intro|verse|chorus|pre-?chorus|bridge|solo|outro|interlude|riff|refrain|coda|ending|instrumental|break|hook)(?:\s+\w{1,8})?)\s*:?\s*(?:\(?x\s?\d+\)?)?\s*$/i;

function splitTabLine(l        )                                                 {
  const bar = l.indexOf('|');
  const dash = l.indexOf('-');
  const start = bar >= 0 && bar <= 5 ? bar : Math.max(0, dash);
  return { label: l.slice(0, start).replace(/[:\s]/g, ''), body: l.slice(start).trimEnd(), start };
}

/** ChordPro "[G]Amazing [C]grace" -> chords line + lyric line with matching columns. */
function chordProToPair(l        )                                          {
  if (!/\[[^\]]+\]/.test(l)) return null;
  let chords = '', text = '';
  const re = /\[([^\]]+)\]|([^\[]+)/g;
  let m                        , any = false;
  while ((m = re.exec(l))) {
    if (m[1] !== undefined) {
      if (!CHORD_RE.test(m[1].trim())) return null;
      any = true;
      if (chords.length > text.length) text = text.padEnd(chords.length + 1);
      chords = chords.padEnd(text.length) + m[1].trim() + ' ';
    } else text += m[2];
  }
  return any ? { chords: chords.trimEnd(), text: text.trimEnd() } : null;
}

export function parseSong(song      )                                {
  const meta       = { title: song.title || 'Untitled', artist: song.artist || '', bpm: 90, beatsPerBar: 4, lineBeats: 0, capo: '', tuning: '', hasBpm: false };
  const src = clean(song.text.replace(/\r/g, '')).split('\n');
  const items         = [];
  let section = '';
  let i = 0;
  let body = false;
  while (i < src.length) {
    const l = src[i];
    const d = !body && DIRECTIVE_RE.exec(l);
    if (d) {
      const k = d[1].toLowerCase(), v = d[2];
      if (k === 'title') meta.title = v;
      else if (k === 'artist') meta.artist = v;
      else if (k === 'bpm' || k === 'tempo') { const n = parseFloat(v); if (n >= 20 && n <= 400) { meta.bpm = n; meta.hasBpm = true; } }
      else if (k === 'time') { const n = parseInt(v, 10); if (n >= 1 && n <= 16) meta.beatsPerBar = n; }
      else if (k === 'capo') meta.capo = v;
      else if (k === 'tuning') meta.tuning = v;
      else if (k === 'linebeats') { const n = parseFloat(v); if (n > 0 && n <= 64) meta.lineBeats = n; }
      i++; continue;
    }
    if (!l.trim()) { if (items.length && items[items.length - 1].kind !== 'blank') items.push({ kind: 'blank', text: '', section }); i++; continue; }
    body = true;
    const s = SECTION_RE.exec(l) || PLAIN_SECTION_RE.exec(l);
    if (s) { section = s[1].trim(); items.push({ kind: 'section', text: section, section }); i++; continue; }

    if (isTabLine(l)) {
      let j = i;
      while (j < src.length && isTabLine(src[j])) j++;
      if (j - i >= 3) {
        const parts = src.slice(i, j).map(splitTabLine);
        const len = Math.max(...parts.map((p) => p.body.length));
        const rows = parts.map((p) => p.body.padEnd(len, '-').replace(/ /g, '-'));
        // an annotation line (chords, timing) directly above the block rides along with its columns
        let ann = '';
        const prev = items[items.length - 1];
        if (prev && prev.kind === 'line' && i > 0 && src[i - 1].trim() && !isTabLine(src[i - 1])) {
          items.pop();
          ann = src[i - 1].slice(parts[0].start).padEnd(len).slice(0, len);
          if (src[i - 1].slice(0, parts[0].start).trim()) ann = src[i - 1].slice(0, parts[0].start).trim() + ann.slice(src[i - 1].slice(0, parts[0].start).trim().length);
        }
        const labels = parts.map((p) => p.label);
        const last = items[items.length - 1];
        // consecutive systems in the same section join into one strip so pages can be re-cut to fit
        const lastTab = [...items].reverse().find((it) => it.kind !== 'blank');
        if (lastTab && lastTab.kind === 'tab' && lastTab.rows.length === rows.length && lastTab.section === section) {
          if (last && last.kind === 'blank') items.pop();
          const dup = lastTab.rows.every((r) => r.endsWith('|')) && rows.every((r) => r.startsWith('|')) ? 1 : 0;
          lastTab.ann = lastTab.ann.padEnd(lastTab.rows[0].length) + ann.slice(dup);
          lastTab.rows = lastTab.rows.map((r, k) => r + rows[k].slice(dup));
        } else items.push({ kind: 'tab', labels, rows, ann, section });
        i = j; continue;
      }
    }
    const cp = chordProToPair(l);
    if (cp) { items.push(cp.text.trim() ? { kind: 'pair', chords: cp.chords, text: cp.text, section } : { kind: 'line', text: cp.chords, section }); i++; continue; }
    if (isChordLine(l) && i + 1 < src.length && src[i + 1].trim() && !isChordLine(src[i + 1]) && !isTabLine(src[i + 1]) && !SECTION_RE.test(src[i + 1])) {
      items.push({ kind: 'pair', chords: l.trimEnd(), text: src[i + 1].trimEnd(), section }); i += 2; continue;
    }
    items.push({ kind: 'line', text: l.trimEnd(), section }); i++;
  }
  while (items.length && items[items.length - 1].kind === 'blank') items.pop();
  return { meta, items };
}

// ---------- tab strips -> aligned pieces ----------
function isBarCol(rows          , c        )          { return rows.every((r) => r[c] === '|'); }

/** Beats carried by each column: every bar gets beatsPerBar, shared evenly by its columns. */
function columnBeats(rows          , beatsPerBar        )           {
  const n = rows[0].length;
  const beats = new Array        (n).fill(0);
  const bars           = [];
  for (let c = 0; c < n; c++) if (isBarCol(rows, c)) bars.push(c);
  if (bars.length < 2) { for (let c = 0; c < n; c++) beats[c] = beatsPerBar / 16; return beats; }
  const typical = Math.max(1, Math.round((bars[bars.length - 1] - bars[0]) / (bars.length - 1)) - 1);
  const spans                     = [];
  if (bars[0] > 0) spans.push([0, bars[0]]);
  for (let k = 0; k + 1 < bars.length; k++) spans.push([bars[k] + 1, bars[k + 1]]);
  if (bars[bars.length - 1] < n - 1) spans.push([bars[bars.length - 1] + 1, n]);
  spans.forEach(([a, b], k) => {
    const cols = b - a;
    if (cols <= 0) return;
    // pickup / trailing fragments are shorter than a bar: scale them
    const edge = (k === 0 && bars[0] > 0) || b === n;
    const total = edge ? beatsPerBar * Math.min(1, cols / typical) : beatsPerBar;
    for (let c = a; c < b; c++) beats[c] = total / cols;
  });
  return beats;
}

/** Render columns [a,b) of a strip so that every column starts at the same pixel on every string. */
function renderPiece(labels          , rows          , ann        , a        , b        )                                                                     {
  const isDigit = (ch                    ) => ch !== undefined && ch >= '0' && ch <= '9';
  // Columns sit on a shared pixel grid (each as wide as its widest glyph); a string that falls half a
  // dash behind the grid gets one more dash, so no row drifts more than ~5 px from the others.
  const out = labels.map((l) => l || '');
  const w = out.map(textW);
  const colX           = [];
  let target = Math.max(0, ...w);
  // never pad between the digits of a two-digit fret
  const catchUp = (c        ) => { for (let r = 0; r < rows.length; r++) { if (c > a && isDigit(rows[r][c - 1]) && isDigit(rows[r][c])) continue; while (target - w[r] >= DASH / 2) { out[r] += '-'; w[r] += DASH; } } };
  for (let c = a; c < b; c++) {
    catchUp(c);
    colX[c - a] = target;
    let cw = 0;
    for (let r = 0; r < rows.length; r++) { const ch = rows[r][c] ?? '-'; out[r] += ch; w[r] += charW(ch); cw = Math.max(cw, charW(ch)); }
    target += cw;
  }
  catchUp(a);
  // Annotations (chords) ride on their column. One written a column or two before a barline belongs to
  // the bar after it, so it goes with the next piece.
  const lines           = [];
  const names           = [];
  let line = '';
  const re = /\S+/g; let m                        ;
  while ((m = re.exec(ann))) {
    const i = m.index;
    if ((a > 0 && i < a - 2) || (b < rows[0].length ? i >= b - 2 : false) || (a === 0 && i < 0)) continue;
    line = padTo(line ? line + ' ' : line, colX[Math.min(b - a - 1, Math.max(0, i - a))]); line += m[0];
    names.push(m[0]);
  }
  if (line) lines.push(fit(line, MAX_W));
  return { lines: lines.concat(out), width: target, colX, chords: names.join(' ') };
}

                                                                                                      
function cutStrip(strip          , beatsPerBar        )          {
  const { rows, labels, ann } = strip;
  const n = rows[0].length;
  const beats = columnBeats(rows, beatsPerBar);
  const labelW = Math.max(0, ...labels.map(textW));
  const colW = (c        ) => Math.max(...rows.map((r) => charW(r[c] ?? '-')));
  const digit = (ch                    ) => ch !== undefined && ch >= '0' && ch <= '9';
  const pieces          = [];
  const nextStart = (b        ) => (b < n && isBarCol(rows, b - 1) ? b - 1 : b);
  // furthest column a piece starting at `a` can reach, and the barlines on the way
  const reach = (a        ) => {
    let w = labelW, e = a; const bars           = [];
    while (e < n && w + colW(e) <= MAX_W - DASH) { w += colW(e); if (isBarCol(rows, e) && e > a) bars.push(e); e++; }
    return { e, bars };
  };
  const greedy = (a        ) => {
    const { e, bars } = reach(a);
    if (e >= n) return n;
    const lastBar = bars.length ? bars[bars.length - 1] : -1;
    if (lastBar > a && lastBar - a >= (e - a) * 0.45) return lastBar + 1; // end on a barline
    let b = e; while (b > a + 4 && rows.some((r) => digit(r[b - 1]) && digit(r[b]))) b--;
    return b;
  };
  let count = 0;
  for (let a = 0; a < n;) { count++; a = nextStart(greedy(a)); if (a >= n - 1) break; }
  let a = 0, made = 0;
  while (a < n) {
    // spread the bars evenly over the pages instead of leaving a one-bar page at the end
    let b = greedy(a);
    const left = count - made;
    if (b < n && left > 1) {
      const ideal = a + (n - a) / left;
      const { bars } = reach(a);
      const ok = bars.filter((c) => c + 1 <= b);
      if (ok.length) b = ok.reduce((best, c) => (Math.abs(c - ideal) < Math.abs(best - ideal) ? c : best)) + 1;
    }
    const p = renderPiece(labels, rows, ann, a, b);
    let bt = 0; const track                                = [];
    for (let c = a; c < b; c++) { track.push({ beat: bt, x: p.colX[c - a] }); bt += beats[c]; }
    pieces.push({ lines: p.lines, beats: bt, track, chords: p.chords });
    // the barline that closes one piece opens the next
    made++;
    a = nextStart(b);
    if (a >= n - 1) break;
  }
  return pieces;
}

// ---------- chord-over-lyric pairs ----------
function wrapPair(chords        , text        )             {
  const out             = [];
  let rest = text, ch = chords;
  for (;;) {
    let cut = rest.length;
    if (textW(rest) > MAX_W) {
      let w = 0; cut = 0;
      for (let k = 0; k < rest.length; k++) { w += charW(rest[k]); if (w > MAX_W) break; if (rest[k] === ' ') cut = k; }
      if (!cut) cut = Math.max(1, Math.floor(MAX_W / 11));
    }
    const t = rest.slice(0, cut), c = ch.slice(0, Math.max(cut, cut === rest.length ? ch.length : cut));
    let line = '';
    const re = /\S+/g; let m                        ;
    while ((m = re.exec(c))) { line = padTo(line ? line + ' ' : line, textW(t.slice(0, m.index).padEnd(m.index))); line += m[0]; }
    out.push(line ? [fit(line, MAX_W), t.trimEnd()] : [t.trimEnd()]);
    if (cut >= rest.length) break;
    rest = rest.slice(cut).replace(/^ /, ''); ch = ch.slice(cut + 1);
  }
  return out;
}
function wrapLine(text        )           {
  const out           = [];
  let line = '';
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (textW(next) <= MAX_W) line = next; else { if (line) out.push(line); line = fit(word, MAX_W); }
  }
  if (line) out.push(line);
  return out;
}

// ---------- paging ----------
export function buildDeck(song      , opts                          = {})       {
  const { meta, items } = parseSong(song);
  const lineBeats = meta.lineBeats || meta.beatsPerBar * 2;
  const pages         = [];
  const st                       = { cur: null };
  let dangling = -1; // line count right after an inline section marker; dropped if nothing follows it
  const flush = () => { if (st.cur) { while (st.cur.lines.length && (!st.cur.lines[st.cur.lines.length - 1] || st.cur.lines.length === dangling)) st.cur.lines.pop(); if (st.cur.lines.length) pages.push(st.cur); } st.cur = null; };
  const room = () => (st.cur ? BODY_LINES - st.cur.lines.length : 0);
  const add = (lines          , beats        , section        ) => {
    if (st.cur && (st.cur.kind !== 'text' || room() < lines.length)) flush();
    if (!st.cur) st.cur = { lines: [], beats: 0, section, hint: '', kind: 'text', units: [] };
    st.cur.units .push({ at: st.cur.lines.length, n: lines.length, beats });
    st.cur.lines.push(...lines); st.cur.beats += beats; if (!st.cur.section) st.cur.section = section;
  };
  for (const it of items) {
    if (it.kind === 'tab') {
      flush();
      for (const p of cutStrip(it, meta.beatsPerBar)) pages.push({ lines: p.lines.slice(0, BODY_LINES), beats: p.beats, section: it.section, hint: p.chords, kind: 'tab', track: p.track });
    } else if (it.kind === 'section') {
      // a section starting mid-page is written inline; at the top of a page the header shows it
      if (st.cur && st.cur.kind === 'text' && room() >= 4) { if (st.cur.lines[st.cur.lines.length - 1]) st.cur.lines.push(''); st.cur.lines.push(`[${it.text}]`); dangling = st.cur.lines.length; }
      else flush();
    } else if (it.kind === 'blank') {
      if (st.cur && st.cur.kind === 'text' && room() >= 3 && st.cur.lines[st.cur.lines.length - 1]) st.cur.lines.push('');
    } else if (it.kind === 'pair') {
      for (const pr of wrapPair(it.chords || '', it.text)) add(pr, lineBeats, it.section);
    } else {
      const chordy = isChordLine(it.text);
      // chord charts like "Em7  0-2-2-0-3-3" are reference, not something to play through
      const beats = CHORD_DEF_RE.test(it.text) ? 0 : chordy ? lineBeats : lineBeats / 2;
      for (const l of chordy ? [fit(it.text.trim().replace(/\s+/g, '  '), MAX_W)] : wrapLine(it.text)) add([l], beats, it.section);
    }
  }
  flush();
  if (!pages.length) pages.push({ lines: ['(empty tab)'], beats: 4, section: '', hint: '', kind: 'text' });
  // look-ahead line under a tab system: what the next page brings
  if (opts.lookahead !== false) pages.forEach((p, k) => {
    if (p.kind !== 'tab' || p.lines.length > BODY_LINES - 2) return;
    const nx = pages[k + 1];
    let hint = 'end';
    if (nx) hint = [nx.section && nx.section !== p.section ? `[${nx.section}]` : '', nx.kind === 'tab' ? nx.hint : (nx.lines.find((l) => l.trim()) || '').trim().replace(/\s+/g, ' ')].filter(Boolean).join(' ');
    p.lines = p.lines.concat('', fit(nx ? (hint ? `next: ${hint}` : '') : '- end -', MAX_W)).filter((l, idx, arr) => idx < arr.length - 1 || l !== '');
    while (p.lines.length && !p.lines[p.lines.length - 1]) p.lines.pop();
  });
  return { meta, pages };
}

export function pageSeconds(deck      , i        , speed        )         {
  return Math.max(1.5, (deck.pages[i].beats * 60) / (deck.meta.bpm * speed));
}

/** Pixel x of the playhead `beat` beats into a tab page (null for pages without a tab). */
export function playheadX(page      , beat        )                {
  const t = page.track;
  if (!t || !t.length) return null;
  let k = 0;
  while (k + 1 < t.length && t[k + 1].beat <= beat + 1e-6) k++;
  return t[k].x;
}

// ---------- continuous scrolling ----------
/** One timed unit of the scroll: a chord-and-lyric pair, a lyric line, or a whole tab system. */
                                                                                                                   
                                                                                                                                                  
/** Rows of context kept above the line being played (chord sheets). */
export const READ_ROW = 1;

/**
 * Lays the whole song out as one tall column and maps time (in beats) to the top line shown.
 * Chord sheets glide one line at a time, keeping the current pair on the second row. A tab
 * system needs all its strings on screen while it is played, so it rests at the top and the
 * screen moves on to the next block over its last beats.
 */
export function buildScroll(song      )         {
  const deck = buildDeck(song, { lookahead: false });
  const lines           = [], sections           = [], blocks          = [];
  let section = '', beat = 0;
  const push = (l        ) => { lines.push(l); sections.push(section); };
  for (const p of deck.pages) {
    const newSection = !!p.section && p.section !== section;
    // a page break inside one section of a chord sheet is not a real gap
    const prevKind = blocks.length ? blocks[blocks.length - 1].kind : '';
    if (lines.length && lines[lines.length - 1] !== '' && (newSection || p.kind === 'tab' || prevKind !== 'text')) push('');
    if (newSection) {
      section = p.section;
      if (!/^\[/.test(p.lines[0] || '')) push(`[${p.section}]`);
    }
    const base = lines.length;
    // inline section markers inside a text page switch the section for the lines after them
    for (const l of p.lines) { const m = /^\[([^\]]{1,40})\]$/.exec(l); if (m) section = m[1]; push(l); }
    if (p.kind === 'tab') { blocks.push({ start: base, n: p.lines.length, beat, beats: p.beats, kind: 'tab', page: p }); beat += p.beats; }
    else for (const u of p.units || []) if (u.beats > 0) { blocks.push({ start: base + u.at, n: u.n, beat, beats: u.beats, kind: 'text' }); beat += u.beats; }
  }
  if (!blocks.length) blocks.push({ start: 0, n: lines.length, beat: 0, beats: 4, kind: 'text' });
  const total = Math.max(beat, 1);
  const maxTop = Math.max(0, lines.length - BODY_LINES);
  const raw                                  = [];
  blocks.forEach((b, k) => {
    if (b.kind === 'tab') {
      const transit = Math.min(b.beats * 0.2, 2);
      raw.push({ beat: b.beat, top: b.start }, { beat: b.beat + b.beats - transit, top: b.start });
    } else raw.push({ beat: b.beat, top: b.start - READ_ROW });
    if (k === blocks.length - 1) raw.push({ beat: total, top: b.kind === 'tab' ? b.start : b.start + b.n - READ_ROW });
  });
  let run = 0;
  const keys = raw.map((r) => { run = Math.max(run, Math.min(maxTop, Math.max(0, r.top))); return { beat: r.beat, top: run }; });
  return { meta: deck.meta, lines, sections, blocks, keys, total };
}

/** Top line (fractional) at `beat`. */
export function topAt(sc        , beat        )         {
  const k = sc.keys;
  if (beat <= k[0].beat) return k[0].top;
  if (beat >= k[k.length - 1].beat) return k[k.length - 1].top;
  let lo = 0, hi = k.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (k[mid].beat <= beat) lo = mid; else hi = mid; }
  const a = k[lo], b = k[hi];
  return b.beat > a.beat ? a.top + ((beat - a.beat) / (b.beat - a.beat)) * (b.top - a.top) : b.top;
}

/** Index of the block being played at `beat`. */
export function blockAt(sc        , beat        )         {
  let i = 0;
  while (i + 1 < sc.blocks.length && sc.blocks[i + 1].beat <= beat + 1e-6) i++;
  return i;
}
