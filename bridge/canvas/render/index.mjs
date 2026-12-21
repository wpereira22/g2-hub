// Canvas renderer (round 3: Liquid-Glass system, see glass.mjs). Item -> View for the G2 "Canvas" glasses app.
// API: pages(item), renderPage(item, pageIndex, ctx), renderIdle(info), renderHidden(), renderHelp().
// ctx: { history, pos, page, isNew, newIndex, newCount, strip, corner, pulse } -- only texts 2 (corner)
// and 3 (strip) and view.anim depend on it (LAYOUT RULE, see chrome.mjs).
// Hot reload: the hub imports this file as index.mjs?v=<mtime>; siblings are loaded with the same query.
const V = new URL(import.meta.url).search;
const { KINDS } = await import('./kinds.mjs' + V);
const { Frame } = await import('./frame.mjs' + V);
const G = await import('./gfx.mjs' + V);
const T = await import('./text.mjs' + V);
const C = await import('./chrome.mjs' + V);
const GL = await import('./glass.mjs' + V);
const I = await import('./icons.mjs' + V);

const KIND_NAMES = Object.keys(KINDS);

/** Flatten an item into [{ item, page, deck, sub }] (a deck's pages each paginate on their own). */
function flatten(item) {
  if (!item || typeof item !== 'object') return [];
  if (item.kind === 'deck') {
    const out = [];
    const pages = Array.isArray(item.pages) ? item.pages.slice(0, 12) : [];
    pages.forEach((p, i) => {
      if (!p || !KIND_NAMES.includes(p.kind)) return;
      const sub = { ...p, id: `${item.id}~${i}`, title: p.title || item.title };
      paginateSafe(sub).forEach((d, k) => out.push({ item: sub, page: d, deck: item, sub: k }));
    });
    return out;
  }
  if (!KIND_NAMES.includes(item.kind)) return [];
  return paginateSafe(item).map((d, k) => ({ item, page: d, sub: k }));
}
function paginateSafe(item) {
  try { const p = KINDS[item.kind].paginate(item); return p.length ? p : [{}]; } catch (e) { if (process.env.CANVAS_DEBUG) console.warn('[canvas-render] paginate', e); return [{ broken: true }]; }
}

export async function pages(item) { return Math.max(1, flatten(item).length); }

function frameFor(key, ctx, it, deck, sub, index, count) {
  const word = C.headerWord(it, deck);
  let title = it.title || '';
  let labelInTitle = false;
  if (it.kind === 'number' && !title && it.label) { title = it.label; labelInTitle = true; }
  const f = new Frame(key, ctx, { word, title, icon: it.icon, page: { index, count }, cont: sub > 0, style: GL.styleOf(it, deck) });
  f.o.labelInTitle = labelInTitle;
  return f;
}

export async function renderPage(item, pageIndex = 0, ctx = {}) {
  const flat = flatten(item);
  const key = `${item?.id ?? 'item'}:${pageIndex}`;
  if (!flat.length) return unknownView(key, ctx, item);
  const i = Math.max(0, Math.min(flat.length - 1, pageIndex | 0));
  const { item: it, page, deck, sub } = flat[i];
  const f = frameFor(key, ctx, it, deck, sub, i, flat.length);
  try {
    if (page.broken) throw new Error('paginate failed');
    await KINDS[it.kind].draw(f, it, page);
  } catch (e) {
    if (process.env.CANVAS_DEBUG) console.warn('[canvas-render] draw', it.kind, e);
    return unknownView(key, ctx, item);
  }
  return f.build();
}

function unknownView(key, ctx, item) {
  const f = new Frame(key, ctx, { word: 'Claude', title: item?.title || '', page: { index: 0, count: 1 }, style: GL.styleOf(item) });
  GL.disc(f.L, C.M + 34, 120, 34, { lite: f.lite });
  I.stateGlyph(f.s, 'warn', C.M + 34, 120, 17, 8);
  f.text({ x: C.M + 88, y: 92, w: C.BODY_W - 88, h: 54 }, ["This view couldn't be drawn.", 'Ask Claude to send it again.'], { bright: 3 });
  return f.build();
}

