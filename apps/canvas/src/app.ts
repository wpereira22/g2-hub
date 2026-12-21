// Canvas for Even Realities G2: a blank receiver. The Mac mini hub renders every screen (from
// whatever an agent pushes over MCP) into a View (up to 8 text containers + up to 4 gray8 image
// tiles, optional OS menu and a small text animation) and this app only draws it and forwards
// gestures. It never acts on content itself. Local actions: the system exit dialog when the hub
// asks for it (canvas_exit) or when a double tap gets no answer (offline / old hub).
// Round 3 nav (0.3.1): remembers the card+page on screen (SDK local storage, id+page+ts only) and sends it in
// hello so a reconnect / relaunch resumes there; an unpaired FOREGROUND_EXIT (display off: waking sends nothing)
// tells the hub "background"; long press is not forwarded (the system may own it for Even AI).
import {
  waitForEvenAppBridge, OsEventTypeList,
  TextContainerProperty, TextContainerUpgrade, ImageContainerProperty, ImageRawDataUpdate,
  CreateStartUpPageContainer, RebuildPageContainer, StartUpPageCreateResult,
  MenuContainerProperty, MenuItemProperty, validateEvenHubPageContainerMenu,
  type EvenAppBridge, type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';

export const BUILD = 'canvas-0.3.1';
// Your hub's address: set VITE_CANVAS_HUB in .env (see .env.example) and list the same host in app.json's whitelist.
const DEFAULT_HUB = (import.meta.env.VITE_CANVAS_HUB as string | undefined) || 'wss://your-hub.example.ts.net:9447';
const OFFLINE_MARK_MS = 20000;   // after this long without the hub, show a tiny dim "○"
// Input timing (see docs/navigation-research.md, SDK gotchas + debounce figures).
const SWIPE_SAME_MS = 320;       // same-direction swipe gap
const SWIPE_TURN_MS = 50;        // direction change gap
const AFTER_UPGRADE_MS = 80;     // ignore scrolls this long after a text upgrade / rebuild
const AFTER_TAP_MS = 110;        // ignore scrolls this long after a tap
const TAP_GUARD_MS = 600;        // ignore taps this long after a scroll (hardware reports swipes as taps)
const TAP_GUARD_EXTEND_MS = 300; // each stray tap inside the guard extends it
const TAP_DUP_MS = 140;          // duplicate tap delivery
const DUP_MS = 400;              // duplicate double tap / long press delivery
const LIFE_DUP_MS = 600;         // duplicate lifecycle events (firmware sends them 50-100 ms apart)
const DOUBLE_TAP_REPLY_MS = 1500; // hub must answer a double tap (canvas_view / canvas_exit) within this
const RESUME_MS = 12 * 3600000;  // a saved position older than this is not sent in hello (the hub uses the same window)
const POS_KEY = 'canvas.pos';    // SDK local storage key: {id, page, ts} only, never content
const POS_SAVE_MS = 1000;        // debounce for local storage writes
const OVERLAY_MS = 60000;        // a FOREGROUND_EXIT within this of a FOREGROUND_ENTER closes the OS menu (not a display sleep)

// Dev server only (import.meta.env.DEV is false in packaged builds, so this is stripped):
// ?hub=ws://127.0.0.1:18799 overrides the hub base, ?token= overrides the baked token.
const params = new URLSearchParams(location.search);
export const HUB = (import.meta.env.DEV && params.get('hub')) || DEFAULT_HUB;
const TOKEN = (import.meta.env.DEV && params.get('token')) || import.meta.env.VITE_CANVAS_TOKEN || '';

export type TextBox = { id: number; x: number; y: number; w: number; h: number; text: string; capture?: boolean; pad?: number; bright?: number; color?: number };
export type ImageBox = { id: number; x: number; y: number; w: number; h: number; hash: string; raw: string };
export type Anim = { id: number; steps: string[]; ms: number };
export type MenuItem = { id: number; name: string };
export type View = { key: string; texts: TextBox[]; images: ImageBox[]; cue?: { id: number; steps: string[] }; anim?: Anim; menu?: MenuItem[] };
export type Gesture = 'click' | 'scroll_up' | 'scroll_down' | 'double_click' | 'menu';
export type Pos = { id: string; page: number; ts: number };
type Listener = () => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function b64ToBytes(b64: string) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
// Every SDK call gets a deadline so one lost reply can't stall the render queue for good.
function deadline<T>(p: Promise<T>, ms: number, what: string): Promise<T | string> {
  return Promise.race([p, new Promise<string>((res) => setTimeout(() => res(`timeout (${what})`), ms))]);
}
const cleanText = (t: unknown) => (typeof t === 'string' ? t : '').replace(/\n+$/, '') || ' '; // never end with "\n"
// Firmware limit: <= 999 UTF-8 bytes per text container on create/rebuild (the renderer should stay well under).
function capBytes(t: string, max: number) { const enc = new TextEncoder(); if (enc.encode(t).length <= max) return t; let s = t; while (s && enc.encode(s).length > max) s = s.slice(0, -1); return s.replace(/\n+$/, '') || ' '; }
const int = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** Defensive normalisation of a hub view: clamp rects, enforce id ranges, limits and exactly one capture. */
export function normalize(v: unknown): View | null {
  const o = v as Partial<View> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.texts)) return null;
  const seen = new Set<number>();
  const texts: TextBox[] = [];
  for (const t of o.texts) {
    if (!t || typeof t !== 'object') continue;
    const id = int(t.id, 1, 8, 0);
    if (!id || seen.has(id) || texts.length >= 8) continue;
    seen.add(id);
    const x = int(t.x, 0, 575, 0), y = int(t.y, 0, 287, 0);
    const bright = t.bright ?? t.color; // View field `bright` 0..4 -> SDK textColor (omitted = 4)
    texts.push({ id, x, y, w: int(t.w, 1, 576 - x, 576 - x), h: int(t.h, 1, 288 - y, 288 - y), text: capBytes(cleanText(t.text), 999), capture: t.capture === true, pad: int(t.pad, 0, 32, 4), color: bright === undefined ? undefined : int(bright, 0, 4, 4) });
  }
  if (!texts.length) return null;
  const caps = texts.filter((t) => t.capture);
  if (caps.length !== 1) { texts.forEach((t) => (t.capture = false)); texts[0].capture = true; }
  const images: ImageBox[] = [];
  for (const im of Array.isArray(o.images) ? o.images : []) {
    if (!im || typeof im !== 'object' || typeof im.raw !== 'string') continue;
    const id = int(im.id, 10, 13, 0);
    if (!id || seen.has(id) || images.length >= 4 || texts.length + images.length >= 12) continue;
    seen.add(id);
    images.push({ id, x: int(im.x, 0, 556, 0), y: int(im.y, 0, 268, 0), w: int(im.w, 20, 288, 20), h: int(im.h, 20, 144, 20), hash: String(im.hash ?? ''), raw: im.raw });
  }
  const cue = o.cue && typeof o.cue === 'object' && Array.isArray(o.cue.steps) && texts.some((t) => t.id === o.cue!.id)
    ? { id: Number(o.cue.id), steps: o.cue.steps.slice(0, 5).map((x) => capBytes(cleanText(x), 999)) } : undefined;
  // anim: {id, steps (<= 6), ms (>= 120)} played into an existing text container after the view lands.
  let anim: Anim | undefined;
  const a = o.anim as Partial<Anim> | undefined;
  if (a && typeof a === 'object' && Array.isArray(a.steps)) {
    const id = int(a.id, 1, 8, 0);
    const steps = a.steps.filter((s) => typeof s === 'string').slice(0, 6).map((s) => capBytes(cleanText(s), 999));
    if (id && texts.some((t) => t.id === id) && steps.length) anim = { id, steps, ms: int(a.ms, 120, 2000, 300) };
  }
  // menu: [{id, name}] (<= 10): OS contextual menu; ids are non-zero uint32, names <= 32 UTF-8 bytes.
  let menu: MenuItem[] | undefined;
  if (Array.isArray(o.menu)) {
    const ids = new Set<number>();
    menu = [];
    for (const m of o.menu as unknown[]) {
      if (!m || typeof m !== 'object' || menu.length >= 10) continue; // firmware accepts at most 10
      const mi = m as { id?: unknown; name?: unknown };
      const id = Number(mi.id);
      const name = typeof mi.name === 'string' ? capBytes(mi.name.replace(/\s+/g, ' ').trim(), 32).trim() : '';
      if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff || ids.has(id) || !name) continue;
      ids.add(id);
      menu.push({ id, name });
    }
    if (!menu.length) menu = undefined;
  }
  return { key: String(o.key ?? ''), texts, images, cue, anim, menu };
}

