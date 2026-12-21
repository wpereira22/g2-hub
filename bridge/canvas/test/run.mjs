#!/usr/bin/env node
// Canvas round-2 hub harness (silent; no network to glasses, no audio). Run: node canvas/test/run.mjs
// Creates separate createCanvas instances with a temp history dir and fake WebSocket clients.
// Part 1 asserts the navigation state machine and ctx with a stub renderer (test/stub-render) that echoes ctx.
// Part 2 smoke-tests the real renderers (render/, and render-next/ if present): every view must validate.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), 'canvas-r2-test-'));
const CFG = join(TMP, 'cfg'); mkdirSync(CFG, { mode: 0o700 });
const SECRET = 'T'.repeat(43);
writeFileSync(join(CFG, 'connector.json'), JSON.stringify({ secret: SECRET }), { mode: 0o600 });
process.env.G2_CANVAS_CFG_DIR = CFG;
process.env.G2_BRIDGE_URL = 'http://127.0.0.1:1'; // never the live hub
const { createCanvas } = await import('../index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; let failed = 0;
function ok(cond, label, extra) { results.push([!!cond, label]); if (!cond) { failed++; console.log(`FAIL ${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra).slice(0, 400) : ''}`); } }
const quiet = () => {}; const logs = []; const log = (m) => logs.push(m);

class FakeWs extends EventEmitter {
  constructor() { super(); this.readyState = 1; this.out = []; }
  send(s) { this.out.push(JSON.parse(s)); }
  ping() {} terminate() { this.readyState = 3; this.emit('close'); }
  close() { this.readyState = 3; this.emit('close'); }
}
async function msg(ws, obj, wait = 60) { ws.emit('message', Buffer.from(JSON.stringify(obj)), false); await sleep(wait); }
const g = (ws, gesture, extra = {}, wait) => msg(ws, { type: 'gesture', gesture, ...extra }, wait);
const lastOut = (ws) => ws.out[ws.out.length - 1];
function lastView(ws) { for (let i = ws.out.length - 1; i >= 0; i--) if (ws.out[i].type === 'canvas_view') return ws.out[i].view; return null; }
function info(ws) { const v = lastView(ws); const t = v?.texts?.find((x) => x.id === 2)?.text; try { return JSON.parse(t); } catch { return { raw: t }; } }
const call = (c, name, args, meta) => c.callTool(name, args, meta);
const card = (title, body) => ({ title, ...(body ? { body } : {}) });

// ======================= Part 1: state machine with the stub renderer =======================
const HIST = join(TMP, 'hist');
const STUB = join(HERE, 'stub-render');
let c = createCanvas({ log, historyDir: HIST, renderDir: STUB });
await sleep(100);

// offline pushes
let r = await call(c, 'canvas_card', card('A'));
ok(r.ok && r.queued === true && r.shown === false, 'offline push -> queued:true', r);
await sleep(5);
await call(c, 'canvas_card', card('B'));
await sleep(5);
await call(c, 'canvas_card', card('C'), { source: 'claude.ai' });
let st = await call(c, 'canvas_state', {});
ok(st.history_count === 3 && st.unseen_count === 3 && st.last_push_seen === false && st.connected === false, 'state before connect', st);

// connect -> newest unseen with NEW 1/3
const ws = new FakeWs();
c.attach(ws);
await msg(ws, { type: 'hello', build: 'canvas-0.2.0' }, 120);
let i = info(ws);
ok(i.title === 'C' && i.page === 0 && i.ctx.isNew && i.ctx.newIndex === 1 && i.ctx.newCount === 3, 'connect: newest unseen with NEW 1/3', i);
ok(i.ctx.pos.n === 1 && i.ctx.pos.count === 3 && i.ctx.history.index === 2, 'ctx pos/history', i.ctx);
ok(Array.isArray(lastView(ws).menu) && lastView(ws).menu.length === 6 && lastView(ws).menu.map((m) => m.id).join() === '1,2,3,4,5,6' && lastView(ws).menu[5].name === 'Where am I', 'view.menu: 6 items ids 1-6 (6 = Where am I)', lastView(ws).menu);
st = await call(c, 'canvas_state', {});
ok(st.unseen_count === 2 && st.last_push_seen === true && st.connected === true && st.current_kind === 'card', 'seen set once page 1 was sent', st);

// walk down through the NEW items with boundary bumps
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'C' && i.ctx.strip?.kind === 'older' && i.ctx.strip.text === '» older · B', 'bump armed: » older · B', i.ctx.strip);
ok(i.ctx.isNew === true, 'still NEW while visiting the item it was shown on', i.ctx);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'B' && i.page === 0 && i.ctx.isNew && i.ctx.newIndex === 2 && i.ctx.newCount === 3 && !i.ctx.strip, 'second swipe: older item at page 1, NEW 2/3', i);
await g(ws, 'scroll_down'); await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'A' && i.ctx.newIndex === 3, 'walk to A, NEW 3/3', i);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'A' && i.ctx.strip?.kind === 'end' && i.ctx.strip.text === 'end of history', 'oldest: end of history', i.ctx.strip);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'A', 'no wrap at the oldest end', i.title);
st = await call(c, 'canvas_state', {});
ok(st.unseen_count === 0, 'all three seen after walking', st);

