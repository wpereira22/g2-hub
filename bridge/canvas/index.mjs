// Canvas: 4th G2 glasses app. A blank receiver that shows only what an agent pushes over MCP.
// createCanvas({log, historyDir, renderDir}) -> { attach(ws), checkToken(t), handleHttp(req,res,url,{send}), status(), callTool(name,args,meta), close() }
// Contract: canvas-r2-spec.md (round 2): one feed, cards entered at the top, boundary bump, tap hide, double-tap home/exit,
// contextual menu, unseen/NEW handling, persisted history.
// Round 3 nav: resume exactly where the wearer was (card + page) after hide/reveal, foreground return, reconnect and
// relaunch (hub-persisted position.json + the client's own saved position in hello.resume); long press is inert
// (the system may own it for Even AI); the peek moved to the menu ("Where am I").
// Renderer: $G2_CANVAS_RENDER_DIR or ./render (hot reloaded by mtime); missing functions or failures -> ./fallback.mjs.
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as fallback from './fallback.mjs';
import { TOOLS, normalizeCall, ToolError } from './tools.mjs';
import { fetchImage, FetchError } from './fetchimg.mjs';
import { createMcpHttp } from './mcp-http.mjs';
import { readAppTokens, sha256hex, safeEqual } from './config.mjs';
import { createStore, historyDir, prepareImage } from './store.mjs';
import { legacyOf, imageBlocks } from './deliver.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_HISTORY = 20;
const RECENT_MS = 15 * 60000; // connect: show the newest item if younger than this
const UNSEEN_WINDOW_MS = 24 * 3600000; // connect: unseen items younger than this are shown as NEW
const EXPIRE_MS = 7 * 24 * 3600000;
const STORE_MAX_BYTES = 24 * 1024 * 1024; // keep the history dir < 25 MB
const BUMP_MS = 2500;
const READING_MS = 10000; // a swipe within this window means "actively reading": pushes toast instead of jumping
const TOAST_MS = 4000;
const NEWEST_MS = 1500;
const INFO_MS = 2500;
const PEEK_MS = 4000; // "Where am I": the menu closes and the page repaints first, so it stays a little longer than INFO_MS
const RESUME_MS = 12 * 3600000; // reconnect/relaunch: resume the last card+page if it was viewed within this window
const POS_SAVE_MS = 800; // debounce for position.json writes
const PING_MS = 25000;
const MAX_MSG = 16 * 1024;
const BIG_IMAGE = 3 * 1024 * 1024; // undecodable sources above this are rendered once and dropped (round-1 behaviour)
const DECK_IMAGE_TOTAL = 16 * 1024 * 1024;
const CACHE_MAX = 120;
const RELOAD_CHECK_MS = 2000;
const MENU = Object.freeze([{ id: 1, name: 'Newest' }, { id: 2, name: 'Next new' }, { id: 3, name: 'Hide' }, { id: 4, name: 'Gestures' }, { id: 5, name: 'Mark all seen' }, { id: 6, name: 'Where am I' }]);
const GESTURES = new Set(['click', 'scroll_up', 'scroll_down', 'double_click', 'long_press', 'long_press_release', 'menu']);
const KIND_NAME = { card: 'Note', image: 'Picture', chart: 'Chart', list: 'List', number: 'Number', status: 'Status', deck: 'Briefing' };

const CTRL = /[\u0000-\u001F\u007F-\u009F]/g;
const logSafe = (s, n) => String(s ?? '').replace(CTRL, ' ').slice(0, n);
const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** Short human title of an item for strips/toasts. */
export function titleOf(it) {
  if (!it) return '';
  let t = one(it.title);
  if (!t && it.kind === 'deck') t = one((it.pages || []).map((p) => p && p.title).find(Boolean));
  if (!t && it.kind === 'number') t = one([it.label, it.value].filter(Boolean).join(' '));
  if (!t && it.kind === 'card') t = one(String(it.body || '').split('\n')[0]);
  if (!t && it.kind === 'list') t = one(it.items?.[0]?.text);
  if (!t && it.kind === 'message') t = one(String(it.text || '').split('\n')[0]);
  if (!t && it.kind === 'artifact') t = one(it.blocks?.find((b) => b.text)?.text) || 'Document';
  if (!t && it.kind === 'app') t = 'Mini app';
  if (!t) t = one(it.header) || KIND_NAME[it.kind] || 'Item';
  return cut(t, 40);
}
export function ageText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function validateView(v) {
  if (!v || typeof v !== 'object' || typeof v.key !== 'string' || !v.key) return 'missing key';
  const T = v.texts, I = v.images === undefined ? [] : v.images;
  if (!Array.isArray(T) || T.length < 1 || T.length > 8) return 'texts must have 1-8 entries';
  if (!Array.isArray(I) || I.length > 4) return 'images must have 0-4 entries';
  if (T.length + I.length > 12) return 'more than 12 containers';
  if (T.filter((t) => t && t.capture === true).length !== 1) return 'exactly one text container must have capture:true';
  const ids = new Set();
  for (const t of T) {
    if (!t || !Number.isInteger(t.id) || t.id < 1 || t.id > 8 || typeof t.text !== 'string' || ![t.x, t.y, t.w, t.h].every(Number.isFinite)) return 'bad text container';
    if (ids.has(t.id)) return `duplicate container id ${t.id}`; ids.add(t.id);
    if (t.text.endsWith('\n')) t.text = t.text.replace(/\n+$/, '') || ' ';
  }
  for (const im of I) {
    if (!im || !Number.isInteger(im.id) || im.id < 10 || im.id > 13) return 'bad image container id';
    if (!(Number.isInteger(im.w) && Number.isInteger(im.h) && im.w >= 20 && im.w <= 288 && im.h >= 20 && im.h <= 144)) return `image ${im.id} size out of range`;
    if (![im.x, im.y].every(Number.isFinite) || typeof im.raw !== 'string' || typeof im.hash !== 'string') return `image ${im.id} malformed`;
    if (Buffer.byteLength(im.raw, 'base64') !== im.w * im.h) return `image ${im.id} raw is not w*h gray8 bytes`;
    if (ids.has(im.id)) return `duplicate container id ${im.id}`; ids.add(im.id);
  }
  if (v.cue !== undefined && (!v.cue || !Number.isInteger(v.cue.id) || !Array.isArray(v.cue.steps))) return 'bad cue';
  if (v.anim !== undefined) {
    const a = v.anim;
    // A bad anim is dropped rather than failing the whole view.
    if (!a || !Number.isInteger(a.id) || !ids.has(a.id) || !Array.isArray(a.steps) || !a.steps.length || a.steps.length > 6
      || !a.steps.every((s) => typeof s === 'string') || !Number.isFinite(a.ms) || a.ms < 120) delete v.anim;
  }
  return null;
}