// Local screens (startup, offline). Quiet: never a big error screen on the glasses.
const BLANK: View = { key: 'local:blank', texts: [{ id: 1, x: 0, y: 0, w: 576, h: 288, text: ' ', capture: true, pad: 0 }], images: [] };
const OFFLINE: View = { key: 'local:offline', images: [], texts: [
  { id: 1, x: 0, y: 0, w: 548, h: 288, text: ' ', capture: true, pad: 0 },
  { id: 2, x: 548, y: 256, w: 28, h: 32, text: '○', pad: 0, color: 1 },
] };

export class CanvasApp {
  bridge: EvenAppBridge | null = null;
  status = 'Starting...';
  connected = false;
  everConnected = false;
  hasToken = !!TOKEN;
  mirror: TextBox[] = BLANK.texts;   // what the glasses show (phone page)
  viewKey = '';
  private ws: WebSocket | null = null;
  private retry = 1000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private offlineTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<Listener>();
  private logQueue: string[] = [];

  // render state: one SDK operation at a time, the newest view wins
  private layoutKey = '';
  private shownText = new Map<number, string>();
  private tileHash = new Map<number, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private lastView: View = BLANK;
  private menuRejected = false;      // host/SDK refused menuObject once: continue without menus

  // input state
  private lastScroll = { dir: '', t: 0 };
  private lastTapEvt = 0;            // any tap event (for the scroll-after-tap gate)
  private lastTapSent = 0;
  private tapGuardUntil = 0;
  private lastUpgrade = 0;           // last textContainerUpgrade / rebuild
  private lastSig = new Map<string, number>();
  private exitDialog = 0;            // when shutDownPageContainer(1) was last called (0 = no dialog pending)
  private doubleTapTimer: ReturnType<typeof setTimeout> | null = null;