// up: newer bump, entered at page 1
await sleep(2700); // let the end bump expire
await g(ws, 'scroll_up'); i = info(ws);
ok(i.title === 'A' && i.ctx.strip?.kind === 'newer' && i.ctx.strip.text === '« newer · B', 'bump armed: « newer · B', i.ctx.strip);
ok(i.ctx.isNew === true && i.ctx.newIndex === 3, 'NEW cue kept while still on the item it arrived on', i.ctx);
await g(ws, 'scroll_up'); i = info(ws);
ok(i.title === 'B' && i.page === 0, 'second swipe up: newer item at page 1', i);
ok(i.ctx.isNew === false, 'B no longer NEW (seen, not the visit-on-arrival)', i.ctx);
// bump window expiry re-sends plain view
await g(ws, 'scroll_up'); i = info(ws);
ok(i.ctx.strip?.kind === 'newer', 'armed again', i.ctx.strip);
const n0 = ws.out.length;
await sleep(2700); i = info(ws);
ok(ws.out.length === n0 + 1 && i.title === 'B' && i.ctx.strip === null, 'bump expiry re-sends the plain view', { n: ws.out.length - n0, strip: i.ctx.strip });
await g(ws, 'scroll_up'); i = info(ws);
ok(i.title === 'B' && i.ctx.strip?.kind === 'newer', 'after expiry the first swipe only arms again', i);

// push while reading (swiped < 10 s ago, not at home) -> toast, no jump
r = await call(c, 'canvas_deck', { title: 'D', pages: [{ kind: 'card', title: 'D1' }, { kind: 'card', title: 'D2' }, { kind: 'card', title: 'D3' }] });
await sleep(60); i = info(ws);
ok(r.ok && r.shown === false && r.notified === true && !r.queued, 'push while reading: not shown, notified', r);
ok(i.title === 'B' && i.ctx.corner?.kind === 'toast' && i.ctx.corner.text === '● new · D' && (i.ctx.strip?.kind === 'hint' || i.ctx.strip?.kind === 'newer'), 'toast corner (+ hint strip unless a bump is armed)', i.ctx);
await sleep(2700); i = info(ws);
ok(i.ctx.corner?.kind === 'toast' && i.ctx.strip?.kind === 'hint' && i.ctx.strip.text === 'double-tap for newest', 'hint strip once the bump window ends', i.ctx);
st = await call(c, 'canvas_state', {});
ok(st.last_push_seen === false && st.unseen_count === 1, 'toasted push stays unseen', st);
// toast expires after 4 s
await sleep(1500); i = info(ws);
ok(i.title === 'B' && !i.ctx.corner && !i.ctx.strip, 'toast expired -> plain view re-sent', i.ctx);

// double tap -> home (newest p1), again -> exit
await g(ws, 'double_click'); i = info(ws);
ok(i.title === 'D' && i.page === 0 && i.ctx.isNew === true && i.ctx.newCount >= 1, 'double tap: home = newest p1 (NEW)', i);
await g(ws, 'double_click');
ok(lastOut(ws).type === 'canvas_exit', 'double tap at home -> canvas_exit', lastOut(ws));

// pages within a deck, bump into older, entered at page 1 in both directions
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'D' && i.page === 1 && i.ctx.page.index === 1 && i.ctx.page.count === 3 && !i.ctx.strip, 'swipe down: next page', i);
await g(ws, 'scroll_down'); await g(ws, 'scroll_down'); i = info(ws);
ok(i.page === 2 && i.ctx.strip?.text === '» older · C', 'last page: » older · C', i);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'C' && i.page === 0, 'into older item at page 1', i);
await g(ws, 'scroll_up'); await g(ws, 'scroll_up'); i = info(ws);
ok(i.title === 'D' && i.page === 0, 'up into newer multi-page item lands on its page 1 (not last)', i);
await g(ws, 'scroll_up'); i = info(ws);
ok(i.ctx.strip?.kind === 'newest' && i.ctx.strip.text === '« top · newest', 'newest p1: « top · newest', i.ctx.strip);
await sleep(1700); i = info(ws);
ok(i.ctx.strip === null && i.title === 'D', '« top · newest expires', i.ctx);

