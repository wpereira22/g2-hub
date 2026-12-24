// Dashboard on the G2 hub: the one glasses app in daily use. The phone package (apps/dashboard) only draws what it is
// sent; every screen is a method of the Session class below, drawn here and pushed over the hub's /glasses WebSocket
// (?app=dashboard), authenticated with the app's own paired token (never BRIDGE_TOKEN).
//
// THIS IS A REDUCED VERSION of the module the project runs. The original holds about fifteen screens (calendar, home
// control, messages, music, agent sessions, a run tracker and more) that are tied to one person's accounts and house,
// so they are not published. What is here: the shell (pairing, tokens, the screen list, firmware lists, the top line,
// drawing with change detection, hold-to-talk plumbing), the Tabs screen with auto-scroll and follow-along exactly as
// it runs, a small Notes screen that shows text pushed with POST /show, and a Run screen for ../vitals.mjs (new here, off
// unless menu.json lists it). The Tabs methods, the list drawing, the
// renderer and the pairing code are the original code; the Notes screen, the gesture router and attach() were cut
// down for this version. See the README for what has and has not been run.
//
// hub -> app  {type:'dash_view', key, text, menu, raw?:{texts,images,list}}  {type:'dash_exit'}  {type:'remote_ptt', state}
// app -> hub  {type:'hello', app:'dashboard', build, caps, cid}  {type:'gesture', gesture:'click'|'scroll_up'|'scroll_down'|'double', index?}
//             {type:'ptt', state} + binary PCM (16 kHz, 16-bit mono)  {type:'list_sel', index}  {type:'menu', itemID}  {type:'ping'}  {type:'log', msg}
import { execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { clean, fit, spread, width, wrap } from '../textfit.mjs';
import { createTabSearch, cleanQuery } from '../tabs/index.mjs';
import { buildScroll, topAt, blockAt, BODY_LINES as TAB_LINES } from './tabs-layout.mjs'; // the Guitar Tabs app's own layout engine (generated from its source)
import { canFollow, createFollower } from './tabs-follow.mjs';
import { BUILTIN as TAB_BUILTIN } from './tabs-songs.mjs';
import { createVitals, ago } from '../vitals.mjs';

const TAILSCALE_BIN = process.env.TAILSCALE_BIN || '/usr/local/bin/tailscale';
const CFG_DIR = process.env.DASH_CFG_DIR || join(homedir(), '.config/g2-dashboard');
const APP_TOKENS_FILE = join(CFG_DIR, 'app-tokens.json');
const W = 560;           // full-width text px (container 576 minus padding, with spare)
const LINES = 10;        // 10 x 27 px
const SAMPLE_RATE = 16000;
const MAX_PCM_BYTES = SAMPLE_RATE * 2 * 120;
const MIN_PCM_BYTES = SAMPLE_RATE * 2 * 0.3;
const LIST_MAX = Number(process.env.DASH_LIST_MAX || 20); // items a firmware list holds
const MAX_NOTES = 12;
const NAMES = { tabs: 'Tabs', notes: 'Notes', run: 'Run' };
const DEFAULT_MENU = ['tabs', 'notes']; // Run has to be asked for: listing it also turns on /vitals
// The menu is a setting: list the screens in ~/.config/g2-dashboard/menu.json as {"list": ["tabs", "notes"]} (read again
// within 5 seconds, no restart). The first one listed is what opens. "tabs": {"follow": false} turns follow-along off.
const MENU_FILE = process.env.DASH_MENU_FILE || join(CFG_DIR, 'menu.json');
const MENU_SCREENS = Object.keys(NAMES);
let menuCache = { at: 0, list: null };
function menuList() {
  if (menuCache.list && Date.now() - menuCache.at < 5000) return menuCache.list;
  let list = null;
  try { const j = JSON.parse(readFileSync(MENU_FILE, 'utf8')); if (Array.isArray(j?.list)) list = j.list; } catch {}
  list = [...new Set((list || DEFAULT_MENU).map((x) => String(x).trim().toLowerCase()).filter((x) => MENU_SCREENS.includes(x)))];
  if (!list.length) list = [...DEFAULT_MENU];
  menuCache = { at: Date.now(), list };
  return list;
}
const runInMiles = () => { try { return JSON.parse(readFileSync(MENU_FILE, 'utf8'))?.run?.units !== 'km'; } catch { return true; } };
const ASK_GUARD_MS = 1000; // a tap in the first second was meant for the screen that was there before the question
const clock = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const MENU = [{ id: 1, name: 'Refresh' }];

const tooLittle = (t) => (String(t || '').match(/[\p{L}\p{N}]/gu) || []).length < 4;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
function trim(lines) { const out = lines.slice(0, LINES).map((l) => fit(l ?? '', W)); while (out.length && !out[out.length - 1].trim()) out.pop(); return out.join('\n') || ' '; }

// ---------- tokens ----------
function ensureDir() { mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 }); try { chmodSync(CFG_DIR, 0o700); } catch {} }
function writeSecret(file, content) { ensureDir(); const tmp = `${file}.tmp`; writeFileSync(tmp, content, { mode: 0o600 }); renameSync(tmp, file); chmodSync(file, 0o600); }
function appTokens() { try { return JSON.parse(readFileSync(APP_TOKENS_FILE, 'utf8')).tokens || []; } catch { return []; } }

// ---------- rate limits ----------
function limiter(rules) { // rules: [[count, windowMs], ...]
  let hits = [];
  return () => {
    const now = Date.now(), max = Math.max(...rules.map((r) => r[1]));
    hits = hits.filter((t) => now - t < max);
    for (const [n, ms] of rules) if (hits.filter((t) => now - t < ms).length >= n) return true;
    hits.push(now); return false;
  };
}