  // resume / lifecycle state
  resume: Pos | null = null;         // last card+page on screen (also in SDK local storage)
  private posTimer: ReturnType<typeof setTimeout> | null = null;
  private overlayAt = 0;             // last FOREGROUND_ENTER (OS menu open, or a real return)
  asleep = false;                    // display went off (unpaired FOREGROUND_EXIT) and no input since
  private drawnAsleep = false;       // a view was drawn while asleep: repaint on the first input / enter

  onChange(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private changed() { for (const fn of this.listeners) fn(); }

  /** Console and, when connected, a status line in the hub log. */
  log(msg: string) {
    console.log('[canvas]', msg);
    const m = msg.slice(0, 500);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'log', msg: m }));
    else { this.logQueue.push(m); if (this.logQueue.length > 30) this.logQueue.shift(); }
  }

  /** Dev server only: render/input trace for simulator tests (stripped from packaged builds). */
  private dbg(msg: string) { if (import.meta.env.DEV) this.log('dbg ' + msg); }

  // ---------- startup ----------
  async start() {
    try {
      this.bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no Even app bridge')), 6000)),
      ]);
    } catch (e) { console.warn('[canvas]', String(e)); this.bridge = null; }
    if (this.bridge) {
      // createStartUpPageContainer works once per launch; every later screen uses rebuildPageContainer.
      const page = this.pageFor(BLANK, false);
      let created: unknown = await deadline(this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page)), 6000, 'create');
      if (created !== StartUpPageCreateResult.success) created = `create=${String(created)} rebuild=${String(await deadline(this.bridge.rebuildPageContainer(new RebuildPageContainer(page)), 6000, 'rebuild'))}`;
      this.layoutKey = this.layoutOf(BLANK);
      this.shownText = new Map(BLANK.texts.map((t) => [t.id, t.text]));
      this.log(`startup page: ${String(created)}`);
      this.bridge.onEvenHubEvent((ev) => this.onEvent(ev));
    }
    await this.loadResume();
    this.armOfflineMark();
    if (TOKEN) this.connect();
    if (import.meta.env.DEV) this.startTestHook();
    else { this.status = 'This build has no hub token'; this.log('no token baked into this build'); }
    this.changed();
  }

  // ---------- hub connection ----------
  connect() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (!TOKEN) return;
    const old = this.ws; this.ws = null; try { old?.close(); } catch { /* ignore */ }
    const base = HUB.replace(/^http/, 'ws').replace(/\/$/, '');
    const ws = new WebSocket(`${base}/glasses?app=canvas&token=${encodeURIComponent(TOKEN)}`);
    this.ws = ws;
    this.status = 'Connecting...'; this.changed();
    const openTimer = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) ws.close(); }, 8000);
    ws.onopen = () => {
      clearTimeout(openTimer);
      if (this.ws !== ws) return;
      this.retry = 1000; this.connected = true; this.everConnected = true; this.status = 'Connected';
      if (this.offlineTimer) { clearTimeout(this.offlineTimer); this.offlineTimer = null; }
      const resume = this.resume && Date.now() - this.resume.ts < RESUME_MS ? this.resume : undefined;
      ws.send(JSON.stringify({ type: 'hello', app: 'canvas', build: BUILD, ...(resume ? { resume } : {}) }));
      while (this.logQueue.length) ws.send(JSON.stringify({ type: 'log', msg: this.logQueue.shift() }));
      this.changed();
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let msg: { type?: string; view?: unknown; pos?: unknown };
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'canvas_view') {
        this.clearDoubleTap();
        if ('pos' in msg) this.notePos(msg.pos);
        const v = normalize(msg.view);
        if (v) void this.render(v); else this.log('ignored malformed canvas_view');
      } else if (msg.type === 'canvas_exit') { this.clearDoubleTap(); void this.exit('hub'); }
    };
    ws.onclose = () => {
      clearTimeout(openTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      const wasConnected = this.connected;
      if (wasConnected) this.stampPos(); // the resume window counts from when the link dropped
      this.connected = false;
      this.status = wasConnected || !this.everConnected ? 'Connecting...' : "Can't reach your Mac mini";
      // Keep the last screen through short drops; after 20 s offline go quiet (blank + tiny dim ○).
      if (wasConnected) this.armOfflineMark();
      this.retryTimer = setTimeout(() => this.connect(), this.retry);
      if (this.retry >= 4000) this.status = "Can't reach your Mac mini";
      this.retry = Math.min(this.retry * 2, 15000);
      this.changed();
    };
    ws.onerror = () => { /* onclose follows */ };
  }
  private armOfflineMark() {
    if (this.offlineTimer) clearTimeout(this.offlineTimer);
    this.offlineTimer = setTimeout(() => {
      this.offlineTimer = null;
      if (this.connected) return;
      this.status = "Can't reach your Mac mini"; this.changed();
      void this.render(OFFLINE);
    }, OFFLINE_MARK_MS);
  }
  // ---------- resume position (SDK local storage; cheap, debounced; id+page+ts only) ----------
  private async loadResume() {
    if (!this.bridge) return;
    try {
      const raw = await deadline(this.bridge.getLocalStorage(POS_KEY), 1500, 'getLocalStorage');
      const p = raw && raw.startsWith('{') ? JSON.parse(raw) : null;
      if (p && typeof p.id === 'string' && /^c[0-9a-z]{4,40}$/.test(p.id) && Number.isFinite(p.ts)) {
        this.resume = { id: p.id, page: Number.isInteger(p.page) && p.page >= 0 ? p.page : 0, ts: p.ts };
        this.log(`saved position p${this.resume.page + 1}, ${Math.round((Date.now() - p.ts) / 60000)} min old`);
      }
    } catch (err) { this.log('getLocalStorage failed: ' + String(err).slice(0, 120)); }
  }
  /** pos from the hub: {id, page} = card on screen; null = Home (nothing to resume). */
  private notePos(p: unknown) {
    const o = p as { id?: unknown; page?: unknown } | null;
    const next = o && typeof o === 'object' && typeof o.id === 'string' ? { id: o.id, page: Number.isInteger(o.page) ? Number(o.page) : 0, ts: Date.now() } : null;
    const same = (next === null && this.resume === null) || (next && this.resume && next.id === this.resume.id && next.page === this.resume.page);
    this.resume = next;
    if (!same) this.savePosSoon();
  }
  private stampPos() { if (this.resume) { this.resume = { ...this.resume, ts: Date.now() }; this.savePosSoon(0); } }
  private posWrittenAt = 0;
  /** Throttled write: at once if the last write is older than POS_SAVE_MS, else once the gap has passed. */
  private savePosSoon(ms = POS_SAVE_MS) {
    if (!this.bridge) return;
    if (this.posTimer) { clearTimeout(this.posTimer); this.posTimer = null; }
    const wait = ms === 0 ? 0 : Math.max(0, this.posWrittenAt + ms - Date.now());
    if (wait === 0) { this.writePos(); return; }
    this.posTimer = setTimeout(() => { this.posTimer = null; this.writePos(); }, wait);
  }
  private writePos() {
    this.posWrittenAt = Date.now();
    const v = this.resume ? JSON.stringify(this.resume) : '';
    void deadline(this.bridge!.setLocalStorage(POS_KEY, v), 3000, 'setLocalStorage').then((ok) => { if (ok !== true) this.log(`setLocalStorage: ${String(ok)}`); });
  }

  private sendJson(o: object) { if (this.ws?.readyState === WebSocket.OPEN) { this.ws.send(JSON.stringify(o)); return true; } return false; }

  // ---------- rendering ----------
  private menuOf(v: View) { return !this.menuRejected && v.menu?.length ? v.menu : undefined; }
  /** Layout = container ids + rects + capture (+ brightness, which only changes on rebuild) + menu. */
  private layoutOf(v: View) {
    return JSON.stringify([v.texts.map((t) => [t.id, t.x, t.y, t.w, t.h, t.capture ? 1 : 0, t.pad ?? 4, t.color ?? 4]), v.images.map((i) => [i.id, i.x, i.y, i.w, i.h]), (this.menuOf(v) ?? []).map((m) => [m.id, m.name])]);
  }
  private name(id: number) { return id >= 10 ? `img${id}` : `t${id}`; }
  /** Text the container shows right after a rebuild: the cue's first step while tiles load. */
  private initialText(v: View, t: TextBox, withTiles: boolean) {
    return withTiles && v.cue && v.cue.id === t.id && v.images.length && v.cue.steps.length ? v.cue.steps[0] : t.text;
  }
  private pageFor(v: View, withTiles = true, withMenu = true) {
    // zOrderIndex is all-or-none and unique per page: images 1-4 at the back, texts 10+ in front.
    const imageObject = v.images.map((im, i) => new ImageContainerProperty({ xPosition: im.x, yPosition: im.y, width: im.w, height: im.h, containerID: im.id, containerName: this.name(im.id), zOrderIndex: 1 + i }));
    const textObject = v.texts.map((t, i) => new TextContainerProperty({
      xPosition: t.x, yPosition: t.y, width: t.w, height: t.h, containerID: t.id, containerName: this.name(t.id),
      content: this.initialText(v, t, withTiles), isEventCapture: t.capture ? 1 : 0, paddingLength: t.pad ?? 4, borderWidth: 0, zOrderIndex: 10 + i,
      ...(t.color !== undefined ? { textColor: t.color } : {}),
    }));
    // The menu must ride along on every create/rebuild: a rebuild without menuObject clears it.
    const menu = withMenu ? this.menuOf(v) : undefined;
    const menuObject = menu ? new MenuContainerProperty({ menuItems: menu.map((m) => new MenuItemProperty({ itemID: m.id, itemName: m.name })) }) : undefined;
    return { containerTotalNum: imageObject.length + textObject.length, ...(imageObject.length ? { imageObject } : {}), textObject, ...(menuObject ? { menuObject } : {}) };
  }

  private enqueue(fn: () => Promise<unknown>) {
    this.queue = this.queue.then(fn, fn).catch((err) => this.log('render error: ' + String(err)));
    return this.queue;
  }

  /** force = rebuild everything (foreground return); anim plays only on fresh views, never on a repaint. */
  render(v: View, force = false) {
    const mySeq = ++this.seq;
    this.lastView = v;
    this.viewKey = v.key;
    this.mirror = v.texts;
    this.changed();
    if (this.asleep) this.drawnAsleep = true; // may not reach the dark display: repainted on wake (first input)
    if (!this.bridge) return Promise.resolve();
    return this.enqueue(async () => {
      if (mySeq !== this.seq) return; // a newer view arrived while waiting
      const key = this.layoutOf(v);
      if (force || key !== this.layoutKey) {
        this.dbg(`rebuild ${v.key}${force ? ' (forced)' : ''}`);
        await this.rebuild(v, key, mySeq);
      } else {
        this.dbg(`same layout ${v.key}`);
        // Same layout: only changed texts (the cue container keeps its final text until tiles need sending).
        const changedTiles = v.images.filter((im) => this.tileHash.get(im.id) !== im.hash);
        let rebuilt = false;
        for (const t of v.texts) {
          if (mySeq !== this.seq) return;
          const want = changedTiles.length ? this.initialText(v, t, true) : t.text;
          if (!(await this.setText(t.id, want))) { await this.rebuild(v, key, mySeq); rebuilt = true; break; }
        }
        if (!rebuilt && v.images.length) await this.sendTiles(v, mySeq, false);
      }
      if (!force && v.anim && mySeq === this.seq) await this.playAnim(v, v.anim, mySeq);
    });
  }

  /** Play anim steps into its container with `ms` spacing, then restore the view's own text. A newer view cancels. */
  private async playAnim(v: View, a: Anim, mySeq: number) {
    const own = v.texts.find((t) => t.id === a.id);
    if (!own) return;
    this.dbg(`anim ${v.key} on ${a.id}: ${a.steps.length} steps @${a.ms} ms`);
    for (const s of a.steps) {
      if (mySeq !== this.seq) return;
      await this.setText(a.id, s);
      if (!(await this.waitUnlessSuperseded(a.ms, mySeq))) return; // the newer view repaints this container
    }
    if (mySeq === this.seq) await this.setText(a.id, own.text);
  }
  private async waitUnlessSuperseded(ms: number, mySeq: number) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (mySeq !== this.seq) return false; await sleep(Math.min(40, end - Date.now())); }
    return mySeq === this.seq;
  }

  private async setText(id: number, content: string): Promise<boolean> {
    const old = this.shownText.get(id);
    if (old === content) return true;
    let ok: unknown = false;
    try {
      ok = await deadline(this.bridge!.textContainerUpgrade(new TextContainerUpgrade({ containerID: id, containerName: this.name(id), contentOffset: 0, contentLength: (old ?? '').length, content })), 4000, `text ${id}`);
    } catch (err) { ok = 'error: ' + String(err); }
    this.lastUpgrade = Date.now();
    this.dbg(`upgrade text ${id}`);
    if (ok !== true) { this.log(`text ${id} upgrade ${String(ok)}; rebuilding`); return false; }
    this.shownText.set(id, content);
    return true;
  }

  private async rebuildCall(v: View, withMenu: boolean, what: string): Promise<unknown> {
    const page = this.pageFor(v, true, withMenu);
    if (page.menuObject) {
      const check = validateEvenHubPageContainerMenu(page);
      if (!check.valid) { this.rejectMenu(`SDK: ${check.message}`); return this.rebuildCall(v, false, what); }
    }
    try { return await deadline(this.bridge!.rebuildPageContainer(new RebuildPageContainer(page)), 6000, what); }
    catch (err) { return 'error: ' + String(err); }
  }
  private rejectMenu(why: string) {
    if (this.menuRejected) return;
    this.menuRejected = true;
    this.log(`menu rejected (${why.slice(0, 200)}); continuing without menus`);
  }

  private async rebuild(v: View, key: string, mySeq: number) {
    const hadMenu = !!this.menuOf(v);
    let ok = await this.rebuildCall(v, true, 'rebuild');
    if (ok !== true && hadMenu && mySeq === this.seq) {
      // The host may refuse menuObject: try once without it; if that works, stop sending menus.
      const plain = await this.rebuildCall(v, false, 'rebuild without menu');
      if (plain === true) { this.rejectMenu(`rebuild with menu: ${String(ok)}`); key = this.layoutOf(v); }
      ok = plain;
    }
    if (ok !== true && mySeq === this.seq) { await sleep(400); ok = await this.rebuildCall(v, true, 'rebuild retry'); }
    this.lastUpgrade = Date.now();
    this.layoutKey = ok === true ? key : '';
    this.shownText = new Map(v.texts.map((t) => [t.id, this.initialText(v, t, true)]));
    this.tileHash = new Map();
    if (ok !== true) { this.log(`rebuild for ${v.key}: ${String(ok)}`); return; }
    if (v.images.length) { await sleep(150); await this.sendTiles(v, mySeq, true); }
  }

  private async sendTiles(v: View, mySeq: number, all: boolean) {
    const results: string[] = [];
    const t0 = Date.now();
    const cue = v.cue;
    let landed = 0, sent = 0;
    const toSend = v.images.filter((im) => all || this.tileHash.get(im.id) !== im.hash).length;
    for (const im of v.images) {
      if (!all && this.tileHash.get(im.id) === im.hash) { results.push('same'); continue; }
      let r = '';
      const tt = Date.now();
      const bytes = b64ToBytes(im.raw);
      for (let attempt = 0; attempt < 4; attempt++) {
        if (mySeq !== this.seq) return; // superseded: the next view re-checks every tile
        // Buffers that start with image magic bytes (BM, FFD8FF, P1-P7...) can fail with sendFailed:
        // after one such failure nudge the first pixel (invisible) and retry.
        if (attempt === 1 && r === 'sendFailed') bytes[0] = bytes[0] <= 238 ? bytes[0] + 17 : bytes[0] - 17;
        try {
          r = String(await deadline(this.bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: im.id, containerName: this.name(im.id), imageData: bytes })), 8000, 'image'));
        } catch (err) { r = 'error: ' + String(err); }
        if (r === 'success' || r === 'imageSizeInvalid') break;
        await sleep(300 * (attempt + 1));
      }
      sent++;
      results.push(`${r}:${Date.now() - tt}`); // per-tile ms (incl. retries) for latency measurement; the hub only logs results
      if (r === 'success') { this.tileHash.set(im.id, im.hash); landed++; } else this.tileHash.delete(im.id);
      if (cue && landed < cue.steps.length && sent < toSend && mySeq === this.seq) await this.setText(cue.id, cue.steps[landed]);
    }
    if (mySeq !== this.seq) return;
    if (cue) { const t = v.texts.find((x) => x.id === cue.id); if (t) await this.setText(cue.id, t.text); }
    const ms = Date.now() - t0;
    this.sendJson({ type: 'image_ack', key: v.key, results, ms });
    if (sent) this.log(`tiles for ${v.key}: ${results.join(',')} in ${ms} ms`);
  }

  private async exit(why: string) {
    this.log(`exit (${why})`);
    this.exitDialog = Date.now();
    try { await deadline(this.bridge?.shutDownPageContainer(1) ?? Promise.resolve(false), 4000, 'shutdown'); } catch { /* ignore */ }
  }

  // ---------- input ----------
  /** Resolve the event type per envelope: a present envelope with no eventType is CLICK (protobuf drops 0). */
  private eventType(ev: EvenHubEvent): number | null {
    const found: number[] = [];
    for (const env of [ev.textEvent, ev.listEvent, ev.sysEvent]) {
      if (!env) continue;
      const raw = (env as { eventType?: unknown }).eventType;
      const t = raw === undefined || raw === null ? OsEventTypeList.CLICK_EVENT : OsEventTypeList.fromJson(raw);
      if (t !== undefined) found.push(t);
    }
    if (!found.length) return null;
    // Explicit (non-zero) types win over the CLICK default of another envelope.
    return found.find((t) => t !== OsEventTypeList.CLICK_EVENT) ?? OsEventTypeList.CLICK_EVENT;
  }
  private dup(sig: string, ms: number, now: number) {
    const last = this.lastSig.get(sig) ?? 0;
    if (now - last < ms) return true;
    this.lastSig.set(sig, now);
    return false;
  }

  private repaintTimer: ReturnType<typeof setTimeout> | null = null;
  private deferRepaint() {
    if (this.repaintTimer) clearTimeout(this.repaintTimer);
    this.repaintTimer = setTimeout(() => { this.repaintTimer = null; this.repaintAll(); }, 4000);
  }
  private flushRepaint(why = 'input') {
    if (!this.repaintTimer) return;
    clearTimeout(this.repaintTimer); this.repaintTimer = null; this.repaintAll(why);
  }

  private onEvent(ev: EvenHubEvent) {
    if (ev.audioEvent) return; // no microphone in this app
    const now = Date.now();
    // Any input (not a lifecycle 4-8 event) while a repaint is pending: repaint first.
    const sysT = ev.sysEvent ? Number((ev.sysEvent as { eventType?: unknown }).eventType ?? 0) : -1;
    const isInput = !!(ev.textEvent || ev.listEvent || ev.menuItemClickEvent || (ev.sysEvent && (sysT < 4 || sysT >= 9)));
    if (isInput) {
      if (!ev.menuItemClickEvent) this.overlayAt = 0; // app input: no OS overlay is up
      this.wake();
      this.flushRepaint();
    }
    const menuEvt = ev.menuItemClickEvent;
    if (menuEvt) {
      const item = Number(menuEvt.itemID);
      if (!Number.isInteger(item) || item <= 0) return;
      if (this.dup(`menu:${item}`, DUP_MS, now)) return;
      this.dbg(`menu item ${item}`);
      this.gesture('menu', item);
      return;
    }
    const t = this.eventType(ev);
    if (t === null || t === OsEventTypeList.IMU_DATA_REPORT) return;
    switch (t) {
      case OsEventTypeList.SCROLL_TOP_EVENT: this.onScroll('scroll_up', now); return;
      case OsEventTypeList.SCROLL_BOTTOM_EVENT: this.onScroll('scroll_down', now); return;
      case OsEventTypeList.DOUBLE_CLICK_EVENT: if (!this.dup('dbl', DUP_MS, now)) this.onDoubleTap(); return;
      // Long press is inert in Canvas (the system may own it for Even AI / talk): not forwarded.
      case OsEventTypeList.LONG_PRESS_EVENT: case OsEventTypeList.LONG_PRESS_RELEASE_EVENT: this.dbg(`long press ${t} ignored`); return;
      case OsEventTypeList.FOREGROUND_ENTER_EVENT:
        if (this.dup('life:4', LIFE_DUP_MS, now)) return;
        this.dbg('foreground enter');
        this.overlayAt = now;
        this.wake();
        // 4 also fires when the OS contextual menu OPENS (and 5 when it closes): an immediate rebuild could
        // close the menu and re-send every tile. Reconnect at once if needed, but defer the repaint until the
        // next gesture / menu pick / 5, or 4 s at most (a real return from background then repaints shortly).
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED) { this.retry = 1000; this.connect(); }
        this.deferRepaint();
        return;
      case OsEventTypeList.FOREGROUND_EXIT_EVENT:
        if (this.dup('life:5', LIFE_DUP_MS, now)) return;
        this.dbg(`foreground exit${this.exitDialog ? ' (exit dialog: No)' : ''}`);
        // With the exit dialog up, 5 = the wearer chose No: the host cleared our page, repaint everything.
        if (this.exitDialog && now - this.exitDialog < 60000) { this.exitDialog = 0; this.overlayAt = 0; this.repaintAll('dialog'); return; }
        // 5 soon after a 4 = the OS menu closed. An unpaired 5 = the display went off (waking sends nothing) or the
        // app left the front: keep the card+page, tell the hub (it unhides so the wake shows the card) and save the spot.
        if (this.overlayAt && now - this.overlayAt < OVERLAY_MS) { this.overlayAt = 0; this.flushRepaint('close'); return; }
        this.overlayAt = 0;
        this.asleep = true;
        this.stampPos();
        this.sendJson({ type: 'background' });
        return;
      case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      case OsEventTypeList.SYSTEM_EXIT_EVENT:
        if (this.dup(`life:${t}`, LIFE_DUP_MS, now)) return;
        this.dbg(`exit event ${t}`);
        return;
      case OsEventTypeList.CLICK_EVENT: this.onTap(now); return;
    }
  }

  /** why: 'timer' (4 s after a 4 with no input) | 'input' (a gesture/menu pick follows) | 'close' (menu closed) | 'dialog' (exit dialog: No). */
  private repaintAll(why = 'timer') {
    void this.render(this.lastView, true);
    if (!this.sendJson({ type: 'foreground', why }) && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) { this.retry = 1000; this.connect(); }
  }
  /** First input / enter after a display sleep: repaint if something was drawn while dark. */
  private wake() {
    if (!this.asleep) return;
    this.asleep = false;
    if (this.drawnAsleep) { this.drawnAsleep = false; this.dbg('wake repaint'); void this.render(this.lastView, true); }
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) { this.retry = 1000; this.connect(); }
  }

  /** Dev builds only (stripped from packaged builds): ?hook=<url> polls simulator test commands and feeds them through
   *  the same onEvent path as the SDK: {sys:N} lifecycle/gesture, {menu:N} menu pick. */
  private startTestHook() {
    if (!import.meta.env.DEV) return;
    const hook = params.get('hook');
    if (!hook) return;
    // Long poll, chained on the response (no timers: the simulator can suspend timers while its window is hidden).
    const tick = async (): Promise<void> => {
      try {
        const r = await fetch(`${hook}?t=${Date.now()}`, { cache: 'no-store' });
        const cmds = (await r.json()) as Array<{ sys?: number; menu?: number; storage?: boolean }>;
        for (const c of Array.isArray(cmds) ? cmds : []) {
          this.dbg(`hook ${JSON.stringify(c)}`);
          if (c.storage && this.bridge) this.dbg(`storage ${POS_KEY}=${String(await this.bridge.getLocalStorage(POS_KEY))} mem=${JSON.stringify(this.resume)}`);
          if (Number.isInteger(c.sys)) this.onEvent({ sysEvent: { eventType: c.sys } } as unknown as EvenHubEvent);
          else if (Number.isInteger(c.menu)) this.onEvent({ menuItemClickEvent: { itemID: c.menu } } as unknown as EvenHubEvent);
        }
      } catch (err) { this.dbg('hook fetch: ' + String(err).slice(0, 80)); await sleep(1000); }
      return tick();
    };
    void tick();
  }

  private onScroll(g: 'scroll_up' | 'scroll_down', now: number) {
    this.tapGuardUntil = Math.max(this.tapGuardUntil, now + TAP_GUARD_MS); // any swipe motion arms the tap guard
    const why = now - this.lastUpgrade < AFTER_UPGRADE_MS ? 'after upgrade'
      : now - this.lastTapEvt < AFTER_TAP_MS ? 'after tap'
      : now - this.lastScroll.t < (g === this.lastScroll.dir ? SWIPE_SAME_MS : SWIPE_TURN_MS) ? 'debounce' : '';
    if (why) { this.dbg(`${g} dropped (${why})`); return; }
    this.lastScroll = { dir: g, t: now };
    this.gesture(g);
  }

  private onTap(now: number) {
    this.lastTapEvt = now;
    if (now < this.tapGuardUntil) { this.tapGuardUntil = Math.max(this.tapGuardUntil, now + TAP_GUARD_EXTEND_MS); this.dbg('tap dropped (guard)'); return; }
    if (now - this.lastTapSent < TAP_DUP_MS) { this.dbg('tap dropped (dup)'); return; }
    this.lastTapSent = now;
    this.gesture('click');
  }

  /** Double tap: the hub answers with canvas_view (home) or canvas_exit. No hub / no answer -> exit here. */
  private onDoubleTap() {
    if (!this.connected || !this.sendJson({ type: 'gesture', gesture: 'double_click' })) { void this.exit('double tap, no hub'); return; }
    this.dbg('gesture double_click');
    this.clearDoubleTap();
    this.doubleTapTimer = setTimeout(() => { this.doubleTapTimer = null; void this.exit('double tap, hub silent'); }, DOUBLE_TAP_REPLY_MS);
  }
  private clearDoubleTap() { if (this.doubleTapTimer) { clearTimeout(this.doubleTapTimer); this.doubleTapTimer = null; } }

  gesture(g: Exclude<Gesture, 'double_click'>, item?: number) {
    this.dbg(`gesture ${g}${item !== undefined ? ' ' + item : ''}`);
    this.sendJson(g === 'menu' ? { type: 'gesture', gesture: g, item } : { type: 'gesture', gesture: g });
  }
}