// tap hide/show; any gesture while hidden only shows
await g(ws, 'scroll_down'); // D p2
await g(ws, 'click'); i = info(ws);
ok(i.hidden === true, 'tap hides', i);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'D' && i.page === 1, 'swipe while hidden only shows (no move)', i);
await g(ws, 'click'); i = info(ws); ok(i.hidden === true, 'tap hides again', i);
{ const n = ws.out.length; await g(ws, 'long_press'); await g(ws, 'long_press_release');
  ok(ws.out.length === n && info(ws).hidden === true, 'long press + release while hidden: inert (nothing sent, still hidden)', ws.out.length - n); }
await g(ws, 'click'); i = info(ws);
ok(i.title === 'D' && i.page === 1 && !i.ctx.strip, 'tap-hide then reveal: same card and page (D p2)', i);
await g(ws, 'click'); await g(ws, 'double_click'); i = info(ws);
ok(i.title === 'D' && i.page === 0, 'double tap while hidden (not home): home and shown', i);
await g(ws, 'click'); await g(ws, 'double_click');
ok(lastOut(ws).type === 'canvas_exit', 'double tap hidden-at-home -> exit', lastOut(ws));
await g(ws, 'click'); i = info(ws);
ok(i.title === 'D', 'tap shows again', i);

// long press is inert; the peek lives in the menu ("Where am I", id 6)
await call(c, 'canvas_card', card('E'), { source: 'Claude Code' }); await sleep(60); // at home -> jumps
i = info(ws);
ok(i.title === 'E' && i.ctx.pulse === true && lastView(ws).anim?.steps?.length === 3, 'push at home: jump with pulse (+anim passed through)', i.ctx);
{ const n = ws.out.length, key = lastView(ws).key; st = await call(c, 'canvas_state', {});
  await g(ws, 'long_press'); await g(ws, 'long_press_release');
  const st2 = await call(c, 'canvas_state', {});
  ok(ws.out.length === n && lastView(ws).key === key && JSON.stringify(st) === JSON.stringify(st2), 'long_press / long_press_release: no send, same view key, same state', { sent: ws.out.length - n }); }
await g(ws, 'menu', { item: 6 }); i = info(ws);
ok(i.title === 'E' && i.ctx.strip?.kind === 'peek' && /^1 of 5 · just now · Claude Code$/.test(i.ctx.strip.text) && i.ctx.corner?.text === '1 of 5', 'menu 6 Where am I: peek strip + corner', i.ctx);
ok(i.ctx.pulse === false, 'pulse only once', i.ctx.pulse);
await sleep(4100); i = info(ws);
ok(i.title === 'E' && !i.ctx.strip && !i.ctx.corner, 'Where am I expires after PEEK_MS (4 s)', i.ctx);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.ctx.strip?.kind === 'older' && i.ctx.isNew && i.ctx.corner === null, 'edge swipe on a NEW item: the NEW cue keeps the corner', i.ctx);
await g(ws, 'scroll_down'); await g(ws, 'click'); await g(ws, 'menu', { item: 6 }); i = info(ws);
ok(i.title === 'D' && !i.hidden && /^2 of 5 · just now · Claude$/.test(i.ctx.strip?.text) && i.ctx.corner?.text === '2 of 5', 'Where am I while hidden: shows + peek on older item', i);

// menu
await g(ws, 'menu', { item: 4 }); i = info(ws);
ok(i.help === true, 'menu 4: gestures help', i);
await g(ws, 'scroll_down'); i = info(ws);
ok(i.title === 'D' && i.page === 0, 'any gesture leaves help without moving', i);
await g(ws, 'menu', { item: 3 }); i = info(ws);
ok(i.hidden === true, 'menu 3: hide', i);
await g(ws, 'menu', { item: 1 }); i = info(ws);
ok(i.title === 'E' && i.page === 0, 'menu 1: newest (shown)', i);
await g(ws, 'menu', { item: 2 }); i = info(ws);
ok(i.title === 'E' && i.ctx.corner?.text === 'All caught up', 'menu 2 with nothing unseen: toast All caught up', i.ctx);
// push while reading -> stays unseen; menu 2 finds it
await g(ws, 'scroll_down'); // E is 1 page -> arms bump (still reading E)
await g(ws, 'scroll_down'); // -> D
await call(c, 'canvas_card', card('F')); await sleep(60);
await call(c, 'canvas_card', card('G')); await sleep(60);
i = info(ws);
ok(i.title === 'D' && i.ctx.corner?.text === '● new · G', 'two pushes while reading: toasts, no jump', i);
await g(ws, 'menu', { item: 2 }); i = info(ws);
ok(i.title === 'G' || i.title === 'F', 'menu 2: next unseen opened', i.title);
const firstNext = i.title;
await g(ws, 'menu', { item: 2 }); i = info(ws);
ok((i.title === 'G' || i.title === 'F') && i.title !== firstNext, 'menu 2 again: the other unseen', i.title);
await call(c, 'canvas_card', card('H')); await sleep(60); // menu is not a swipe: wearer counts as idle? lastSwipeAt still recent -> toast or jump depending on position
await g(ws, 'menu', { item: 5 }); i = info(ws);
st = await call(c, 'canvas_state', {});
ok(st.unseen_count === 0 && i.ctx.corner?.text === 'All seen' && i.ctx.isNew === false, 'menu 5: mark all seen', { st, ctx: i.ctx });

