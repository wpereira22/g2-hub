// Canvas fallback view: plain native text in ONE capture container. Used when render/index.mjs is
// missing, fails to load, throws, or returns an invalid View, so the Canvas app never breaks.
let tf = null;
try { tf = await import('../textfit.mjs'); } catch { tf = null; }

const W = 576, H = 288, PAD = 8, LINES = 9; // 9 content lines + 1 indicator line (27 px each) fit 288 px
const ALLOWED = new Set([...'●○•·■□█▐━─┃│═◀▶‹›«»←→①②③◆▲▼']);
function cleanText(s) {
  if (tf) return tf.clean(s);
  let out = '';
  for (const ch of String(s ?? '')) { const cp = ch.codePointAt(0); if (ch === '\n' || (cp >= 0x20 && cp <= 0x7e) || ALLOWED.has(ch)) out += ch; }
  return out;
}
function wrapText(text, px) {
  const t = cleanText(text).replace(/ +/g, ' ');
  if (tf) return t.split('\n').flatMap((p) => (p.trim() ? tf.wrapG2(p.trim(), px) : ['']));
  const cols = Math.floor(px / 9.5), out = [];
  for (const para of t.split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word.slice(0, cols); else if (line.length + 1 + word.length <= cols) line += ' ' + word; else { out.push(line); line = word.slice(0, cols); }
    }
    if (line) out.push(line);
  }
  return out;
}
const fitLine = (s, px) => (tf ? tf.fit(s, px) : cleanText(s).slice(0, Math.floor(px / 9.5)));

const STATE = { ok: '● OK', warn: '◆ WARN', busy: '○ BUSY', error: '■ ERROR', info: '• INFO' };
const STEP = { done: '■', active: '▶', todo: '□', fail: '×' };
function fmt(n) { const a = Math.abs(n); return a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); }

/** Plain-text rendition of one non-deck item. */
function textOf(it) {
  const L = [];
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') L.push(String(s)); };
  switch (it.kind) {
    case 'card': add(it.title); if (it.title && it.body) L.push(''); add(it.body); if (it.footer) { L.push(''); add(it.footer); } break;
    case 'image': add(it.title || 'Image'); add('(picture: renderer unavailable)'); add(it.caption); break;
    case 'chart':
      add(it.title);
      for (const s of it.series || []) {
        const vals = s.values.slice(0, 24).map((v, i) => (s.labels && s.labels[i] ? `${s.labels[i]} ${fmt(v)}` : fmt(v)));
        add(`${s.name ? s.name + ': ' : ''}${vals.join(', ')}${s.values.length > 24 ? ' ...' : ''}${it.unit ? ' ' + it.unit : ''}`);
      }
      add(it.caption); break;
    case 'list': add(it.title); for (const x of it.items || []) add(`${x.checked === true ? '■' : x.checked === false ? '□' : '•'} ${x.text}${x.value ? '  ' + x.value : ''}`); break;
    case 'number': add(it.label); add(`${it.value}${it.unit ? ' ' + it.unit : ''}${it.delta ? '   ' + it.delta : ''}${it.trend ? ` (${it.trend})` : ''}`); add(it.caption); break;
    case 'status': add(`${STATE[it.state] || ''}  ${it.title}`); add(it.detail); for (const s of it.steps || []) add(`${STEP[s.state] || '•'} ${s.text}`); break;
    default: add(it.title || '(unsupported item)');
  }
  return L.join('\n');
}
function linesOf(it) { const l = wrapText(textOf(it), W - 2 * PAD); while (l.length && !l[l.length - 1].trim()) l.pop(); return l.length ? l : [' ']; }
function chunks(it) { const l = linesOf(it), out = []; for (let i = 0; i < l.length; i += LINES) out.push(l.slice(i, i + LINES)); return out; }

/** Flattened text pages of an item (decks: each page's own pages). */
function allPages(item) { return item.kind === 'deck' ? (item.pages || []).flatMap((p) => chunks(p)) : chunks(item); }

export function pages(item) { return Math.max(1, allPages(item).length); }

// Bottom line: corner override / NEW cue / position, then strip override or the page counter (round-2 ctx; round-1 ctx still works).
function indicator(ctx) {
  const h = ctx?.history, p = ctx?.page, parts = [];
  if (ctx?.corner?.text) parts.push(ctx.corner.text);
  else if (ctx?.isNew) parts.push(ctx.newCount > 1 && ctx.newIndex ? `NEW ${ctx.newIndex}/${ctx.newCount}` : 'NEW');
  else if (ctx?.pos) { if (ctx.pos.n > 1) parts.push(`${ctx.pos.n}/${ctx.pos.count}`); }
  else if (h && h.count > 1) parts.push(`${h.count - h.index}/${h.count}`);
  if (ctx?.strip?.text) parts.push(ctx.strip.text);
  else if (p && p.count > 1) parts.push(`${p.index + 1}/${p.count}${p.index < p.count - 1 ? ' ▼' : ''}`);
  const out = parts.join('   ');
  return tf ? out.replace(/▼/g, '»').replace(/▲/g, '^') : out; // ▲▼ are not in the verified G2 glyph set used by textfit
}

export function renderPage(item, pageIndex, ctx) {
  const ps = allPages(item);
  const i = Math.min(Math.max(0, pageIndex | 0), ps.length - 1);
  const body = (ps[i] || [' ']).map((l) => fitLine(l, W - 2 * PAD));
  const ind = indicator(ctx);
  const text = (ind ? [...body, fitLine(ind, W - 2 * PAD)] : body).join('\n').replace(/\n+$/, '') || ' ';
  return { key: `${item.id}:${i}:fb`, texts: [{ id: 1, x: 0, y: 0, w: W, h: H, text, capture: true, pad: PAD }], images: [] };
}
const plain = (key, lines) => ({ key, texts: [{ id: 1, x: 0, y: 0, w: W, h: H, text: lines.map((l) => fitLine(l, W - 2 * PAD)).join('\n') || ' ', capture: true, pad: PAD }], images: [] });
/** Home screen. Round-2 args: {connected, historyCount, unseenCount, newestTitle, newestAge}; round-1 {connected} still works. */
export function renderIdle({ historyCount = 0, unseenCount = 0, newestTitle = null, newestAge = null } = {}) {
  if (!historyCount) return plain('idle', ['*  Claude', '', 'Nothing here yet', 'Ask Claude to show you something', '', '', '', '', 'double-tap to close']);
  const top = unseenCount ? `${unseenCount} new` : 'All caught up';
  const newest = newestTitle ? `Newest: ${newestTitle}${newestAge ? ' · ' + newestAge : ''}` : '';
  return plain('idle', ['*  Claude', '', top, `${historyCount} in history · swipe down to browse`, newest, '', '', '', 'double-tap to close']);
}
/** One-page gesture card; any gesture leaves it. */
export function renderHelp() {
  return plain('help', ['Gestures', '', 'Swipe down   next page, then older', 'Swipe up   previous page, then newer', 'Tap   hide / show',
    'Double-tap   newest; again to close', 'Menu   Where am I: position, age, source', 'Long press   left to the system', 'any gesture to return']);
}
export function renderHidden() { return { key: 'hidden', texts: [{ id: 1, x: 0, y: 0, w: W, h: H, text: ' ', capture: true }], images: [] }; }