export function createDashboard({ transcribe, showCode = () => false, log = console.log, tabsFetchPage }) {
  const sessions = new Set();
  // ---------- shared state (pushed content applies to every connected dashboard) ----------
  const st = { notes: [] }; // [{title, lines, at}], newest first: text pushed with POST /show
  function renderAll() { for (const s of sessions) s.render(); }
  // The watchdog reads this to leave a slow hub alone while glasses are connected. No content is in the file.
  const PRESENCE_FILE = process.env.DASH_PRESENCE_FILE || join(CFG_DIR, 'presence.json');
  const presence = () => { try { writeSecret(PRESENCE_FILE, JSON.stringify({ connected: sessions.size > 0, at: new Date().toISOString() })); } catch {} };

  // ---------- Run: what a phone posts to /vitals ----------
  const vitals = createVitals({ tokensFile: join(CFG_DIR, 'vitals-phones.json'), writeSecret, log, glasses: () => sessions.size,
    showing: () => [...sessions].some((s) => s.panel() === 'run'), changed: () => { for (const s of sessions) s.vitalsChanged(); } });
  // Ages and the running clock move between posts, and a question on the glasses runs out: look again every 5 seconds.
  let runTick = null;
  const runTicking = () => {
    if (sessions.size && !runTick) { runTick = setInterval(() => { for (const s of sessions) s.vitalsChanged(); }, 5000); runTick.unref?.(); }
    if (!sessions.size && runTick) { clearInterval(runTick); runTick = null; }
  };

  // ---------- Tabs: Guitar Tabs as a Dashboard screen ----------
  // This is the same library, layout engine and song search, drawn by the hub
  // like every other Dashboard screen, so nothing new is installed on the phone.
  // Auto-scroll: the tab is one long sheet and the hub moves it up one line at a time on a clock set by the tab's
  // tempo and the speed set for that song (a tab system rests at the top while it is played, then the next comes up).
  // That is how the Guitar Tabs app itself scrolls; these glasses have no way to slide text by pixels on their own
  // (the firmware's smooth scroll only follows a finger), so one line per step is as fine as auto-scroll gets.
  // Songs found by voice and the speed set for each song are kept on the hub (TABS_FILE): 40 songs at most.
  const TABS_FILE = process.env.DASH_TABS_FILE || join(CFG_DIR, 'tabs-songs.json');
  // Follow: a song with lyrics has no clock at all. Tap opens the glasses' microphone and the sheet waits for
  // the wearer to sing; whisper writes down the last few seconds, tabs-follow.mjs finds the words in the lyrics, and the sheet moves
  // to that line (or to the next, once a line is sung). What is sung stays on the hub, in memory, for a few seconds.
  // Tabs without lyrics keep the timed scroll. menu.json "tabs": {"follow": false} gives it back to every song.
  const FOLLOW = { everyMs: Number(process.env.DASH_FOLLOW_EVERY_MS || 700), maxS: 10, maxErrors: 5, openMs: 6000, quietMs: 8000, idleMs: Number(process.env.DASH_FOLLOW_IDLE_MS || 6 * 60000) };
  const tabsFollowOn = () => { try { return JSON.parse(readFileSync(MENU_FILE, 'utf8'))?.tabs?.follow !== false; } catch { return true; } };
  const TAB_SPEED = { min: 0.25, max: 3, step: 0.05 };
  const tabSearch = createTabSearch(tabsFetchPage ? { fetchPage: tabsFetchPage } : {});
  const tabStore = () => { let j = {}; try { j = JSON.parse(readFileSync(TABS_FILE, 'utf8')) || {}; } catch {}
    return { songs: (Array.isArray(j.songs) ? j.songs : []).filter((x) => x && typeof x.id === 'string' && typeof x.text === 'string' && typeof x.title === 'string'), speeds: j.speeds && typeof j.speeds === 'object' ? j.speeds : {} }; };
  const tabWrite = (st) => { if (process.env.HW_DRY_RUN === '1' && !process.env.DASH_TABS_FILE) return; try { writeSecret(TABS_FILE, JSON.stringify(st)); } catch (e) { log(`dashboard: tabs save ${e.message}`); } }; // a staging hub never writes the live file
  const tabUser = () => tabStore().songs;
  const tabSongs = () => [...tabUser(), ...TAB_BUILTIN];
  function tabSave(song) { const st = tabStore(); st.songs = [song, ...st.songs.filter((x) => x.id !== song.id)].slice(0, 40); tabWrite(st); }
  function tabSetSpeed(id, v) { const st = tabStore(); if (Math.abs(v - 1) < 0.001) delete st.speeds[id]; else st.speeds[id] = v; tabWrite(st); }
  const tabScrolls = new Map();
  function tabScroll(song) { const k = `${song.id}:${song.text.length}`; if (!tabScrolls.has(k)) { tabScrolls.set(k, buildScroll(song)); if (tabScrolls.size > 30) tabScrolls.delete(tabScrolls.keys().next().value); } return tabScrolls.get(k); }

  // ---------- one glasses connection ----------
  const LIST_TW = 552; // a list screen's title width (header with dots)
  class Session {
    constructor(ws, dry) {
      this.ws = ws; this.dry = dry; this.pi = 0; this.level = 0; this.sel = 0; this.lastKey = ''; this.status = null; this.flashMsg = null;
      this.talking = false; this.chunks = []; this.bytes = 0; this.raw = false; this.lists = false; this.notePage = 0;
    }
    /** The screens this session shows, in menu order. */
    pl() { return menuList(); }
    panel() { const l = this.pl(); return l[Math.min(this.pi, l.length - 1)]; }
    send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }

    flash(text, ms = 5000) { this.flashMsg = { text, until: Date.now() + ms }; clearTimeout(this.ft); this.ft = setTimeout(() => this.render(), ms + 50); this.render(); }
    topLine(base, px = W) {
      const now = Date.now();
      if (this.status) return fit(`● ${this.status.text}`, px);
      if (this.flashMsg && now < this.flashMsg.until) return fit(`▶ ${this.flashMsg.text}`, px);
      return fit(base, px);
    }
    dots() { return this.pl().map((_, k) => (k === this.pi ? '●' : '·')).join('  '); }
    /** Header: "Name ... ● ·" on a screen's cover, "‹ Name ... right" inside it. */
    header(right = '', name = NAMES[this.panel()], px = W) {
      if (this.level === 0) { const dots = this.dots(), room = px - width(dots) - 30; return this.topLine(spread(fit([name, right].filter(Boolean).join('  ·  '), room), dots, px)); }
      const left = `‹ ${name}`, room = W - 14 - width(left) - 30;
      if (!right || room < 70) return this.topLine(fit(left, W - 14));
      return this.topLine(spread(left, fit(right, room), W - 14));
    }
    fwList({ id, title, rows: all, foot = '', top = [], card = null, sel = null, pick = null, hover = null, images = null, rect = null }) {
      // The firmware holds 20 rows: a longer list shows 18 at a time with "◂ Earlier" / "More ▸" rows.
      const per = LIST_MAX - 2, pages = all.length > LIST_MAX ? Math.ceil(all.length / per) : 1;
      if (this.flPageId !== id) { this.flPageId = id; this.flPage = 0; }
      const pg = Math.min(this.flPage || 0, pages - 1), off = pages > 1 ? pg * per : 0;
      const rows = pages > 1 ? [...(pg ? [{ key: '__prev', left: `Earlier  (${off} above)` }] : []), ...all.slice(off, off + per), ...(pg < pages - 1 ? [{ key: '__next', left: `More  (${all.length - off - per} below)` }] : [])] : all;
      const map = (i) => (pages > 1 ? (pg ? i - 1 : i) + off : i), nav = (i) => rows[i]?.key === '__prev' ? -1 : rows[i]?.key === '__next' ? 1 : 0;
      const pick0 = pick, hover0 = hover;
      pick = pick0 && ((i) => { const d = nav(i); if (d) { this.flPage = pg + d; this.fl = null; return this.render(); } return pick0(map(i)); });
      hover = hover0 && ((i) => { if (!nav(i)) hover0(map(i)); });
      if (pages > 1) title = `${title}`;
      const keys = rows.map((r, i) => `${r.key ?? `${i}:${r.left}`}${r.sig ? `\u0002${r.sig}` : ''}`).join('\u0001'); // 0.9.8: sig = row content that should refresh it
      const f = this.fl;
      const idle = Date.now() - (this.lastInput || 0), sigWait = rows.some((r) => r.sig) ? (this.peek ? 0 : 1500) : 45000; // 1.1.1: rows with a sig refresh at once on a preview (nothing focused), after a 1.5 s pause when focused (a rebuild moves the highlight)
      const fresh = !f || f.id !== id || f.keys !== keys && (idle > sigWait || f.n !== rows.length || f.order !== rows.map((r) => r.key ?? '').join('|'));
      if (!fresh && f.keys !== keys && sigWait < 45000) { clearTimeout(this.flT); this.flT = setTimeout(() => this.render(), Math.max(0, sigWait - idle) + 150); }
      if (fresh) {
        this.fl = { id, keys, n: rows.length, order: rows.map((r) => r.key ?? '').join('|'), hl: 0, items: rows.slice(0, LIST_MAX).map((r) => this.listItem(r)) };
        if (sel) sel(map(0) < 0 ? 0 : (nav(0) ? map(1) : map(0)));
      } else if (f.keys !== keys && !rows.some((r) => r.sig)) f.keys = keys; // same rows, newer text: keep what is on the glasses (rows with a sig refresh after a pause)
      this.fl.pick = pick; this.fl.hover = hover; this.fl.rows = rows;
      return { list: { title, items: this.fl.items, foot, top, card: card ? card(this.fl.hl) : null, images, rect } };
    }
    /** A firmware list row holds 63 bytes, so no right-aligned column: "left  ·  right", cut to fit. */
    listItem(r) {
      const right = String(r.right ?? '').trim(), tail = right ? `  ·  ${right}` : '';
      let left = String(r.left ?? '').replace(/\s+/g, ' ').trim();
      const room = 63 - Buffer.byteLength(tail);
      if (Buffer.byteLength(left) > room) { while (Buffer.byteLength(left + '…') > room && left.length) left = left.slice(0, -1); left = left.trimEnd() + '…'; }
      return left + tail;
    }
    listView(head, rows, legend) {
      if (!this.lists) return this.listViewText(head, rows, legend);
      return this.fwList({ id: `lv:${this.panel()}:${this.level}:${this.sub2 || ''}:${this.tv?.id || ''}`, title: head || this.header('', undefined, LIST_TW), rows, foot: legend || '',
        sel: (i) => { this.sel = i; }, hover: (i) => { this.sel = i; }, pick: (i) => { this.sel = i; return this.onGesture('click'); } });
    }
    listViewText(head, rows, legend) {
      const per = 6, page = Math.floor(this.sel / per), pages = Math.max(1, Math.ceil(rows.length / per));
      const shown = rows.slice(page * per, page * per + per).map((r, k) => {
        const mark = page * per + k === this.sel ? '▶ ' : '    ';
        const left = `${mark}${r.left}`;
        return r.right ? spread(fit(left, W - 14 - width(r.right) - 24), r.right, W - 14) : fit(left, W - 14);
      });
      while (shown.length < per) shown.push('');
      const right = pages > 1 ? `page ${page + 1} of ${pages}` : '';
      return { text: trim([head || this.header(right), '', ...shown, head && right ? spread(fit(legend || '', W - 60), right, W - 14) : fit(legend || '', W)]) };
    }

    // ---- Tabs ----
    tabsBps() { const t = this.tb; return (t.sc.meta.bpm * (t.speed || 1)) / 60; }
    /** Where the clock is now, in beats (the wall clock decides, so a late timer catches up instead of drifting). */
    tabsSync() { const t = this.tb; if (t?.playing && !t.count && t.sc) t.beat = Math.min(t.sc.total, t.beat0 + ((Date.now() - t.t0) / 1000) * this.tabsBps()); }
    tabsStop() { const t = this.tb; if (!t) return; this.tabsFollowEnd(); this.tabsSync(); clearInterval(t.tick); t.tick = null; t.playing = false; t.count = 0; }
    tabsOpen(song) {
      this.tabsStop();
      const sp = Number(tabStore().speeds[song.id]);
      this.tb = { song, sc: tabScroll(song), beat: 0, playing: false, ended: false, results: null, lyrics: canFollow(tabScroll(song)), speed: sp >= TAB_SPEED.min && sp <= TAB_SPEED.max ? sp : 1 };
      this.level = 2; this.render();
    }
    tabsPlay() {
      const t = this.tb; if (!t?.sc || t.playing) return;
      if (t.ended) { t.beat = 0; t.ended = false; }
      t.playing = true;
      const now = Date.now();
      t.count = t.beat === 0 ? now + (1000 / this.tabsBps()) * t.sc.meta.beatsPerBar : 0; // from the top: one bar to get the hands ready
      t.t0 = t.count || now; t.beat0 = t.beat; t.seen = '';
      t.tick = setInterval(() => this.tabsTick(), 100);
      this.render();
    }
    /** Ten times a second: has the sheet moved up a line (or the count-in moved on)? Only then is a frame sent. */
    tabsTick() {
      const t = this.tb; if (!t?.playing) return;
      const now = Date.now();
      if (t.count && now >= t.count) t.count = 0;
      if (!t.count) {
        t.beat = t.beat0 + ((now - t.t0) / 1000) * this.tabsBps();
        if (t.beat >= t.sc.total) { t.beat = t.sc.total; t.ended = true; clearInterval(t.tick); t.tick = null; t.playing = false; return this.render(); }
      }
      const key = t.count ? `c${Math.ceil((t.count - now) / (1000 / this.tabsBps()))}` : `t${Math.floor(topAt(t.sc, t.beat) + 1e-6)}|${t.speedNote > now ? 1 : 0}`;
      if (key !== t.seen) { t.seen = key; this.render(); }
    }
    tabsSpeed(delta) {
      const t = this.tb; this.tabsSync();
      t.speed = Math.min(TAB_SPEED.max, Math.max(TAB_SPEED.min, Math.round(((t.speed || 1) + delta) / TAB_SPEED.step) * TAB_SPEED.step));
      if (t.playing && !t.count) { t.t0 = Date.now(); t.beat0 = t.beat; }
      tabSetSpeed(t.song.id, t.speed); t.speedNote = Date.now() + 2500; t.seen = ''; // the top line shows the new speed for a moment
      this.render();
    }
    /** Follow the singing: open the microphone, then move only when the sung words are found in the lyrics. */
    tabsFollow() {
      const t = this.tb; if (!t?.sc || t.follow || t.playing || this.talking) return;
      t.ended = false;
      const now = Date.now(), f = t.follow = { m: createFollower(t.sc), pcm: [], bytes: 0, total: 0, marks: [], busy: false, open: false, asked: now, audioAt: now, hitAt: now, tries: 1, last: -1, moves: 0, at: now };
      if (t.beat > 0) f.m.setBlock(blockAt(t.sc, t.beat)); // from where the sheet is
      f.base = f.m.pos;
      this.send({ type: 'remote_ptt', state: 'start' }); // the phone opens the glasses' microphone and answers with its usual ptt start
      f.tick = setInterval(() => void this.tabsHear(f), FOLLOW.everyMs);
      this.render();
    }
    /** Stop following and close the microphone. */
    tabsFollowEnd(why = '') {
      const t = this.tb, f = t?.follow; if (!f) return false;
      t.follow = null; clearInterval(f.tick); f.pcm = [];
      if (!f.open) this.pttStray = Date.now() + 8000; // the phone may still answer the request: that is not a hold of the ring
      this.send({ type: 'remote_ptt', state: 'stop' });
      log(`dashboard: tabs follow off after ${Math.round((Date.now() - f.at) / 1000)} s, ${f.moves} moves${why ? ` (${why})` : ''}`);
      return true;
    }
    tabsAudio(b) {
      const f = this.tb.follow; f.audioAt = Date.now(); f.pcm.push(b); f.bytes += b.length; f.total += b.length;
      const max = SAMPLE_RATE * 2 * 20; // never more than 20 s, whatever whisper is doing
      while (f.bytes > max && f.pcm.length > 1) { f.bytes -= f.pcm[0].length; f.pcm.shift(); }
    }
    /** Keep the stretch of sound short: cut where a transcript ended on a match if there is such a place, else a few seconds back. */
    tabsTrim(f) {
      const sec = SAMPLE_RATE * 2; if (f.bytes <= FOLLOW.maxS * sec) return;
      const start = f.total - f.bytes, lo = f.total - 7 * sec, hi = f.total - 2 * sec;
      const mark = f.marks.find((m) => m.exact && m.at >= lo && m.at <= hi), at = mark ? mark.at : f.total - 5 * sec;
      const before = mark || f.marks.filter((m) => m.at <= at).at(-1);
      const all = Buffer.concat(f.pcm), cut = Math.max(0, at - start) & ~1;
      f.pcm = [all.subarray(cut)]; f.bytes = f.pcm[0].length; f.marks = f.marks.filter((m) => m.at > at);
      f.m.cut(before ? before.pos : f.base); f.base = before ? before.pos : f.base;
    }
    /** Once a tick: write down what was heard and look for it in the lyrics. */
    async tabsHear(f) {
      const t = this.tb, now = Date.now(); if (t?.follow !== f || f.busy) return;
      const say = (why, text) => { this.tabsFollowEnd(why); this.flash(text, 6000); };
      if (!f.open) { if (now - f.asked > FOLLOW.openMs) say('no microphone', 'The phone did not open the microphone. Tap to try again.'); return; }
      if (now - f.audioAt > FOLLOW.quietMs) { // the microphone went dead: open it once more, then say so
        if (f.tries > 1) return say('no sound', 'The microphone stopped. Tap to start again.');
        f.tries++; f.open = false; f.asked = f.audioAt = now; f.reopen = true;
        this.send({ type: 'remote_ptt', state: 'stop' }); this.send({ type: 'remote_ptt', state: 'start' }); return;
      }
      if (now - f.hitAt > FOLLOW.idleMs) return say('no singing', 'No singing for a while, so it stopped listening. Tap to go on.');
      if (f.bytes < MIN_PCM_BYTES || f.total === f.last) return;
      f.busy = true; f.last = f.total;
      try {
        this.tabsTrim(f);
        const at = f.total, hand = f.hand, text = await transcribe(Buffer.concat(f.pcm, f.bytes));
        if (t.follow !== f || f.hand !== hand) return; // stopped, or the sheet was moved by hand meanwhile
        f.errs = 0;
        const r = f.m.hear(text);
        if (r.jump) { f.pcm = []; f.bytes = 0; f.marks = []; f.m.cut(); f.base = f.m.pos; }
        else { f.marks.push({ at, pos: f.m.pos, exact: r.matched }); if (f.marks.length > 60) f.marks.shift(); }
        if (r.moved || r.matched) f.hitAt = Date.now();
        if (r.moved) { f.moves++; f.tries = 1; t.beat = t.sc.blocks[f.m.block].beat; this.render(); }
      } catch (e) {
        if (!f.err) { f.err = true; log(`dashboard: tabs follow transcribe ${e.message}`); }
        f.errs = (f.errs || 0) + 1; // a broken speech server is not "no singing": say what it is, and soon
        if (f.errs >= FOLLOW.maxErrors && t.follow === f) say('speech to text failed', 'Speech to text is not working. Tap to try again.');
      } finally { f.busy = false; }
    }
    /** Paused: step to the start of the next or the previous system / line pair. */
    tabsNudge(delta) {
      const t = this.tb, sc = t.sc, b = sc.blocks, i = blockAt(sc, t.beat);
      t.beat = delta > 0 ? (i + 1 < b.length ? b[i + 1].beat : sc.total) : (t.beat - b[i].beat > Math.min(1, b[i].beats * 0.3) ? b[i].beat : b[Math.max(0, i - 1)].beat);
      t.ended = false;
      if (t.follow) { const f = t.follow; f.m.setBlock(t.beat >= sc.total ? b.length - 1 : blockAt(sc, t.beat)); f.hand = (f.hand || 0) + 1; f.pcm = []; f.bytes = 0; f.marks = []; f.base = f.m.pos; f.hitAt = Date.now(); }
      this.render();
    }
    viewTabs() {
      const t = this.tb || (this.tb = {});
      if (this.level >= 2 && t.results) {
        const rows = t.results.map((r) => ({ left: `${r.title}  -  ${r.artist}`, right: r.type === 'Tabs' ? 'tab' : 'chords' }));
        this.sel = Math.max(0, Math.min(this.sel, rows.length - 1));
        return this.listView(this.topLine(`‹ Tabs › "${fit(t.query || '', 300)}"`, LIST_TW), rows, this.lists ? 'Tap = load  ·  Double tap = back' : '');
      }
      if (this.level >= 2 && t.sc) return this.viewTabPlayer();
      if (this.level >= 2) this.level = 1;
      if (this.level === 0) { // outside: a cover, so the list only ever means "inside"
        const T = (id, x, y, w, h, text, o = {}) => ({ id, x, y, w, h, text: text || ' ', pad: 2, ...o });
        const songs = tabSongs(), now = Date.now(), last = t.song || songs[0];
        const foot = this.status ? `● ${this.status.text}` : this.flashMsg && now < this.flashMsg.until ? `▶ ${this.flashMsg.text}` : 'Tap = open the list  ·  Hold = say a song';
        const lines = [`${songs.length} songs`, '', last ? `${t.song ? 'Last opened' : 'Newest'}:  ${fit(`${last.title}${last.artist ? `  -  ${last.artist}` : ''}`, 380)}` : '', '', 'Hold the ring and say a song name', 'to find its tab.'];
        return { text: [this.header(), ...lines, foot].join('\n'), rawTexts: [T(1, 0, 0, 576, 288, ' ', { capture: true, pad: 0 }), T(2, 14, 2, 552, 34, this.header()), T(4, 40, 60, 500, 180, lines.join('\n')), T(7, 14, 256, 548, 30, fit(foot, 540), { color: 3 })] };
      }
      const rows = tabSongs().map((s) => ({ left: s.title, right: s.artist || '' }));
      this.sel = Math.max(0, Math.min(this.sel, rows.length - 1));
      return this.listView(this.header('', undefined, LIST_TW), rows, this.lists ? 'Tap = open  ·  Hold = say a song  ·  Double tap = back' : '');
    }
    viewTabPlayer() {
      const t = this.tb, sc = t.sc, now = Date.now();
      const T = (id, x, y, w, h, text, o = {}) => ({ id, x, y, w, h, text: text || ' ', pad: 0, ...o });
      const top = !t.playing && t.beat === 0 ? 0 : Math.floor(topAt(sc, t.beat) + 1e-6); // before the first play: the very top (chord charts, notes)
      const blk = sc.blocks[blockAt(sc, t.beat)], section = sc.sections[Math.min(sc.lines.length - 1, blk.start)] || '';
      const name = [section, sc.meta.title].filter(Boolean).join('  -  ');
      const pct = `${Math.round(t.speed * 100)}%`, bpm = `${Math.round(sc.meta.bpm * t.speed)} bpm`, tempo = sc.meta.hasBpm ? (Math.abs(t.speed - 1) < 0.001 ? bpm : `${bpm}  ${pct}`) : pct;
      let head;
      if (t.speedNote > now) head = spread(`SPEED ${pct}${sc.meta.hasBpm ? `   ${bpm}` : ''}`, 'swipe up = faster', 552);
      else if (t.playing && t.count) head = spread(fit(name, 330), `ready  ${Math.max(1, Math.ceil((t.count - now) / (1000 / this.tabsBps())))}`, 552);
      else if (t.playing) head = spread(`▶ ${fit(name, 330)}`, tempo, 552);
      else if (t.follow) head = spread(`● ${fit(name, 330)}`, t.follow.open ? `listening   ${Math.min(100, Math.round((t.beat / sc.total) * 100))}%` : 'opening the mic', 552);
      else if (t.ended) head = spread(`END  ${fit(sc.meta.title, 330)}`, tempo, 552);
      else head = spread(`|| ${fit(name, 300)}`, [`${Math.min(100, Math.round((t.beat / sc.total) * 100))}%`, tempo, sc.meta.capo ? `capo ${sc.meta.capo}` : ''].filter(Boolean).join('   '), 552);
      const foot = this.status ? `● ${this.status.text}` : this.flashMsg && now < this.flashMsg.until ? `▶ ${this.flashMsg.text}`
        : t.follow ? 'Sing: it finds your line  ·  Swipe = move  ·  Tap = stop'
        : t.playing ? 'Tap = stop  ·  Swipe = speed  ·  Double tap = list' : `Tap = ${t.ended ? 'again' : t.lyrics && tabsFollowOn() ? 'follow me' : 'auto-scroll'}  ·  Swipe = scroll  ·  Hold = say a song`;
      const body = sc.lines.slice(top, top + TAB_LINES);
      // the same three areas as the Guitar Tabs app: a top line, 8 lines of the sheet at the full width its layout was measured for, a bottom line
      return { text: [head, ...body, foot].join('\n'), rawTexts: [T(1, 0, 0, 576, 288, ' ', { capture: true }), T(2, 10, 0, 560, 28, head), T(4, 0, 30, 576, 226, body.join('\n') || ' '), T(7, 10, 258, 560, 28, fit(foot, 540), { color: 3 })] };
    }
    async onTabsGesture(g) {
      const t = this.tb || (this.tb = {}), tap = g === 'click', dbl = g === 'double', down = g === 'scroll_down', up = g === 'scroll_up';
      if (this.level >= 2 && t.results) { // what the search found
        if (dbl) { t.results = null; this.level = 1; this.sel = 0; this.fl = null; return this.render(); }
        if (!tap) return this.move(g, t.results.length);
        const r = t.results[this.sel]; if (!r || t.loading) return;
        const have = tabUser().find((x) => x.id === `ug-${r.id}`);
        if (have) return this.tabsOpen(have);
        t.loading = true; this.flash(`Loading ${fit(r.title, 300)}…`, 15000);
        try {
          const j = await tabSearch.getTab(r.url);
          const song = { id: j.id, title: String(j.title).slice(0, 60), artist: String(j.artist || '').slice(0, 40), text: String(j.text).slice(0, 60000) };
          tabSave(song); t.loading = false; this.flashMsg = null; log(`dashboard: tabs loaded a tab (${song.text.length} chars)`);
          return this.tabsOpen(song);
        } catch (e) { t.loading = false; log(`dashboard: tabs load ${e.message}`); return this.flash(`Couldn't load it: ${clean(e.message).slice(0, 50)}`, 6000); }
      }
      if (this.level >= 2 && t.sc) { // the player
        if (dbl) { this.tabsStop(); t.sc = null; this.level = 1; this.fl = null; return this.render(); }
        if (tap && t.follow) { this.tabsFollowEnd('tap'); return this.render(); }
        if (tap && t.lyrics && !t.playing && tabsFollowOn()) return this.tabsFollow(); // a song with lyrics waits for the singing
        if (tap) { if (t.playing) { this.tabsStop(); return this.render(); } return this.tabsPlay(); } // auto-scroll on / off
        if (down || up) return t.playing ? this.tabsSpeed(up ? TAB_SPEED.step : -TAB_SPEED.step) : this.tabsNudge(down ? 1 : -1); // scrolling: speed; stopped: scroll by hand
        return;
      }
      if (dbl) { this.level = 0; this.sel = 0; this.fl = null; return this.render(); } // the library
      const songs = tabSongs();
      if (tap) { const s = songs[this.sel]; if (s) return this.tabsOpen(s); return; }
      return this.move(g, songs.length);
    }

    // ---- Notes: text pushed with POST /show (written for this reduced version, as a second, very small screen) ----
    viewNotes() {
      const n = st.notes[0];
      if (!n) return { text: trim([this.header(), '', 'Nothing has been pushed yet.', '', 'POST /show {"text": "..."} puts a note here.']) };
      const lines = n.lines.flatMap((l) => (l.trim() ? wrap(l, W) : [''])), per = LINES - 3, pages = Math.max(1, Math.ceil(lines.length / per));
      this.notePage = Math.max(0, Math.min(this.notePage, pages - 1));
      const body = lines.slice(this.notePage * per, this.notePage * per + per);
      while (body.length < per) body.push('');
      const foot = this.level ? (pages > 1 ? `page ${this.notePage + 1} of ${pages}  ·  Swipe = page  ·  Double tap = back` : 'Double tap = back') : 'Tap = read';
      return { text: trim([this.header(st.notes.length > 1 ? `${st.notes.length} notes` : '', (this.level && n.title) || undefined), '', ...body, foot]) };
    }
    // ---- Run ----
    /** "Allow this phone?" covers whatever is on the glasses until it is answered or runs out. */
    asking() {
      const a = menuList().includes('run') ? vitals.pending() : null;
      if (a && this.askId !== a.id) { this.askId = a.id; this.askAt = Date.now(); }
      if (!a) this.askId = null;
      return a;
    }
    onAsk(a, g) {
      if (Date.now() - this.askAt < ASK_GUARD_MS || (g !== 'click' && g !== 'double')) return;
      const yes = g === 'click', done = vitals.answer(a.id, yes);
      this.fl = null; this.flash(!done ? 'That did not work. Try again on the phone.' : yes ? 'Phone allowed' : 'Phone refused', 4000);
    }
    /** Draw again only if it can be seen: the Run screen, the question, or the question going away. */
    vitalsChanged() { const was = this.askId, a = this.asking(); if (a || was || this.panel() === 'run') this.render(); }
    viewAsk(a) {
      const T = (id, x, y, w, h, text, o = {}) => ({ id, x, y, w, h, text: text || ' ', pad: 0, ...o });
      const code = `${a.code.slice(0, 3)} ${a.code.slice(3)}`, body = ['', fit(`"${a.device}" wants to send your run`, 520), 'and heart rate to these glasses.', '', `Its screen must show:   ${code}`], foot = 'Tap = allow  ·  Double tap = no';
      return { text: ['Allow this phone?', ...body, '', foot].join('\n'), rawTexts: [T(1, 0, 0, 576, 288, ' ', { capture: true }), T(2, 20, 6, 540, 30, 'Allow this phone?'), T(4, 20, 40, 540, 170, body.join('\n')), T(7, 20, 252, 540, 30, foot, { color: 3 })] };
    }
    /** Five lines that never move or disappear. A value that is missing is a dash, and heart rate says why. */
    viewRun() {
      const T = (id, x, y, w, h, text, o = {}) => ({ id, x, y, w, h, text: text || ' ', pad: 0, ...o });
      const { live: p, quiet_s: quiet, last } = vitals.current(), miles = runInMiles(), unit = miles ? 1609.344 : 1000, now = Date.now();
      const dist = (m) => (m === null || m === undefined ? '--' : (Math.floor(m / unit * 100) / 100).toFixed(2)), u = miles ? 'mi' : 'km';
      const head = this.header(p?.state === 'paused' ? 'paused' : '');
      const line = (foot) => (this.flashMsg && now < this.flashMsg.until ? `▶ ${this.flashMsg.text}` : foot);
      if (!p) {
        const body = ['Start a run on your phone.', '', last ? `Last run:  ${dist(last.distance_m)} ${u}${last.elapsed_s === null ? '' : `  in  ${clock(last.elapsed_s)}`}` : ''], foot = line(' ');
        return { text: [head, '', ...body, '', foot].join('\n'), rawTexts: [T(1, 0, 0, 576, 288, ' ', { capture: true }), T(2, 14, 2, 552, 34, head), T(4, 40, 80, 500, 100, body.join('\n')), T(7, 14, 256, 548, 30, fit(foot, 540), { color: 3 })] };
      }
      const moving = p.state === 'running' && !quiet ? (now - p.at) / 1000 : 0; // the clock runs on between posts, and stops when the phone goes quiet
      const pace = p.pace_s_per_km === null ? '--' : `${clock(p.pace_s_per_km * unit / 1000)} /${u}`;
      const names = ['HEART', 'PACE', miles ? 'MILES' : 'KM', 'TIME', 'STEPS'];
      const values = [vitals.heart(p).text, pace, dist(p.distance_m), p.elapsed_s === null ? '--' : clock(p.elapsed_s + moving), p.steps_per_min === null ? '--' : `${Math.round(p.steps_per_min)} /min`];
      const foot = line(quiet ? `Phone last heard ${ago(quiet)}` : ' ');
      return { text: [head, '', ...names.map((n, i) => `${n}   ${values[i]}`), '', foot].join('\n'),
        rawTexts: [T(1, 0, 0, 576, 288, ' ', { capture: true }), T(2, 14, 2, 552, 34, head), T(3, 40, 66, 130, 150, names.join('\n'), { color: 3 }), T(4, 190, 66, 370, 150, values.join('\n')), T(7, 14, 256, 548, 30, fit(foot, 540), { color: 3 })] };
    }
    view() { const a = this.asking(); if (a) return this.viewAsk(a); const p = this.panel(); return p === 'tabs' ? this.viewTabs() : p === 'run' ? this.viewRun() : this.viewNotes(); }

    render(force = false) {
      this.shownList = '';
      const v = this.view();
      if (!v.list) this.fl = null; // the glasses drop the list; a list shown again starts at its top
      if (v.list) {
        const l = v.list, T = (id, x, y, w, h, text, o = {}) => ({ id, x, y, w, h, text: text || ' ', pad: 2, ...o });
        const topH = l.top.length ? 6 + 27 * Math.min(4, l.top.length) : 0, cardH = l.card ? 100 : 0, footH = l.foot || this.flashMsg ? 30 : 0;
        const R = l.rect || { x: 0, w: 576 }, ROW = 40;
        const ly = 36 + topH, avail = 288 - ly - cardH - footH - (cardH ? 4 : 0), lh = Math.max(ROW, Math.min(l.items.length, Math.floor(avail / ROW)) * ROW);
        const now = Date.now(), foot = this.status ? `● ${this.status.text}` : this.flashMsg && now < this.flashMsg.until ? `▶ ${this.flashMsg.text}` : l.foot;
        const tw = R.w - 24, texts = [T(2, R.x + 14, 2, R.w - 16, 34, this.topLine(l.title, tw))];
        if (topH) texts.push(T(3, R.x + 14, 36, R.w - 24, topH, l.top.slice(0, 4).map((x) => fit(x, tw)).join('\n'), { color: 3 }));
        if (cardH) texts.push(T(5, 4, ly + lh + 2, 568, cardH, l.card.slice(0, 3).map((x) => fit(x, 532)).join('\n'), { pad: 8, border: 2, radius: 10, borderColor: 15 }));
        if (footH) texts.push(T(7, R.x + 14, 288 - footH, R.w - 24, footH, fit(foot || ' ', tw - 10), { color: 3 }));
        const images = [];
        this.shownList = 'native'; // the firmware draws the rows and moves its own highlight; a tap comes back with the row's index
        const msg = { type: 'dash_view', text: ' ', menu: MENU, raw: { texts, images, list: { id: 20, x: R.x + 4, y: ly, w: R.w - 8, h: lh, items: l.items, pad: 2 } } };
        const key = `l|${JSON.stringify([texts.map((t) => [t.id, t.text, t.y, t.h, t.capture]), l.items])}`;
        if (!force && key === this.lastKey) return;
        if (process.env.DASH_DEBUG) log(`dashboard: list sent ${l.items.length} rows: ${clean(l.items.slice(0, 5).join(' | ')).slice(0, 160)}`);
        this.lastKey = key; msg.key = key.length; this.send(msg); return;
      }
      if (v.rawTexts) { // firmware-drawn text containers, no images
        const texts = v.rawTexts;
        const msg = this.raw ? { type: 'dash_view', text: ' ', menu: MENU, raw: { texts, images: [] } } : { type: 'dash_view', text: v.text || ' ', menu: MENU };
        const key = `r|${JSON.stringify(msg.raw ? msg.raw.texts.map((t) => [t.id, t.text, t.color, t.border, t.borderColor, t.y, t.capture]) : msg.text)}`;
        if (!force && key === this.lastKey) return;
        this.lastKey = key; msg.key = key.length; this.send(msg); return;
      }
      const msg = { type: 'dash_view', text: String(v.text).replace(/\n+$/, '') || ' ', menu: MENU };
      const key = `${msg.text}|${JSON.stringify(MENU)}`;
      if (!force && key === this.lastKey) return;
      this.lastKey = key; msg.key = key.length;
      this.send(msg);
    }

    // ---- input ----
    async onGesture(g) {
      const down = g === 'scroll_down', up = g === 'scroll_up', tap = g === 'click', dbl = g === 'double';
      const p = this.panel();
      if (p === 'tabs' && this.level >= 1) return this.onTabsGesture(g);
      if (dbl) {
        if (this.level === 0) { this.send({ type: 'dash_exit' }); return; }
        this.level = 0; this.sel = 0; this.fl = null;
        this.render(); return;
      }
      if (this.level === 0) {
        const NP = this.pl().length;
        if (down) this.pi = (this.pi + 1) % NP;
        else if (up) this.pi = (this.pi - 1 + NP) % NP;
        else if (tap) { this.level = 1; this.sel = 0; this.notePage = 0; }
        this.render(); return;
      }
      if (p === 'notes') { if (down) this.notePage++; else if (up) this.notePage--; this.render(); }
    }
    move(g, n) { if (g === 'scroll_down' && this.sel < n - 1) this.sel++; else if (g === 'scroll_up' && this.sel > 0) this.sel--; this.render(); }
    onMenu(id) { if (id === 1) { this.flash('Refreshing...', 1500); this.render(true); } }
    /** Hold to talk. On Tabs a hold means "say a song name"; the microphone Tabs opens itself to follow singing is told apart here. */
    async onPtt(state) {
      if (this.tb?.follow) { // the microphone Tabs asked for; a release of the ring closes it on the phone, so following ends with it
        const f = this.tb.follow;
        if (state === 'start') { f.reopen = false; if (!f.open) { f.open = true; f.audioAt = Date.now(); this.render(); } }
        else if (state === 'stop') { if (f.reopen) { f.reopen = false; return; } this.tabsFollowEnd('microphone closed'); this.pttIgnored = false; this.render(); }
        return;
      }
      if (state === 'start') {
        if (this.pttStray && Date.now() < this.pttStray) { this.pttStray = 0; this.pttIgnored = true; return; } // the phone answering a request that was already withdrawn
        if (this.panel() !== 'tabs') { this.mode = 'none'; return; } // only Tabs listens in this version
        if (this.tb?.searching || this.tb?.loading) { this.mode = 'none'; return; }
        this.tabsStop(); this.mode = 'tabs'; this.status = { text: 'Listening… say a song name, then let go' };
        this.talking = true; this.chunks = []; this.bytes = 0; this.render();
      } else if (state === 'stop') {
        if (this.pttIgnored) { this.pttIgnored = false; return; }
        if (!this.talking) return;
        this.talking = false; this.status = null;
        const audio = Buffer.concat(this.chunks, this.bytes); this.chunks = []; this.bytes = 0;
        if (this.mode === 'tabs') {
          const t = this.tb || (this.tb = {});
          if (audio.length < MIN_PCM_BYTES) return this.flash('Too short. Hold, say a song name, let go.', 4000);
          t.searching = true; this.status = { text: 'Searching…' }; this.render();
          let said = '';
          try { said = await transcribe(audio); } catch (e) { log(`dashboard: transcribe ${e.message}`); t.searching = false; this.status = null; return this.flash('Speech to text is not working. Try again in a minute.', 6000); }
          const q = cleanQuery(clean(said || '').replace(/\[(BLANK_AUDIO|blank_audio|silence|music)\]|\((silence|music|blank audio)\)/gi, ' '));
          if (!q || tooLittle(q)) { t.searching = false; this.status = null; return this.flash("Didn't catch a song name.", 4000); }
          try {
            let used = q, results = await tabSearch.search(q); // speech often garbles the artist: with no match, drop words from the end
            for (let words = q.split(' '), k = 0; !results.length && words.length > 1 && k < 3; k++) { words = words.slice(0, -1); used = words.join(' '); results = await tabSearch.search(used); }
            t.searching = false; this.status = null; log(`dashboard: tabs search (${q.length} chars) -> ${results.length}`);
            if (!results.length) return this.flash(`Nothing found for "${fit(q, 250)}"`, 5000);
            t.results = results.slice(0, 8); t.query = used; t.sc = null; this.level = 2; this.sel = 0; this.fl = null;
            return this.render();
          } catch (e) { t.searching = false; this.status = null; log(`dashboard: tabs search ${e.message}`); return this.flash(`Search failed: ${clean(e.message).slice(0, 50)}`, 6000); }
        }
        this.render();
      }
    }
    onAudio(b) {
      if (this.tb?.follow) return this.tabsAudio(b);
      if (this.talking && this.bytes < MAX_PCM_BYTES) { this.chunks.push(b); this.bytes += b.length; }
    }
  }

  function attach(ws, { dry = false } = {}) {
    const s = new Session(ws, dry);
    sessions.add(s); presence(); runTicking();
    log(`dashboard: app connected${dry ? ' (dry run)' : ''}; ${sessions.size} session(s)`);
    // Keepalive: a protocol ping every 20 s; a socket that misses two is closed so the app reconnects at once
    // instead of sitting on a dead connection until TCP gives up.
    let alive = true;
    ws.on('pong', () => { alive = true; });
    const ka = setInterval(() => { if (!alive) { log('dashboard: no pong for 20 s; closing so the app reconnects'); try { ws.terminate(); } catch {} return; } alive = false; try { ws.ping(); } catch {} }, 10000);
    // Draw only after hello (it carries the client's capabilities); clients that never say hello get plain text.
    const firstDraw = setTimeout(() => { if (!s.helloed) s.render(true); }, 1500);
    ws.on('message', (data, isBinary) => {
      alive = true;
      if (isBinary) return s.onAudio(Buffer.from(data));
      let msg; try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === 'ping') { s.send({ type: 'pong', t: msg.t }); return; }
      if (msg.type === 'hello') {
        s.helloed = true; clearTimeout(firstDraw);
        const caps = Array.isArray(msg.caps) ? msg.caps : [];
        s.raw = caps.includes('raw'); s.lists = s.raw && caps.includes('list'); // raw text containers; firmware lists
        log(`dashboard: hello build=${clean(String(msg.build || '')).slice(0, 40)}`);
        s.render(true);
      }
      else if (msg.type === 'gesture') {
        s.lastInput = Date.now();
        const a = s.asking(); if (a) { s.onAsk(a, String(msg.gesture)); return; }
        if (msg.gesture === 'click' && Number.isInteger(msg.index) && s.fl?.pick) { const f = s.fl; f.hl = msg.index; void Promise.resolve(f.pick(msg.index)).catch((e) => log(`dashboard: pick ${e.message}`)).finally(() => s.render()); return; }
        void s.onGesture(String(msg.gesture)).catch((e) => log(`dashboard: gesture ${e.message}`));
      }
      else if (msg.type === 'list_sel') { s.lastInput = Date.now(); if (s.fl && Number.isInteger(msg.index)) { s.fl.hl = msg.index; s.fl.hover?.(msg.index); s.render(); } }
      else if (msg.type === 'menu') { s.lastInput = Date.now(); s.onMenu(Number(msg.itemID)); }
      else if (msg.type === 'ptt') { s.lastInput = Date.now(); void s.onPtt(msg.state).catch((e) => log(`dashboard: ptt ${e.message}`)); }
      else if (msg.type === 'foreground') s.render(true);
      else if (msg.type === 'log' && typeof msg.msg === 'string') log(`dashboard glasses: ${clean(msg.msg).slice(0, 200)}`);
    });
    ws.on('close', (code) => { clearInterval(ka); clearTimeout(firstDraw); clearTimeout(s.ft); s.tabsStop(); sessions.delete(s); presence(); runTicking(); log(`dashboard: app disconnected (code ${code}); ${sessions.size} session(s)`); });
    ws.on('error', () => {});
    return s;
  }

  /** Text pushed with POST /show (server.mjs): kept as a note, newest first, and shown on the Notes screen. */
  async function callTool(name, a = {}) {
    if (name !== 'dashboard_show') return { ok: false, error: 'unknown tool' };
    const lines = (Array.isArray(a.lines) ? a.lines : String(a.text || '').split('\n')).map((l) => clean(String(l)).slice(0, 400)).slice(0, 200);
    st.notes.unshift({ title: clean(String(a.title || '')).slice(0, 80), lines, at: Date.now() }); st.notes.length = Math.min(st.notes.length, MAX_NOTES);
    for (const s of sessions) { s.notePage = 0; if (a.focus && s.pl().includes('notes') && !(s.panel() === 'tabs' && s.level >= 2)) { s.tabsStop(); s.pi = s.pl().indexOf('notes'); s.level = 1; } } // never over a song being played
    renderAll();
    return { ok: true, shown: sessions.size };
  }

  // ---------- HTTP: /dash/* ----------
  const pairLimit = limiter([[5, 10 * 60000]]);
  function checkToken(t) { if (!t || t.length < 20) return false; const h = sha(t); return appTokens().some((x) => safeEq(x.sha256 || '', h)); }
  // 2026-12-07: over Tailscale Funnel only tokens marked public (the 0.9.3+ baked token) are accepted.
  function checkPublicToken(t) { if (!t || t.length < 32) return false; const h = sha(t); return appTokens().some((x) => x.public === true && safeEq(x.sha256 || '', h)); }

  // ---------- pairing over the tailnet ----------
  // The Dashboard has no token baked in. On first run it POSTs here over Tailscale (never reachable via Funnel: the
  // public gate 404s it). The hub checks with tailscaled itself (`tailscale whois <X-Forwarded-For IP>`) that the
  // request comes from an untagged device of the tailnet owner and that it matches Tailscale-User-Login; only while a
  // pairing window is open (PAIR_WINDOW_FILE {until}); the first success closes the window. Web pages are refused by
  // Origin, so a site open in Safari can't take the token. The new token is marked public (works over Funnel).
  const PAIR_WINDOW_FILE = join(CFG_DIR, 'pair-window.json');
  const pairWindowOpen = () => { try { return Date.now() < Number(JSON.parse(readFileSync(PAIR_WINDOW_FILE, 'utf8')).until || 0); } catch { return false; } };
  const closePairWindow = () => { try { writeSecret(PAIR_WINDOW_FILE, JSON.stringify({ until: 0, closed: new Date().toISOString() })); } catch {} };
  const tsJson = (args) => new Promise((resolve) => execFile(TAILSCALE_BIN, [args[0], '--json', ...args.slice(1)], { timeout: 5000 }, (e, out) => { try { resolve(e ? null : JSON.parse(out)); } catch { resolve(null); } }));
  async function pairTailnet(req, res, send) {
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const login = String(req.headers['tailscale-user-login'] || '');
    const origin = String(req.headers.origin || '');
    const oinfo = clean(origin).slice(0, 60) || '-';
    const webOrigin = /^https?:\/\//i.test(origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) && !/^https:\/\/([a-z0-9-]+\.)*(evenrealities|evenhub|even-realities)\.[a-z]+$/i.test(origin);
    const refuse = (code, why, msg) => { log(`dashboard: tailnet pairing refused (${why}; origin ${oinfo})`); return send(res, code, { ok: false, error: msg }); };
    if (!pairWindowOpen()) return refuse(410, 'window closed', 'Pairing is closed. Open the pairing window on the hub first.');
    if (webOrigin) return refuse(403, 'web page origin', 'Not allowed from a web page.');
    if (pairLimit()) return refuse(429, 'rate limit', 'Too many tries; wait 10 minutes.');
    if (!/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(ip) || !login) return refuse(403, 'not via tailnet', 'Turn on Tailscale on your phone, then open Dashboard again.');
    const [who, status] = await Promise.all([tsJson(['whois', ip]), tsJson(['status'])]);
    const owner = status && status.Self ? status.User?.[String(status.Self.UserID)]?.LoginName : '';
    const wl = who?.UserProfile?.LoginName || '';
    if (!owner || wl !== owner || login !== owner || (who?.Node?.Tags || []).length) return refuse(403, 'not the tailnet owner', 'This device is not allowed to pair.');
    const t = randomBytes(32).toString('base64url');
    const device = clean(String(who?.Node?.ComputedName || 'phone')).slice(0, 40);
    const all = appTokens();
    const paired = all.filter((x) => x.paired === 'tailnet').slice(-2);   // keep the two most recent pairings
    writeSecret(APP_TOKENS_FILE, JSON.stringify({ tokens: [...all.filter((x) => x.paired !== 'tailnet'), ...paired, { sha256: sha(t), created: new Date().toISOString(), paired: 'tailnet', public: true, device }] }, null, 1));
    closePairWindow();
    log(`dashboard: paired over the tailnet (device ${device}, origin ${oinfo}); pairing window closed`);
    return send(res, 200, { ok: true, token: t });
  }


  async function handleHttp(req, res, url, { readJson, send }) {
    const path = url.pathname;
    if (path === '/vitals' || path.startsWith('/vitals/')) return menuList().includes('run') ? vitals.handle(req, res, url, { readJson, send }) : send(res, 404, { error: 'not found' });
    if (path === '/dash/pair/tailnet') {
      const o = String(req.headers.origin || '');
      res.setHeader('access-control-allow-origin', o && !/^https?:\/\//i.test(o) ? o : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/([a-z0-9-]+\.)*(evenrealities|evenhub|even-realities)\.[a-z]+$/i.test(o) ? o : 'null');
      res.setHeader('access-control-allow-headers', 'content-type, authorization');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      return pairTailnet(req, res, send);
    }
    return send(res, 404, { error: 'not found' });
  }

  return { attach, checkToken, checkPublicToken, handleHttp, callTool, status: () => ({ sessions: sessions.size }) };
}