// idle > 10 s -> jump
await g(ws, 'scroll_down'); // some swipe
await sleep(10200);
await call(c, 'canvas_card', card('I')); await sleep(60); i = info(ws);
ok(i.title === 'I' && i.ctx.pulse === true, 'push after 10 s without swipes: jump + pulse', i);
// hidden -> jump and show
await g(ws, 'scroll_down'); await g(ws, 'scroll_down'); await g(ws, 'click');
await call(c, 'canvas_card', card('J')); await sleep(60); i = info(ws);
ok(i.title === 'J' && i.ctx.pulse === true, 'push while hidden: show + jump', i);

// Home screen (renderIdle args) and swipe down from Home
await call(c, 'canvas_clear', {}); await sleep(60); i = info(ws);
ok(i.idle && i.idle.historyCount === 0 && i.idle.connected === true, 'clear -> Home (empty state args)', i);
await g(ws, 'double_click');
ok(lastOut(ws).type === 'canvas_exit', 'double tap on Home -> exit', lastOut(ws));
await g(ws, 'scroll_down'); ok(lastOut(ws).type === 'canvas_exit', 'swipe on empty Home: no-op');
ws.close(); await sleep(20);

// connect policy: seen + old -> Home; recent seen -> newest
await call(c, 'canvas_card', card('K'));
const ws2 = new FakeWs(); c.attach(ws2); await msg(ws2, { type: 'hello' }, 100);
i = info(ws2); ok(i.title === 'K' && i.ctx.isNew && i.ctx.newCount === 1, 'connect: one unseen -> NEW', i);
ws2.close(); await sleep(20);
const ws3 = new FakeWs(); c.attach(ws3); await msg(ws3, { type: 'hello' }, 100);
i = info(ws3); ok(i.title === 'K' && !i.ctx.isNew, 'connect: newest seen and < 15 min -> shown without NEW', i);
await g(ws3, 'double_click'); ok(lastOut(ws3).type === 'canvas_exit', 'newest p1 is home -> exit');
ws3.close(); await sleep(20);