function ago(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'string') return T.clean1(v);
  const s = Math.max(0, Math.round(Number(v) > 1e11 ? (Date.now() - Number(v)) / 1000 : Number(v) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** A centred native line (text container spanning the screen; centring by padding). */
function centreLine(texts, id, y, s, bright) {
  const t = { id, x: 0, y, w: 576, h: 27, text: C.centre(T.clean1(s), 576) || ' ', pad: 0 };
  if (bright != null && bright < 4) t.bright = bright;
  texts.push(t);
}
const OUTL = Uint8Array.from({ length: 9 }, (_, l) => (l >= 8 ? 255 : l * 17));
function tileFrom(s, L, r, id) {
  const px = s.cut(r);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) { const g = OUTL[L[(r.y + y) * 576 + r.x + x]]; if (g > px[y * r.w + x]) px[y * r.w + x] = g; }
  const buf = Buffer.from(px.buffer, px.byteOffset, px.length);
  return { id, ...r, hash: G.fnv1a(buf), raw: buf.toString('base64') };
}

/**
 * Home screen. info: { connected, historyCount, unseenCount, newestTitle, newestAge }.
 * A floating glass capsule with the spark and the headline ("Nothing here yet" / "All caught up" /
 * "3 new"); with history, 1-2 receding ghost capsules behind it (the stack you can swipe into).
 * Always "double-tap to close"; a quiet offline line when not connected. Two tiles.
 */
export function renderIdle(info = {}) {
  const { connected = true, historyCount, unseenCount = 0, newestTitle, newestAge } = info || {};
  const s = new G.Surface(), L = GL.levels();
  const known = Number.isFinite(historyCount);
  const empty = known && historyCount <= 0;
  const headline = !known ? 'Canvas is ready' : empty ? 'Nothing here yet' : unseenCount > 0 ? `${unseenCount} new` : 'All caught up';
  const cap = { x: 118, y: 54, w: 340, h: 90, r: 45 };
  GL.stack(L, cap, known && !empty ? Math.min(2, historyCount) : 0);
  const size = 28, hw = s.measure(headline, size, 300, G.THIN), r = 15;
  const total = r * 2 + 16 + hw, x0 = Math.round(288 - total / 2), cy = cap.y + cap.h / 2;
  GL.disc(L, x0 + r, cy, r + 7, { rim: 2, hi: 4, spec: 6, glow: 0.3, glowW: 3, bloom: 0, frost: 0 });
  C.spark(s, x0 + r, cy, r - 2, 8);
  s.text(headline, x0 + r * 2 + 16, cy + 10, size, 8, 300, G.THIN);
  if (unseenCount > 0) GL.bead(L, cap.x + cap.w - 30, cap.y + 22, 4, 7);
  const images = [tileFrom(s, L, { x: 100, y: 36, w: 188, h: 124 }, 10), tileFrom(s, L, { x: 288, y: 36, w: 188, h: 124 }, 11)];
  const texts = [{ id: 1, ...C.CAPTURE, text: ' ', capture: true, pad: 0 }];
  if (!known || empty) centreLine(texts, 2, 166, 'Ask Claude to show you something', 2);
  else {
    centreLine(texts, 2, 166, `${historyCount} in history · swipe down to browse`, 2);
    const nt = T.clean1(newestTitle || ''), na = ago(newestAge);
    if (nt || na) centreLine(texts, 3, 194, T.fit(['Latest: ' + (nt || 'untitled'), na].filter(Boolean).join(' · '), 500), 1);
  }
  centreLine(texts, 4, 228, 'double-tap to close', 1);
  if (!connected) centreLine(texts, 5, 256, 'offline · showing what is saved', 1);
  return { key: `idle:${known ? historyCount : 'x'}:${unseenCount}:${connected ? 1 : 0}`, texts, images };
}

export function renderHidden() {
  return { key: 'hidden', texts: [{ id: 1, ...C.CAPTURE, text: ' ', capture: true, pad: 0 }], images: [] };
}

/** One-page gesture card (from the menu's "Gestures"): gestures as glass keycaps. Any gesture leaves it. */
export function renderHelp() {
  const f = new Frame('help', { strip: { kind: 'hint', text: 'any gesture to leave' } }, { word: 'Gestures', title: 'Moving around Canvas', page: { index: 0, count: 1 } });
  const rows = [
    ['Swipe down', 'next page, then older'],
    ['Swipe up', 'previous page, then newer'],
    ['Tap', 'hide · show'],
    ['Double-tap', 'newest · again to close'],
    ['Menu', 'Newest · Next new · Hide · Gestures'],
    ['', 'Mark all seen · Where am I'],
    ['Hold', 'left to the system (Even AI)'],
  ];
  const gx = C.M + 8, gw = 162;
  rows.forEach((r, i) => { if (r[0]) GL.pill(f.L, { x: C.M - 6, y: C.BODY_Y + i * 27 + 1, w: T.width(r[0]) + 26, h: 25 }, { bloom: 0, glow: 0, rim: 3, hi: 6, low: 2, spec: 8, rimW: 1.3, specW: 1.8, fill: 0.08, lip: 0.08 }); });
  f.text({ x: gx, y: C.BODY_Y, w: gw - 8, h: Frame.th(rows.length) }, rows.map((r) => r[0] || ' '));
  f.text({ x: C.M + gw, y: C.BODY_Y, w: C.BODY_W - gw, h: Frame.th(rows.length) }, rows.map((r) => T.fit(r[1], C.BODY_W - gw - 6)), { bright: 2 });
  return f.build();
}