function imageBytes(item) {
  if (item.kind === 'image') return item.imageBuffer ? item.imageBuffer.length : 0;
  if (item.kind === 'deck') return (item.pages || []).reduce((n, p) => n + (p.imageBuffer ? p.imageBuffer.length : 0), 0);
  return imageBlocks(item).reduce((n, b) => n + (b.imageBuffer ? b.imageBuffer.length : 0), 0);
}
function dropImages(item) {
  if (item.kind === 'image') delete item.imageBuffer;
  if (item.kind === 'deck') for (const p of item.pages || []) delete p.imageBuffer;
  if (['message', 'artifact', 'app'].includes(item.kind)) return; // new kinds keep their (small, prepared) pictures
  item.imageDropped = true;
}

export function createCanvas({ log = console.log, historyDir: histDirOpt, renderDir: renderDirOpt } = {}) {
  const RENDER_DIR = resolve(HERE, renderDirOpt || process.env.G2_CANVAS_RENDER_DIR || 'render');
  const store = createStore(historyDir(histDirOpt), log);
  const pushListeners = new Set(); // other hub apps (Dashboard) told about each new item
  let history = []; // oldest .. newest
  const conns = new Set();
  let seq = 0;
  const byId = (id) => history.find((it) => it.id === id) || null;
  const idxOf = (id) => (id ? history.findIndex((it) => it.id === id) : -1);

  // ---------- persistence ----------
  let saveTimer = null;
  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    try {
      let total = store.save(history);
      while (total > STORE_MAX_BYTES && history.length > 1) { forget(history.shift().id); total = store.save(history); }
    } catch (e) { log(`canvas: history save failed: ${logSafe(e.message, 160)}`); }
  }
  function saveSoon(ms = 1000) { if (!saveTimer) { saveTimer = setTimeout(saveNow, ms); saveTimer.unref?.(); } }
  // ---------- last position (resume) ----------
  let lastPos = null; // {id|null, page, ts}
  let posTimer = null;
  let posWrittenAt = 0;
  function savePosNow() {
    if (posTimer) { clearTimeout(posTimer); posTimer = null; }
    if (!lastPos) return;
    try { store.savePosition(lastPos); posWrittenAt = Date.now(); } catch (e) { log(`canvas: position save failed: ${logSafe(e.message, 160)}`); }
  }
  /** Remember the card+page on screen (debounced write; an unchanged position is re-stamped at most once a minute). */
  function notePosition(id, page, now = Date.now()) {
    const same = lastPos && lastPos.id === id && lastPos.page === page;
    lastPos = { id, page, ts: now };
    if (posTimer || (same && now - posWrittenAt < 60000)) return;
    posTimer = setTimeout(savePosNow, POS_SAVE_MS); posTimer.unref?.();
  }
  /** A saved position worth resuming: item still exists and was viewed within RESUME_MS. */
  function validPos(p, now) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !Number.isFinite(Number(p.ts))) return null;
    const ts = Number(p.ts);
    if (now - ts > RESUME_MS || ts > now + 60000) return null;
    if (!byId(p.id)) return null;
    const page = Number.isInteger(Number(p.page)) && Number(p.page) >= 0 ? Math.min(Number(p.page), 499) : 0;
    return { id: p.id, page, ts };
  }

  function prune(now = Date.now()) {
    const before = history.length;
    const keep = history.filter((it) => now - it.ts < EXPIRE_MS);
    for (const it of history) if (!keep.includes(it)) forget(it.id);
    history = keep;
    while (history.length > MAX_HISTORY) forget(history.shift().id);
    return history.length !== before;
  }

  // ---------- renderer (hot reload by mtime, at most every 2 s) ----------
  let renderer = null, rendererV = -1, lastCheck = 0, checking = null;
  const cache = new Map(); // ck -> view (LRU by insertion order)
  const pagesCache = new Map(); // `${id}:${rendererV}` -> n
  const lastByPage = new Map(); // `${id}:${page}` -> last renderer view (for items whose image buffer was dropped)
  const warned = new Map(); // throttle renderer error logs
  const warn = (k, msg) => { const t = warned.get(k) || 0; if (Date.now() - t > 60000) { warned.set(k, Date.now()); log(msg); } };

  function renderMtime() {
    let max = 0;
    try {
      for (const f of readdirSync(RENDER_DIR, { recursive: true })) {
        const s = String(f);
        if (s.includes('node_modules') || s.startsWith('.')) continue;
        try { const st = statSync(join(RENDER_DIR, s)); if (st.isFile() && st.mtimeMs > max) max = st.mtimeMs; } catch {}
      }
    } catch {}
    return Math.floor(max);
  }
  async function checkRenderer() {
    if (Date.now() - lastCheck < RELOAD_CHECK_MS) return false;
    if (checking) return checking;
    lastCheck = Date.now();
    checking = (async () => {
      const v = renderMtime();
      if (v === rendererV) return false;
      rendererV = v; cache.clear(); pagesCache.clear();
      if (!v || !existsSync(join(RENDER_DIR, 'index.mjs'))) {
        if (renderer) log('canvas: renderer removed; using text fallback');
        renderer = null; return true;
      }
      try {
        const m = await import(pathToFileURL(join(RENDER_DIR, 'index.mjs')).href + '?v=' + v);
        if (typeof m.renderPage !== 'function' || typeof m.pages !== 'function') throw new Error('render/index.mjs must export pages() and renderPage()');
        renderer = m; log(`canvas: renderer loaded (v=${v})`);
      } catch (e) { renderer = null; log(`canvas: renderer load failed, using text fallback: ${logSafe(e.message, 300)}`); }
      return true;
    })();
    try { return await checking; } finally { checking = null; }
  }

  async function pagesOf(item) {
    const k = `${item.id}:${rendererV}`;
    if (pagesCache.has(k)) return pagesCache.get(k);
    let n = null;
    if (renderer) {
      try { n = await renderer.pages(legacyOf(item)); if (!Number.isInteger(n) || n < 1 || n > 500) { warn('pages', `canvas: renderer pages() returned ${logSafe(n, 20)}; using fallback count`); n = null; } }
      catch (e) { warn('pages', `canvas: renderer pages() threw: ${logSafe(e.message, 200)}`); n = null; }
    }
    if (n === null) n = fallback.pages(legacyOf(item));
    pagesCache.set(k, n);
    return n;
  }
  function cachePut(ck, view) { cache.set(ck, view); while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value); }
  function forget(id) {
    for (const m of [cache, pagesCache, lastByPage]) for (const k of [...m.keys()]) if (k.startsWith(`${id}:`)) m.delete(k);
  }

  /** Special screen (idle/hidden/help): renderer function if present and valid, else the fallback. */
  async function special(fn, args, fb) {
    const ck = `${fn}:${rendererV}:${JSON.stringify(args ?? null)}`;
    if (cache.has(ck)) return { view: cache.get(ck), ck };
    let view = null;
    if (renderer && typeof renderer[fn] === 'function') {
      try { const v = await renderer[fn](args); const err = validateView(v); if (!err) view = v; else warn(fn, `canvas: renderer ${fn} invalid view: ${err}`); }
      catch (e) { warn(fn, `canvas: renderer ${fn} threw: ${logSafe(e.message, 200)}`); }
    }
    if (!view) view = fb(args);
    cachePut(ck, view);
    return { view, ck };
  }

  // ---------- per-connection view state ----------
  function curIdx(conn) {
    const i = idxOf(conn.id);
    if (i < 0 && conn.id) { conn.id = null; conn.page = 0; } // the item expired or was cleared: back to Home
    return i;
  }
  function atHome(conn) { const i = curIdx(conn); return i < 0 || (i === history.length - 1 && conn.page === 0); }
  function enter(conn, id, page = 0) {
    const it = byId(id);
    conn.id = it ? id : null; conn.page = page; conn.bump = null; conn.help = false;
    conn.visitNewId = it && !it.seen ? id : null;
    if (conn.tStrip?.v.kind === 'newest') conn.tStrip = null;
  }
  function goHome(conn) {
    if (history.length) enter(conn, history[history.length - 1].id, 0); else { conn.id = null; conn.page = 0; }
    conn.hidden = false; conn.help = false; conn.bump = null; conn.tStrip = null;
  }
  const live = (t, now) => (t && t.until > now ? t.v : null);
  function stripFor(conn, i, now) {
    const len = history.length;
    if (conn.bump && conn.bump.until > now) {
      if (conn.bump.dir === 'older') return i > 0 ? { kind: 'older', text: `» older · ${titleOf(history[i - 1])}` } : { kind: 'end', text: 'end of history' };
      if (i < len - 1) return { kind: 'newer', text: `« newer · ${titleOf(history[i + 1])}` };
    }
    return live(conn.tStrip, now);
  }
  function peekText(i, now) {
    const len = history.length, it = history[i];
    return `${len - i} of ${len} · ${ageText(now - it.ts)} · ${it.source || 'Claude'}`;
  }
  function cornerFor(conn, i, now, isNew) {
    const t = live(conn.tCorner, now);
    if (t) return t;
    // First edge swipe (boundary cue): also show where you are, unless the NEW cue owns the corner.
    if (!isNew && conn.bump && conn.bump.until > now) return { kind: 'pos', text: `${history.length - i} of ${history.length}` };
    return null;
  }
  function newInfo(conn, it) {
    const nl = conn.newList.filter((id) => idxOf(id) >= 0);
    const isNew = nl.includes(it.id) && (!it.seen || conn.visitNewId === it.id);
    return { isNew, newIndex: isNew ? nl.indexOf(it.id) + 1 : null, newCount: isNew ? nl.length : 0 };
  }
  // Transient overrides (bump window, toasts, "▲ newest") expire on a timer that re-sends the plain view.
  function schedule(conn) {
    if (conn.timer) { clearTimeout(conn.timer); conn.timer = null; }
    const ends = [conn.bump?.until, conn.tStrip?.until, conn.tCorner?.until].filter(Number.isFinite);
    if (!ends.length) return;
    const delay = Math.max(20, Math.min(...ends) - Date.now() + 15);
    conn.timer = setTimeout(() => {
      conn.timer = null;
      const now = Date.now();
      if (conn.bump && conn.bump.until <= now) conn.bump = null;
      if (conn.tStrip && conn.tStrip.until <= now) conn.tStrip = null;
      if (conn.tCorner && conn.tCorner.until <= now) conn.tCorner = null;
      schedule(conn);
      void sendView(conn);
    }, delay);
    conn.timer.unref?.();
  }
  function flash(conn, { strip, corner }, ms) {
    const until = Date.now() + ms;
    if (strip) conn.tStrip = { v: strip, until };
    if (corner) conn.tCorner = { v: corner, until };
    schedule(conn);
  }
  function idleArgs() {
    const last = history[history.length - 1];
    return { connected: true, historyCount: history.length, unseenCount: history.filter((it) => !it.seen).length,
      newestTitle: last ? titleOf(last) : null, newestAge: last ? ageText(Date.now() - last.ts) : null };
  }

  /** -> {view, ck, itemId, page, pulse}; ck identifies the exact content (item, page, full ctx, renderer version). */
  async function viewFor(conn) {
    await checkRenderer();
    if (conn.help) return special('renderHelp', undefined, () => fallback.renderHelp());
    if (conn.hidden) return special('renderHidden', undefined, () => fallback.renderHidden());
    const i = curIdx(conn);
    if (i < 0) return special('renderIdle', idleArgs(), (a) => fallback.renderIdle(a));
    const now = Date.now();
    const item = history[i];
    const count = await pagesOf(item);
    conn.page = Math.min(Math.max(0, conn.page), count - 1);
    const ni = newInfo(conn, item);
    const ctx = {
      history: { index: i, count: history.length },
      pos: { n: history.length - i, count: history.length },
      page: { index: conn.page, count },
      ...ni,
      strip: stripFor(conn, i, now),
      corner: cornerFor(conn, i, now, ni.isNew),
      pulse: conn.pulseId === item.id && conn.page === 0,
    };
    const ck = `${item.id}:${conn.page}:${rendererV}:${JSON.stringify(ctx)}`;
    const meta = { itemId: item.id, page: conn.page, pulse: ctx.pulse };
    if (cache.has(ck)) return { view: cache.get(ck), ck, ...meta };
    let view = null;
    if (renderer && !item.imageDropped) {
      try {
        view = await renderer.renderPage(legacyOf(item), conn.page, ctx);
        const err = validateView(view);
        if (err) { warn('render', `canvas: renderer returned an invalid view (${item.kind}): ${err}; using text fallback`); view = null; }
        else lastByPage.set(`${item.id}:${conn.page}`, view);
      } catch (e) { warn('render', `canvas: renderer threw (${item.kind}): ${logSafe(e.message, 200)}; using text fallback`); view = null; }
    }
    if (!view && item.imageDropped) view = lastByPage.get(`${item.id}:${conn.page}`) || null;
    if (!view) view = fallback.renderPage(legacyOf(item), conn.page, ctx);
    cachePut(ck, view);
    return { view, ck, ...meta };
  }

  function markSeen(id) {
    const it = byId(id);
    if (it && !it.seen) { it.seen = true; saveSoon(); }
  }

  async function sendView(conn, force = false) {
    const my = ++conn.seq;
    let r;
    try { r = await viewFor(conn); } catch (e) { log(`canvas: view failed: ${logSafe(e.message, 200)}`); r = { view: fallback.renderIdle({ connected: true }), ck: 'error' }; }
    if (my !== conn.seq || conn.ws.readyState !== 1) return;
    if (r.pulse) conn.pulseId = null; // the pulse plays once
    if (!force && r.ck === conn.lastCk) return;
    conn.lastCk = r.ck;
    // pos: the card+page on screen (null = Home); omitted while hidden / on the gesture card so the client keeps the last one.
    const pos = r.itemId ? { id: r.itemId, page: r.page } : (conn.hidden || conn.help ? undefined : null);
    try { conn.ws.send(JSON.stringify({ type: 'canvas_view', view: { ...r.view, menu: MENU }, ...(pos !== undefined ? { pos } : {}) })); } catch (e) { log(`canvas: send failed: ${logSafe(e.message, 120)}`); return; }
    if (r.itemId && r.page === 0) markSeen(r.itemId);
    if (pos !== undefined) notePosition(pos ? pos.id : null, pos ? pos.page : 0);
  }
  const sendAll = (force = false) => { for (const c of conns) void sendView(c, force); };
  function sendExit(conn) {
    log('canvas: double tap at home -> exit');
    try { conn.ws.send(JSON.stringify({ type: 'canvas_exit' })); } catch {}
  }

  // Hot reload: while an app is connected, re-send the view when the renderer changes.
  let reloadTimer = null;
  function syncReloadTimer() {
    if (conns.size && !reloadTimer) { reloadTimer = setInterval(async () => { if (await checkRenderer()) sendAll(true); }, RELOAD_CHECK_MS + 100); reloadTimer.unref?.(); }
    if (!conns.size && reloadTimer) { clearInterval(reloadTimer); reloadTimer = null; }
  }

  // ---------- gestures ----------
  async function swipe(conn, dir, now) {
    const len = history.length;
    if (!len) return;
    const i = curIdx(conn);
    if (i < 0) { if (dir > 0) { enter(conn, history[len - 1].id); return sendView(conn); } return; } // Home: down opens the newest
    const count = await pagesOf(history[i]);
    if (conn.tStrip?.v.kind === 'newest') conn.tStrip = null;
    if (dir > 0) {
      if (conn.page < count - 1) { conn.page++; conn.bump = null; return sendView(conn); }
      if (conn.bump && conn.bump.dir === 'older' && conn.bump.until > now && i > 0) { enter(conn, history[i - 1].id); schedule(conn); return sendView(conn); }
      conn.bump = { dir: 'older', until: now + BUMP_MS }; schedule(conn); return sendView(conn);
    }
    if (conn.page > 0) { conn.page--; conn.bump = null; return sendView(conn); }
    if (i === len - 1) { conn.bump = null; flash(conn, { strip: { kind: 'newest', text: '« top · newest' } }, NEWEST_MS); return sendView(conn); }
    if (conn.bump && conn.bump.dir === 'newer' && conn.bump.until > now) { enter(conn, history[i + 1].id); schedule(conn); return sendView(conn); }
    conn.bump = { dir: 'newer', until: now + BUMP_MS }; schedule(conn); return sendView(conn);
  }

  function nextUnseen(conn) {
    const i = curIdx(conn);
    const order = [];
    for (let k = (i < 0 ? history.length : i) - 1; k >= 0; k--) order.push(k); // older than the current item first
    for (let k = history.length - 1; k > i && i >= 0; k--) order.push(k); // then wrap from the newest
    const k = order.find((x) => !history[x].seen);
    return k === undefined ? null : history[k];
  }

  async function menu(conn, id) {
    switch (id) {
      case 1: goHome(conn); return sendView(conn, true);
      case 2: {
        const it = nextUnseen(conn);
        conn.hidden = false; conn.help = false;
        if (it) { enter(conn, it.id); if (!conn.newList.includes(it.id)) conn.newList = [...conn.newList, it.id].sort((a, b) => idxOf(b) - idxOf(a)); return sendView(conn); }
        flash(conn, { corner: { kind: 'toast', text: 'All caught up' } }, INFO_MS); return sendView(conn);
      }
      case 3: conn.hidden = true; conn.bump = null; return sendView(conn);
      case 4: conn.help = true; conn.hidden = false; return sendView(conn);
      case 5: {
        let n = 0;
        for (const it of history) if (!it.seen) { it.seen = true; n++; }
        if (n) saveNow();
        for (const c of conns) { c.newList = []; c.visitNewId = null; }
        conn.hidden = false; conn.help = false;
        flash(conn, { corner: { kind: 'toast', text: 'All seen' } }, INFO_MS);
        return sendAll();
      }
      case 6: { // Where am I: position · age · source for a few seconds (was the round-2 long-press peek)
        conn.hidden = false; conn.help = false; conn.bump = null;
        const i = curIdx(conn);
        if (i < 0) return sendView(conn);
        flash(conn, { strip: { kind: 'peek', text: peekText(i, Date.now()) }, corner: { kind: 'peek', text: `${history.length - i} of ${history.length}` } }, PEEK_MS);
        return sendView(conn);
      }
      default: return undefined;
    }
  }

  async function gesture(conn, g, msg) {
    // Long press is inert in Canvas: the system may own it (Even AI / talk). No state change, no redraw.
    if (g === 'long_press' || g === 'long_press_release') return undefined;
    const now = Date.now();
    conn.lastInputAt = now;
    if (conn.asleep) { // first input after a display sleep: the wearer is waking it, so a tap only shows (never hides)
      conn.asleep = false;
      if (g === 'click') { conn.hidden = false; conn.help = false; return sendView(conn); }
    }
    if (g === 'menu') return menu(conn, Number(msg.item));
    if (conn.hidden) { // while hidden any gesture only shows again; double tap still goes home / exits at home
      if (g === 'double_click') { if (atHome(conn)) return sendExit(conn); goHome(conn); return sendView(conn, true); }
      conn.hidden = false; return sendView(conn);
    }
    if (conn.help) { // any gesture leaves the gesture card (double tap: to newest)
      conn.help = false;
      if (g === 'double_click') { goHome(conn); return sendView(conn, true); }
      return sendView(conn);
    }
    switch (g) {
      case 'click': conn.hidden = true; conn.bump = null; return sendView(conn);
      case 'double_click': if (atHome(conn)) return sendExit(conn); goHome(conn); return sendView(conn, true);
      case 'scroll_down': case 'scroll_up': conn.lastSwipeAt = now; return swipe(conn, g === 'scroll_down' ? 1 : -1, now);
      default: return undefined;
    }
  }

  /** hello (connect / reconnect / relaunch). Order: NEW unseen -> resume saved position (< RESUME_MS) -> round-2 rule. -> 'new'|'resume'|'newest'|'home' */
  function onHello(conn, msg = {}) {
    const now = Date.now();
    if (prune(now)) saveNow();
    Object.assign(conn, { hidden: false, help: false, bump: null, tStrip: null, tCorner: null, lastSwipeAt: 0, lastInputAt: now, pulseId: null });
    schedule(conn);
    const unseen = history.filter((it) => !it.seen && now - it.ts < UNSEEN_WINDOW_MS);
    if (unseen.length) {
      conn.newList = unseen.map((it) => it.id).reverse(); // newest first
      enter(conn, conn.newList[0]);
      return 'new';
    }
    conn.newList = [];
    // Either source may restore: the client's saved position (hello.resume) or the hub's position.json; newest wins.
    const cands = [validPos(msg.resume, now), validPos(lastPos, now)].filter(Boolean).sort((a, b) => b.ts - a.ts);
    if (cands.length) { enter(conn, cands[0].id, cands[0].page); return 'resume'; } // page is clamped to the item's page count in viewFor
    const last = history[history.length - 1];
    if (last && now - last.ts < RECENT_MS) { enter(conn, last.id); return 'newest'; }
    conn.id = null; conn.page = 0;
    return 'home';
  }

  /** background: the display went off / app left the front (unpaired FOREGROUND_EXIT; waking sends nothing).
   *  Keep the card+page; if hidden, draw it now so the wake shows it; remember that the next tap is a wake tap. */
  function onBackground(conn) {
    conn.asleep = true; conn.hidden = false; conn.help = false; conn.bump = null;
    if (lastPos) { lastPos = { ...lastPos, ts: Date.now() }; savePosNow(); }
  }

  /** foreground: the app is back in front (also fires around the OS menu, so never move on its own).
   *  Unhide and keep the card+page; a push that arrived after the wearer's last gesture still wins (NEW cue),
   *  except when the client says the repaint was triggered by an input (menu pick / gesture), which acts next. */
  function onForeground(conn, msg = {}) {
    conn.hidden = false; conn.help = false;
    if (msg.why === 'input') return;
    const now = Date.now();
    const fresh = history.filter((it) => !it.seen && it.ts > (conn.lastInputAt || 0) && now - it.ts < UNSEEN_WINDOW_MS);
    if (fresh.length) {
      const it = fresh[fresh.length - 1];
      if (conn.id !== it.id) {
        enter(conn, it.id, 0);
        conn.newList = [it.id, ...conn.newList.filter((id) => id !== it.id && idxOf(id) >= 0 && !history[idxOf(id)].seen)];
      }
    }
  }

  // ---------- WebSocket (app <-> hub) ----------
  function attach(ws) {
    const conn = { ws, id: null, page: 0, hidden: false, help: false, bump: null, tStrip: null, tCorner: null, timer: null,
      lastSwipeAt: 0, lastInputAt: Date.now(), pulseId: null, newList: [], visitNewId: null, seq: 0, lastCk: '', alive: true, logs: [] };
    conns.add(conn); syncReloadTimer();
    log(`canvas: app connected; ${conns.size} session(s)`);
    const ping = setInterval(() => {
      if (!conn.alive) { try { ws.terminate(); } catch {} return; }
      conn.alive = false; try { ws.ping(); } catch {}
    }, PING_MS);
    ping.unref?.();
    ws.on('pong', () => { conn.alive = true; });
    const logLimited = () => { const now = Date.now(); conn.logs = conn.logs.filter((t) => now - t < 60000); if (conn.logs.length >= 60) return true; conn.logs.push(now); return false; };
    ws.on('message', (data, isBinary) => {
      conn.alive = true;
      if (isBinary) return;
      const len = Buffer.isBuffer(data) ? data.length : Array.isArray(data) ? data.reduce((n, b) => n + b.length, 0) : Buffer.byteLength(String(data));
      if (len > MAX_MSG) return;
      let msg; try { msg = JSON.parse(Array.isArray(data) ? Buffer.concat(data).toString() : data.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      switch (msg.type) {
        case 'hello': {
          const how = onHello(conn, msg); conn.hello = true;
          log(`canvas: hello build=${logSafe(msg.build, 40)}${msg.resume ? ' (resume sent)' : ''} -> ${how === 'new' ? `NEW (${conn.newList.length} unseen)` : how === 'resume' ? `resume p${conn.page + 1}` : how}`);
          return void sendView(conn, true);
        }
        case 'foreground': conn.asleep = false; onForeground(conn, msg); return void sendView(conn, true);
        case 'background': onBackground(conn); return void sendView(conn);
        case 'gesture':
          if (GESTURES.has(msg.gesture)) void Promise.resolve().then(() => gesture(conn, msg.gesture, msg)).catch((e) => log(`canvas: gesture failed: ${logSafe(e.message, 120)}`));
          return;
        case 'log':
          if (typeof msg.msg === 'string' && !logLimited()) log(`canvas: client: ${logSafe(msg.msg, 500)}`);
          return;
        case 'image_ack': {
          if (logLimited()) return;
          const results = Array.isArray(msg.results) ? msg.results.slice(0, 8).map((r) => logSafe(r, 24)) : [];
          const ms = Number.isFinite(msg.ms) ? Math.round(msg.ms) : '?';
          log(`canvas: image_ack ${logSafe(msg.key, 60)} [${results.join(',')}] ${ms}ms`);
          return;
        }
        default: return; // anything else is ignored
      }
    });
    ws.on('close', () => {
      clearInterval(ping); if (conn.timer) clearTimeout(conn.timer);
      // The resume window counts from when the wearer left, not from the last redraw.
      if (lastPos && conn.hello) { lastPos = { ...lastPos, ts: Date.now() }; savePosNow(); }
      conns.delete(conn); syncReloadTimer(); log(`canvas: app disconnected; ${conns.size} session(s)`);
    });
    ws.on('error', () => {});
    return conn;
  }

  // ---------- tools ----------
  async function loadImage(it, where) {
    let r;
    try { r = await fetchImage(it.source); } catch (e) {
      const msg = e instanceof FetchError ? e.message : 'image download failed';
      throw new ToolError(`${where}${msg}`);
    }
    delete it.source;
    let buf = null;
    try { buf = await prepareImage(r.buffer, { mode: it.mode, fit: it.fit }); } catch { buf = null; }
    it.imageBuffer = buf || r.buffer; // undecodable here: keep the original; the renderer may still read it
    return it.imageBuffer.length;
  }

  function stateResult() {
    const first = conns.values().next().value;
    const last = history[history.length - 1];
    let cur = null;
    if (first) { const i = curIdx(first); cur = i >= 0 ? history[i] : null; } else cur = last || null;
    return { connected: conns.size > 0, history_count: history.length, unseen_count: history.filter((it) => !it.seen).length,
      last_push_seen: last ? !!last.seen : false, current_kind: cur ? cur.kind : null, hidden: first ? !!first.hidden : false };
  }

  // ---------- checkboxes (0.4.0): The wearer ticks list items and artifact checklist items on the Dashboard; saved on the item ----------
  // ref: { i } for a list item, { b, i } for item i of artifact block b. Agents read the state back with canvas_state.
  function setChecked(id, ref, value) {
    const it = byId(id); if (!it) return null;
    let x = null;
    if (it.kind === 'list' && ref.b === undefined) { x = it.items?.[ref.i]; if (!x || x.checked === undefined) return null; x.checked = !!value; }
    else if (it.kind === 'artifact') { const b = it.blocks?.[ref.b]; x = b?.type === 'checklist' ? b.items?.[ref.i] : null; if (!x) return null; x.done = !!value; }
    else return null;
    it.checkedAt = Date.now();
    saveNow();
    log(`canvas: checkbox ${value ? 'checked' : 'unchecked'} on ${id}`);
    return { ok: true, value: !!value };
  }
  // ---------- choices made in messages and mini apps (Dashboard) ----------
  const choiceWaiters = new Set();
  const hasChoices = (it) => it && (it.kind === 'app' || (it.kind === 'message' && it.choices?.length));
  function recordChoice(id, entry) {
    const it = byId(id); if (!hasChoices(it)) return null;
    const e = { at: Date.now(), choice: String(entry.choice || '').slice(0, 40), label: String(entry.label || '').slice(0, 60), screen: entry.screen ? String(entry.screen).slice(0, 40) : undefined, risky: entry.risky ? true : undefined };
    it.results = [e, ...(it.results || [])].slice(0, 50);
    saveNow();
    for (const w of choiceWaiters) { try { w(id, e); } catch {} }
    log(`canvas: choice recorded for ${id}`);
    return e;
  }
  async function appResult({ id, since, wait }) {
    const pick = () => (id ? byId(id) : [...history].reverse().find(hasChoices));
    let it = pick();
    if (!it) return { ok: false, error: id ? 'no such item (it may have expired)' : 'no message or app with choices yet' };
    const ticks = (x) => (x.kind === 'list' ? (x.items || []).filter((y) => y.checked !== undefined).map((y) => ({ text: y.text, checked: !!y.checked }))
      : x.kind === 'artifact' ? (x.blocks || []).flatMap((b) => (b.type === 'checklist' ? b.items.map((y) => ({ text: y.text, checked: !!y.done })) : [])) : []);
    if (!hasChoices(it)) { const c = ticks(it); if (c.length) return { ok: true, id: it.id, kind: it.kind, title: titleOf(it), opened: !!it.seen, checklist: c, checked_at: it.checkedAt || null }; return { ok: false, error: 'that item has no choices or checkboxes' }; }
    const fresh = () => (it.results || []).filter((r) => r.at > since);
    if (wait > 0 && !fresh().length) {
      await new Promise((resolve) => {
        const t = setTimeout(done, wait * 1000);
        function done() { clearTimeout(t); choiceWaiters.delete(w); resolve(); }
        const w = (cid) => { if (cid === it.id) done(); };
        choiceWaiters.add(w);
      });
      it = byId(it.id) || it;
    }
    const results = (it.results || []).filter((r) => r.at > since);
    return { ok: true, id: it.id, kind: it.kind, title: titleOf(it), opened: !!it.seen, choices: results, note: 'A choice is a tap, not a spoken yes. For anything risky, ask the wearer to say yes first.' };
  }

  async function callTool(name, args, meta = {}) {
    try {
      const act = normalizeCall(name, args);
      if (act.action === 'state') return stateResult();
      if (act.action === 'result') return await appResult(act);
      if (act.action === 'clear') {
        for (const it of history) forget(it.id);
        history = [];
        saveNow();
        for (const c of conns) { Object.assign(c, { id: null, page: 0, hidden: false, help: false, bump: null, tStrip: null, tCorner: null, newList: [], visitNewId: null }); schedule(c); }
        sendAll();
        log(`canvas: cleared -> ${conns.size} session(s)`);
        return { ok: true, shown: conns.size > 0, pages: 0, glasses_connected: conns.size > 0 };
      }
      const item = act.item;
      if (item.kind === 'image') await loadImage(item, 'image: ');
      { let total = 0; const pics = imageBlocks(item);
        for (let i = 0; i < pics.length; i++) { pics[i].mode ||= 'photo'; pics[i].fit ||= 'contain'; total += await loadImage(pics[i], `picture ${i + 1}: `); if (total > DECK_IMAGE_TOTAL) throw new ToolError('pictures too large in total (max 16 MB)'); } }
      if (item.kind === 'deck') {
        let total = 0;
        for (let i = 0; i < item.pages.length; i++) {
          if (item.pages[i].kind !== 'image') continue;
          total += await loadImage(item.pages[i], `pages[${i}] image: `);
          if (total > DECK_IMAGE_TOTAL) throw new ToolError('deck images too large in total (max 16 MB)');
        }
      }
      const now = Date.now();
      item.id = `c${now.toString(36)}${(++seq).toString(36)}`;
      item.ts = now;
      item.seen = false;
      item.source = ['claude.ai', 'Claude Code', 'Claude'].includes(meta.source) ? meta.source : 'Claude';
      // Decide per connection BEFORE the push changes what "newest" means.
      const plan = [...conns].map((c) => {
        const reading = !c.hidden && !c.help && !atHome(c) && now - c.lastSwipeAt < READING_MS;
        return [c, reading];
      });
      history.push(item);
      prune(now);
      await checkRenderer();
      const pages = await pagesOf(item);
      if (imageBytes(item) > BIG_IMAGE) {
        // Undecodable large source: render every page now, then free the buffer(s) (round-1 behaviour).
        const probe = { id: item.id, page: 0, hidden: false, help: false, newList: [], visitNewId: null };
        for (let p = 0; p < pages; p++) { probe.page = p; try { await viewFor(probe); } catch {} }
        dropImages(item);
      }
      let jumped = 0;
      const title = titleOf(item);
      for (const [c, reading] of plan) {
        c.newList = [item.id, ...c.newList.filter((id) => id !== item.id && idxOf(id) >= 0 && !history[idxOf(id)].seen)];
        if (reading) {
          flash(c, { corner: { kind: 'toast', text: `● new · ${title}` }, strip: { kind: 'hint', text: 'double-tap for newest' } }, TOAST_MS);
        } else {
          enter(c, item.id, 0);
          c.hidden = false; c.pulseId = item.id; jumped++;
          schedule(c);
        }
      }
      saveNow();
      sendAll();
      for (const fn of pushListeners) { try { fn(item.id); } catch {} }
      log(`canvas: push ${item.kind} (${pages} page${pages === 1 ? '' : 's'}) from ${item.source} -> ${conns.size} session(s), ${jumped} jumped`);
      const res = { ok: true, id: item.id, shown: jumped > 0, pages, glasses_connected: conns.size > 0 };
      if (['message', 'artifact', 'app'].includes(item.kind)) { res.inbox = true; res.note = 'Waiting in the Dashboard Inbox with a new badge; it does not jump onto the screen.'; }
      if (!conns.size) res.queued = true;
      else if (!jumped) res.notified = true; // wearer was reading: toast shown, item waits as NEW
      return res;
    } catch (e) {
      if (e instanceof ToolError) return { ok: false, error: e.message };
      log(`canvas: tool ${logSafe(name, 40)} failed: ${logSafe(e.message, 200)}`);
      return { ok: false, error: 'internal error' };
    }
  }

  // ---------- HTTP (public MCP) ----------
  const mcp = createMcpHttp({ tools: TOOLS, callTool, log });

  function checkToken(t) {
    if (typeof t !== 'string' || t.length < 32 || t.length > 200) return false;
    const h = sha256hex(t);
    let ok = false;
    for (const x of readAppTokens()) if (x && typeof x.sha256 === 'string' && safeEqual(x.sha256, h)) ok = true;
    return ok;
  }

  // ---------- startup: restore persisted history ----------
  try {
    history = store.load();
    for (const it of history) it.seen = !!it.seen;
    const dropped = prune();
    if (history.length) log(`canvas: history loaded: ${history.length} item(s), ${history.filter((i) => !i.seen).length} unseen`);
    if (dropped) saveNow();
  } catch (e) { log(`canvas: history load failed: ${logSafe(e.message, 160)}`); history = []; }
  try { lastPos = store.loadPosition(); } catch { lastPos = null; }
  const pruneTimer = setInterval(() => { if (prune()) { saveNow(); sendAll(); } }, 3600000); pruneTimer.unref?.();

  void checkRenderer();
  return {
    attach,
    checkToken,
    handleHttp: (req, res, url) => mcp.handle(req, res, url),
    status: () => ({ sessions: conns.size, history: history.length, unseen: history.filter((it) => !it.seen).length }),
    callTool,
    // Read-only feed for other hub apps (the Dashboard shows Canvas cards inside itself), drawn with Canvas's own renderer.
    feed: () => history.map((it) => ({ id: it.id, ts: it.ts, kind: it.kind, title: titleOf(it), seen: !!it.seen, source: it.source || 'Claude' })),
    renderCard: async (id, page = 0, ctx = {}) => {
      const item = byId(id); if (!item) return null;
      await checkRenderer();
      const count = await pagesOf(item);
      const pg = Math.min(Math.max(0, page | 0), count - 1);
      const full = { history: { index: idxOf(id), count: history.length }, pos: { n: history.length - idxOf(id), count: history.length },
        page: { index: pg, count }, isNew: false, newIndex: null, newCount: 0, strip: null, corner: null, pulse: false, ...ctx, page: { index: pg, count } };
      let view = null;
      if (renderer && !item.imageDropped) {
        try { view = await renderer.renderPage(legacyOf(item), pg, full); if (validateView(view)) view = null; } catch { view = null; }
      }
      if (!view && item.imageDropped) view = lastByPage.get(`${item.id}:${pg}`) || null;
      if (!view) view = fallback.renderPage(legacyOf(item), pg, full);
      return { view, page: pg, count };
    },
    item: (id) => byId(id), // read-only: Dashboard draws non-picture items in its own text style
    markSeen: (id) => markSeen(id),
    recordChoice: (id, entry) => recordChoice(id, entry),
    setChecked: (id, ref, value) => setChecked(id, ref, value),
    onPush: (fn) => { pushListeners.add(fn); return () => pushListeners.delete(fn); },
    close: () => { clearInterval(pruneTimer); if (saveTimer) saveNow(); if (posTimer) savePosNow(); for (const c of conns) if (c.timer) clearTimeout(c.timer); },
  };
}