// ---- round 3 nav: resume where you were (reconnect, relaunch, hub restart), NEW beats resume, foreground ----
{
  const RH = join(TMP, 'hist-resume');
  let cr = createCanvas({ log, historyDir: RH, renderDir: STUB }); await sleep(100);
  await call(cr, 'canvas_card', card('RA')); await sleep(3);
  await call(cr, 'canvas_deck', { title: 'RB', pages: [{ kind: 'card', title: 'b1' }, { kind: 'card', title: 'b2' }, { kind: 'card', title: 'b3' }] }); await sleep(3);
  await call(cr, 'canvas_card', card('RC'));
  const ids = Object.fromEntries(JSON.parse(readFileSync(join(RH, 'history.json'), 'utf8')).items.map((x) => [x.title, x.id]));
  let w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello' }, 100);
  await g(w, 'menu', { item: 5 }); // all seen
  await sleep(2600); // let the "All seen" toast end
  await g(w, 'scroll_down'); i = info(w);
  ok(i.title === 'RC' && i.ctx.strip?.kind === 'older' && i.ctx.corner?.kind === 'pos' && i.ctx.corner.text === '1 of 3', 'first edge swipe: boundary cue also shows the position (1 of 3)', i.ctx);
  await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); i = info(w); // RB p1, p2, p3
  ok(i.title === 'RB' && i.page === 2, 'setup: on RB page 3', i);
  ok(w.out.filter((m) => m.type === 'canvas_view').at(-1).pos?.id === ids.RB && w.out.filter((m) => m.type === 'canvas_view').at(-1).pos?.page === 2, 'canvas_view carries pos {id,page} for the client');
  await g(w, 'click'); ok(info(w).hidden === true && !('pos' in w.out.at(-1)), 'hidden view carries no pos (client keeps the last)');
  await g(w, 'click'); i = info(w); ok(i.title === 'RB' && i.page === 2, 'tap-hide then reveal: RB page 3 kept', i);
  w.close(); await sleep(20);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello' }, 100); i = info(w);
  ok(i.title === 'RB' && i.page === 2 && !i.ctx.isNew, 'reconnect, hello without resume: hub position -> RB page 3', i);
  w.close(); await sleep(20);
  const pj = JSON.parse(readFileSync(join(RH, 'position.json'), 'utf8'));
  ok(pj.id === ids.RB && pj.page === 2 && Object.keys(pj).sort().join() === 'id,page,ts,v' && (statSync(join(RH, 'position.json')).mode & 0o777) === 0o600, 'position.json persisted (id,page,ts; 0600)', pj);
  cr.close();
  cr = createCanvas({ log, historyDir: RH, renderDir: STUB }); await sleep(100); // hub restart
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello' }, 100); i = info(w);
  ok(i.title === 'RB' && i.page === 2, 'hub restart: persisted position -> RB page 3', i);
  w.close(); await sleep(20);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: ids.RA, page: 0, ts: Date.now() + 5 } }, 100); i = info(w);
  ok(i.title === 'RA' && i.page === 0, 'hello.resume newer than the hub position wins (RA)', i);
  w.close(); await sleep(20);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: ids.RB, page: 9, ts: Date.now() + 5 } }, 100); i = info(w);
  ok(i.title === 'RB' && i.page === 2 && i.ctx.page.count === 3, 'resume page clamped to the page count', i);
  w.close(); await sleep(20);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: 'cdeadbeef1', page: 1, ts: Date.now() + 5 } }, 100); i = info(w);
  ok(i.title === 'RB' && i.page === 2, 'resume of a deleted item ignored -> hub position', i);
  w.close(); await sleep(20); cr.close();
  writeFileSync(join(RH, 'position.json'), JSON.stringify({ v: 1, id: 'cdeadbeef1', page: 0, ts: Date.now() }));
  cr = createCanvas({ log, historyDir: RH, renderDir: STUB }); await sleep(100);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: 'cgone12345', page: 0, ts: Date.now() } }, 100); i = info(w);
  ok(i.title === 'RC' && i.page === 0, 'both positions point at deleted items -> round-2 rule (newest < 15 min)', i);
  await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); // RB p2
  w.close(); await sleep(20);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: ids.RB, page: 1, ts: Date.now() - 13 * 3600000 } }, 100); i = info(w);
  ok(i.title === 'RB' && i.page === 1, 'stale client resume (13 h) ignored, recent hub position used', i);
  w.close(); await sleep(20); cr.close();
  writeFileSync(join(RH, 'position.json'), JSON.stringify({ v: 1, id: ids.RB, page: 1, ts: Date.now() - 13 * 3600000 }));
  const hj = JSON.parse(readFileSync(join(RH, 'history.json'), 'utf8')); for (const x of hj.items) x.ts -= 3600000; writeFileSync(join(RH, 'history.json'), JSON.stringify(hj));
  cr = createCanvas({ log, historyDir: RH, renderDir: STUB }); await sleep(100);
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: ids.RB, page: 1, ts: Date.now() - 12 * 3600000 - 60000 } }, 100); i = info(w);
  ok(i.idle && i.idle.historyCount === 3, 'both positions older than 12 h and newest > 15 min -> Home', i);
  await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); i = info(w); // RC, bump, RB p1, p2
  ok(i.title === 'RB' && i.page === 1, 'setup: RB page 2', i);
  w.close(); await sleep(20);
  await call(cr, 'canvas_card', card('RD')); // pushed while away
  w = new FakeWs(); cr.attach(w); await msg(w, { type: 'hello', resume: { id: ids.RB, page: 1, ts: Date.now() } }, 100); i = info(w);
  ok(i.title === 'RD' && i.ctx.isNew && i.ctx.newCount === 1, 'NEW unseen push beats resume (round-2 NEW cue)', i);
  await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); await g(w, 'scroll_down'); i = info(w);
  // foreground: unhide, keep card+page
  const here = info(w);
  await g(w, 'click'); ok(info(w).hidden === true, 'hidden before foreground');
  await msg(w, { type: 'foreground', why: 'timer' }, 80); i = info(w);
  ok(!i.hidden && i.title === here.title && i.page === here.page, 'foreground: unhides and keeps the same card+page', { i, here });
  // foreground after a push that arrived while reading (toast): NEW wins; an input-triggered repaint does not move
  await g(w, 'scroll_up'); const before = info(w);
  await call(cr, 'canvas_card', card('RE')); await sleep(60);
  ok(info(w).title === before.title, 'push while reading: toast only', info(w));
  await msg(w, { type: 'foreground', why: 'input' }, 80);
  ok(info(w).title === before.title, 'foreground why=input: no jump (the gesture acts next)', info(w));
  await msg(w, { type: 'foreground', why: 'timer' }, 80); i = info(w);
  ok(i.title === 'RE' && !i.hidden && i.ctx.isNew, 'foreground after a push since the last gesture: NEW push shown', i);
  // display sleep (client sends background on an unpaired FOREGROUND_EXIT): unhide in place; the first tap after it never hides
  await g(w, 'scroll_down'); await g(w, 'scroll_down'); const spot = info(w);
  await g(w, 'click'); ok(info(w).hidden === true, 'hidden before display sleep');
  await msg(w, { type: 'background' }, 80); i = info(w);
  ok(!i.hidden && i.title === spot.title && i.page === spot.page, 'background (display off): unhidden on the same card+page, ready for wake', { i, spot });
  await g(w, 'click'); i = info(w);
  ok(!i.hidden && i.title === spot.title, 'first tap after display sleep only wakes (does not hide)', i);
  await g(w, 'click'); ok(info(w).hidden === true, 'the next tap hides as usual');
  await msg(w, { type: 'background' }, 80); await g(w, 'scroll_down'); i = info(w);
  ok(!i.hidden && i.title === spot.title && i.page === spot.page, 'swipe after sleep: no extra move needed (already shown), state intact', i);
  w.close(); await sleep(20); cr.close();
}

// ---- persistence: image downscale, restart, seen flags ----
const napi = await import('@napi-rs/canvas');
const big = napi.createCanvas(2400, 1200); const gx = big.getContext('2d');
gx.fillStyle = '#000'; gx.fillRect(0, 0, 2400, 1200); gx.fillStyle = '#fff'; gx.beginPath(); gx.arc(1200, 600, 500, 0, 7); gx.fill();
const png = await big.encode('png');
r = await call(c, 'canvas_image', { source: `data:image/png;base64,${png.toString('base64')}`, title: 'Big', header: 'Look here', mode: 'edge' });
ok(r.ok && r.queued, 'image push (edge mode, header) queued', r);
r = await call(c, 'canvas_card', { title: 'L', header: 'x'.repeat(30) });
ok(r.ok === false || r.ok === true, 'long header accepted/truncated');
const files = readdirSync(HIST);
const imgFile = files.find((f) => f.endsWith('.img'));
ok(imgFile && statSync(join(HIST, imgFile)).size < png.length * 2, 'image stored', files);
const stored = await napi.loadImage(readFileSync(join(HIST, imgFile)));
ok(stored.width <= 1152 && stored.height <= 576, 'stored image downscaled <= 1152x576', [stored.width, stored.height]);
ok((statSync(HIST).mode & 0o777) === 0o700, 'history dir is 0700', (statSync(HIST).mode & 0o777).toString(8));
ok((statSync(join(HIST, 'history.json')).mode & 0o777) === 0o600, 'history.json is 0600');
const meta = JSON.parse(readFileSync(join(HIST, 'history.json'), 'utf8'));
const L = meta.items.find((x) => x.title === 'L');
ok(L && L.header.length <= 24 && L.source === 'Claude' && L.seen === false, 'header capped at 24, source/seen persisted', L);
c.close();

c = createCanvas({ log, historyDir: HIST, renderDir: STUB }); await sleep(100);
st = await call(c, 'canvas_state', {});
ok(st.history_count === 3 && st.unseen_count === 2, 'restart: history and seen flags restored', st);
const ws4 = new FakeWs(); c.attach(ws4); await msg(ws4, { type: 'hello' }, 150);
i = info(ws4); ok(i.title === 'L' && i.ctx.isNew && i.ctx.newIndex === 1 && i.ctx.newCount === 2, 'restart: connect shows NEW 1/2', i);
await g(ws4, 'scroll_down'); await g(ws4, 'scroll_down'); i = info(ws4);
ok(i.title === 'Big' && i.ctx.newIndex === 2, 'walk to restored image item', i);
ws4.close(); c.close();

// ---- expiry (7 days) and the 24 h unseen window ----
const m2 = JSON.parse(readFileSync(join(HIST, 'history.json'), 'utf8'));
const DAY = 86400000;
m2.items.find((x) => x.title === 'K').ts = Date.now() - 8 * DAY; // expired
Object.assign(m2.items.find((x) => x.title === 'Big'), { ts: Date.now() - 2 * DAY, seen: false }); // unseen but older than 24 h
m2.items.find((x) => x.title === 'L').ts = Date.now() - 1 * DAY - 1000; m2.items.find((x) => x.title === 'L').seen = true;
writeFileSync(join(HIST, 'history.json'), JSON.stringify(m2));
{ const pj = JSON.parse(readFileSync(join(HIST, 'position.json'), 'utf8')); ok(pj.id && Number.isFinite(pj.ts) && !('title' in pj), 'position.json: id/page/ts only', pj);
  pj.ts = Date.now() - 13 * 3600000; writeFileSync(join(HIST, 'position.json'), JSON.stringify(pj)); } // older than RESUME_MS
c = createCanvas({ log, historyDir: HIST, renderDir: STUB }); await sleep(100);
st = await call(c, 'canvas_state', {});
ok(st.history_count === 2, 'expiry: >7 d item dropped at load', st);
const ws5 = new FakeWs(); c.attach(ws5); await msg(ws5, { type: 'hello' }, 100);
i = info(ws5); ok(i.idle && i.idle.historyCount === 2 && i.idle.unseenCount === 1 && i.idle.newestTitle === 'L', 'connect: unseen > 24 h and newest > 15 min -> Home', i);
await g(ws5, 'scroll_down'); i = info(ws5); ok(i.title === 'L', 'Home: swipe down opens the newest', i);
ws5.close();
await call(c, 'canvas_clear', {});
ok(readdirSync(HIST).filter((f) => f.endsWith('.img')).length === 0, 'clear removes stored images', readdirSync(HIST));

// ---- public MCP: source detection, stale mcp-session-id, stateless ----
const srv = http.createServer((req, res) => c.handleHttp(req, res, new URL(req.url, 'http://127.0.0.1')));
await new Promise((res) => srv.listen(0, '127.0.0.1', res));
const port = srv.address().port;
async function post(body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/c/${SECRET}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, sid: res.headers.get('mcp-session-id'), j: await res.json().catch(() => null) };
}
let p = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'mcp-session-id': 'stale-session-from-before-restart', 'x-forwarded-for': '1.2.3.4' });
ok(p.status === 200 && p.j?.result?.tools?.length === 13 && !p.sid, 'stale mcp-session-id: tools/list still 200 (stateless)', { status: p.status });
const toolCard = p.j.result.tools.find((t) => t.name === 'canvas_card');
ok(toolCard.inputSchema.properties.header?.maxLength === 24 && /NEW/.test(toolCard.description), 'tools/list: header + new description', toolCard.description.slice(0, 80));
ok(p.j.result.tools.find((t) => t.name === 'canvas_image').inputSchema.properties.mode.enum.includes('edge'), 'image mode includes edge');
p = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canvas_card', arguments: { title: 'via funnel' } } }, { 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'example.ts.net', 'mcp-session-id': 'stale' });
const res2 = JSON.parse(p.j.result.content[0].text);
ok(p.status === 200 && res2.ok && res2.queued === true, 'tools/call via public path ok + queued', res2);
p = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'canvas_card', arguments: { title: 'via stdio' } } }, { 'x-canvas-source': 'claude-code' });
p = await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'canvas_card', arguments: { title: 'plain local' } } });
p = await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'canvas_card', arguments: { title: 'spoof' } } }, { 'x-canvas-source': 'claude-code', 'x-forwarded-for': '9.9.9.9' });
const m3 = JSON.parse(readFileSync(join(HIST, 'history.json'), 'utf8'));
const src = Object.fromEntries(m3.items.map((x) => [x.title, x.source]));
ok(src['via funnel'] === 'claude.ai' && src['via stdio'] === 'Claude Code' && src['plain local'] === 'Claude' && src.spoof === 'claude.ai', 'source detection', src);
p = await post({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'canvas_state', arguments: {} } });
const s6 = JSON.parse(p.j.result.content[0].text);
ok('unseen_count' in s6 && 'last_push_seen' in s6 && 'history_count' in s6, 'canvas_state fields over MCP', s6);
p = await post({ jsonrpc: '2.0', id: 7, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 't', version: '1' } } }, { 'mcp-session-id': 'stale' });
ok(p.status === 200 && p.j.result.protocolVersion === '2025-11-25' && !p.sid, 'initialize ok, no session id issued');
await new Promise((res) => srv.close(res));
c.close();

// ======================= Part 2: real renderers smoke =======================
const SAMPLE = [
  ['canvas_card', { title: 'Card title', body: 'Line one.\n' + 'A long paragraph that wraps over several lines. '.repeat(25), footer: 'foot' }],
  ['canvas_list', { title: 'To do', items: Array.from({ length: 14 }, (_, k) => ({ text: `Item ${k}`, checked: k % 2 === 0 })) }],
  ['canvas_number', { value: '72', label: 'Temp', unit: '°F', delta: '+3', trend: 'up', spark: [1, 3, 2, 5, 4] }],
  ['canvas_status', { state: 'ok', title: 'Deploy', detail: 'All green', steps: [{ text: 'build', state: 'done' }, { text: 'ship', state: 'active' }] }],
  ['canvas_chart', { title: 'Trend', chart: 'bar', series: [{ values: [3, 5, 2, 8, 6], labels: ['a', 'b', 'c', 'd', 'e'] }] }],
  ['canvas_image', { source: `data:image/png;base64,${png.toString('base64')}`, title: 'Circle', mode: 'photo', header: 'Look' }],
  ['canvas_image', { source: `data:image/png;base64,${png.toString('base64')}`, mode: 'edge' }],
  ['canvas_deck', { title: 'Brief', header: 'Morning', pages: [{ kind: 'card', title: 'P1', body: 'x' }, { kind: 'number', value: '5', header: 'Count' }] }],
];
const dirs = [['render', join(HERE, '..', 'render')], ['render-next', join(HERE, '..', 'render-next')]].filter(([, d]) => existsSync(join(d, 'index.mjs')));
for (const [name, dir] of dirs) {
  const H2 = join(TMP, `hist-${name}`);
  const before = logs.length;
  const c2 = createCanvas({ log, historyDir: H2, renderDir: dir }); await sleep(300);
  for (const [tool, args] of SAMPLE) { const rr = await call(c2, tool, args); ok(rr.ok, `${name}: push ${tool}`, rr); }
  const w = new FakeWs(); c2.attach(w); await msg(w, { type: 'hello', build: 'canvas-0.2.0' }, 600);
  const seq = ['scroll_down', 'scroll_down', 'scroll_down', 'scroll_up', 'scroll_up', 'long_press', 'long_press_release', 'click', 'click',
    ...Array(30).fill('scroll_down'), 'menu:4', 'scroll_up', 'menu:2', 'menu:5', 'double_click', 'double_click', 'menu:3', 'menu:1'];
  for (const s of seq) { const [gg, it] = s.split(':'); await g(w, gg, it ? { item: Number(it) } : {}, 250); }
  await call(c2, 'canvas_card', { title: 'late push', body: 'pulse' }); await sleep(400);
  await call(c2, 'canvas_clear', {}); await sleep(300);
  const views = w.out.filter((m) => m.type === 'canvas_view').map((m) => m.view);
  const fbViews = views.filter((v) => /:fb$/.test(v.key)).length;
  ok(views.length > 20 && views.every((v) => Array.isArray(v.menu) && v.menu.length === 6), `${name}: ${views.length} views, all with menu`);
  const errs = logs.slice(before).filter((l) => /invalid view|threw|failed/.test(l));
  ok(errs.length === 0, `${name}: no renderer errors/fallbacks in logs`, errs.slice(0, 5));
  ok(fbViews === 0, `${name}: no fallback views used`, fbViews);
  const exits = w.out.filter((m) => m.type === 'canvas_exit').length;
  ok(exits === 1, `${name}: exactly one canvas_exit in sequence`, exits);
  c2.close();
}

// fallback renderer (no renderer dir)
{
  const c3 = createCanvas({ log: quiet, historyDir: join(TMP, 'hist-fb'), renderDir: join(TMP, 'none') }); await sleep(100);
  await call(c3, 'canvas_card', { title: 'fb', body: 'long '.repeat(400) });
  const w = new FakeWs(); c3.attach(w); await msg(w, { type: 'hello' }, 100);
  let v = lastView(w); ok(/NEW/.test(v.texts[0].text) && /1\/\d+ (▼|»)/.test(v.texts[0].text), 'fallback: NEW cue + page counter', v.texts[0].text.split('\n').pop());
  await g(w, 'menu', { item: 4 }); v = lastView(w); ok(/Gestures/.test(v.texts[0].text), 'fallback renderHelp');
  await call(c3, 'canvas_clear', {}); await sleep(50); v = lastView(w); ok(/Nothing here yet/.test(v.texts[0].text), 'fallback renderIdle empty state');
  c3.close();
}

rmSync(TMP, { recursive: true, force: true });
console.log(`renderers smoke-tested: ${dirs.map((d) => d[0]).join(', ') || 'none'} + fallback`);
console.log(`${results.length - failed}/${results.length} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
