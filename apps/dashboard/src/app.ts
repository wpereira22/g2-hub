// Dashboard for Even Realities G2: a thin client. The hub renders every screen and this app draws it: text containers
// (one of them takes the touch events), optionally a firmware list and up to four gray image tiles. It forwards
// gestures, menu picks and held-press microphone audio. The hub decides what every input means
// (including double tap = back / exit); this app never acts on content itself.
//
// This is the published, reduced version: the original also merged in screens drawn on the phone (a run tracker and
// screens fed by other apps on the same phone). Those parts were cut; the connection, pairing, drawing and input code
// below is unchanged.
import {
  waitForEvenAppBridge, OsEventTypeList, AudioInputSource,
  TextContainerProperty, TextContainerUpgrade, ImageContainerProperty, ImageRawDataUpdate,
  CreateStartUpPageContainer, RebuildPageContainer, MenuContainerProperty, MenuItemProperty,
  StartUpPageCreateResult,
  type EvenAppBridge, type EvenHubEvent, ListContainerProperty, ListItemContainerProperty } from '@evenrealities/even_hub_sdk';

// The public address (for example Tailscale Funnel: works on any network without Tailscale on the phone) first, the
// tailnet one as fallback. The token travels in the WebSocket subprotocol header ("t.<token>"), never in the URL.
// Set both in .env (see .env.example) and list the same hosts in app.json's whitelist.
export const PUBLIC_HUB = (import.meta.env.VITE_DASH_PUBLIC_HUB as string | undefined) || 'https://your-hub.example.ts.net:10000';
export const TAILNET_HUB = (import.meta.env.VITE_DASH_TAILNET_HUB as string | undefined) || 'https://your-hub.example.ts.net:9447';
export const DEFAULT_HUB = PUBLIC_HUB;
export const BUILD = 'dashboard-1.4.4-public';
const KEY_TOKEN = 'dashboard.token';
const KEY_HUB = 'dashboard.hub';
const KEY_CID = 'dashboard.cid';
export const BAKED_TOKEN: string = (import.meta.env.VITE_DASH_TOKEN as string | undefined) || '';
const TEXT_ID = 1, TEXT_NAME = 'main';

const START_TEXT = 'Dashboard\n\nConnecting...';
// 0.9.3: no token is baked in. The first run pairs over Tailscale (the hub checks it is the tailnet owner's own device), stores its
// token on this phone only, and from then on works anywhere through the public address.
const SETUP_TEXT = 'Dashboard  ·  one-time setup\n\nTurn on Tailscale on your phone\nand keep Dashboard open.\n\nIt pairs by itself, then works\nwithout Tailscale.';
const OFFLINE_TEXT = "Dashboard\n\nCan't reach your Mac\n\nCheck your phone has internet. Retrying...";
// Quiet reconnect (0.3.0): a dropped socket keeps the last screen and reconnects at once; the offline screen appears only
// after OFFLINE_AFTER_MS without a connection. A heartbeat finds dead sockets the phone never reported.
// 1.1.1: ping every 5 s, a socket silent for 12 s is replaced (was 15 s / 40 s: a silent drop could hide posts for ~55 s).
const OFFLINE_AFTER_MS = 15000, PING_MS = 5000, DEAD_MS = 12000;

// Dev server only (import.meta.env.DEV is false in packaged builds, so this is stripped):
// ?bridge=<hub url>&token=<tok> pre-pairs the simulator, ?dryrun=1 asks the hub not to execute actions.
const params = new URLSearchParams(location.search);
export const DRY_RUN = import.meta.env.DEV && params.get('dryrun') === '1';
if (import.meta.env.DEV) {
  if (params.get('bridge')) window.localStorage.setItem(KEY_HUB, params.get('bridge')!);
  if (params.get('token')) window.localStorage.setItem(KEY_TOKEN, params.get('token')!);
}

export type Gesture = 'click' | 'scroll_up' | 'scroll_down' | 'double';
type Rect = { x: number; y: number; w: number; h: number };
type Tile = Rect & { raw: string; hash: string };
type MenuItem = { id: number; name: string };
type ExtraText = Rect & { id: number; text: string; pad?: number; border?: number; radius?: number; borderColor?: number; color?: number };
// texts: extra (non-capture) text containers, ids 2-7, only sent to clients announcing caps:['texts'].
// raw: a Canvas card drawn by Canvas's renderer (caps:['raw']): texts ids 1-8 (one capture), images ids 10-13.
type RawText = Rect & { id: number; text: string; capture?: boolean; pad?: number; color?: number; border?: number; radius?: number; borderColor?: number; vis?: number; from?: number; anchor?: number };
type RawImage = Rect & { id: number; raw: string; hash: string };
// 0.9.0: a firmware list (the glasses move the highlight themselves, smoothly); it takes the swipes and taps.
// 1.1.0: capture:false = a list drawn without focus (a panel's preview); the swipes go to a text behind it.
type RawList = Rect & { id: number; items: string[]; pad?: number; border?: number; radius?: number; borderColor?: number; itemWidth?: number; select?: boolean; capture?: boolean };
export type DashView = { type?: 'dash_view'; key: string; text: string; menu?: MenuItem[]; image?: { tiles: Tile[] }; panel?: Rect; texts?: ExtraText[]; raw?: { texts: RawText[]; images: RawImage[]; list?: RawList }; seq?: number };
// One drawable model for both view kinds.
type NText = Rect & { id: number; name: string; text: string; capture: boolean; pad: number; color?: number; border?: number; radius?: number; borderColor?: number; vis?: number; from?: number; anchor?: number };
type NImage = Rect & { id: number; name: string; raw: string; hash: string };
type NList = Rect & { id: number; name: string; items: string[]; pad: number; border: number; radius: number; borderColor: number; itemWidth: number; select: boolean; capture: boolean };
type Norm = { texts: NText[]; images: NImage[]; z: boolean; list?: NList };
const clampInt = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
type Listener = () => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function b64ToBytes(b64: string) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
function pcmBytes(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  if (typeof v === 'string') return b64ToBytes(v);
  return null;
}
// Every SDK call gets a deadline so one lost reply can't stall the render queue for good.
function deadline<T>(p: Promise<T>, ms: number, what: string): Promise<T | string> {
  return Promise.race([p, new Promise<string>((res) => setTimeout(() => res(`timeout (${what})`), ms))]);
}
// Even Hub content limits are in bytes (the simulator rejects an upgrade over 999 bytes; the docs say 1000 for
// create/rebuild and 2000 for an upgrade), so every part is kept under 990 UTF-8 bytes.
const CREATE_MAX = 990;
const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;
/** The longest prefix of s within n bytes, cut after a line break (or a space) near the end when there is one. */
const cutAt = (s: string, n: number) => {
  if (bytes(s) <= n) return s;
  let lo = 0, hi = Math.min(s.length, n);
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bytes(s.slice(0, m)) <= n) lo = m; else hi = m - 1; }
  if (lo > 0 && /[\uD800-\uDBFF]/.test(s[lo - 1])) lo--; // never split a surrogate pair
  const nl = s.lastIndexOf('\n', lo - 1); if (nl > lo * 0.6) return s.slice(0, nl + 1);
  const sp = s.lastIndexOf(' ', lo - 1); if (sp > lo * 0.8) return s.slice(0, sp + 1);
  return s.slice(0, lo);
};
const cleanText = (t: string) => (t || '').replace(/\n+$/, '') || ' '; // never end with "\n" (scrollbar)
function bytesToB64(b: Uint8Array) { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }

export class DashboardApp {
  bridge: EvenAppBridge | null = null;
  hub = DEFAULT_HUB;
  hubs: string[] = [PUBLIC_HUB, TAILNET_HUB];
  token = '';
  text = START_TEXT;       // what the glasses show (mirrored on the phone)
  status = 'Starting...';
  connected = false;
  talking = false;
  private ws: WebSocket | null = null;
  private retry = 300;
  private cid = '';
  private lastMsg = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private offlineTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<Listener>();
  private logQueue: string[] = [];

  // render state: one SDK operation at a time, the newest view wins
  private layoutKey = '';
  private shownText = new Map<number, string>([[TEXT_ID, START_TEXT]]); // content currently in each text container
  private tileHash = new Map<number, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private forceText = false;
  private lastEvt = { sig: '', t: 0 };
  private lastTouch = 0; // 0.9.2: last swipe / tap / list move, so a hold mid-scroll never opens the mic
  private holdIgnored = false;
  private lastView: DashView | null = null;

  onChange(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private changed() { for (const fn of this.listeners) fn(); }

  /** Status line on the phone and, when connected, in the hub log. */
  log(msg: string) {
    console.log('[dashboard]', msg);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'log', msg: msg.slice(0, 500) }));
    else { this.logQueue.push(msg.slice(0, 500)); if (this.logQueue.length > 50) this.logQueue.shift(); }
  }

  // ---------- startup ----------
  async start() {
    try {
      this.bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no Even app bridge')), 6000)),
      ]);
    } catch (e) { console.warn('[dashboard]', String(e)); this.bridge = null; }
    const saved = (await this.read(KEY_HUB)).replace(/\/$/, '');   // a custom hub (simulator/dev) is used alone
    this.hubs = saved && saved !== PUBLIC_HUB && saved !== TAILNET_HUB ? [saved] : [PUBLIC_HUB, TAILNET_HUB];
    this.hub = this.hubs[0];
    // The token baked into the build (VITE_DASH_TOKEN) always wins: pairing is retired, so a stale paired token can't
    // lock the app out. A random client id lets the hub resume the same screen after a reconnect.
    this.token = BAKED_TOKEN || (await this.read(KEY_TOKEN));
    this.cid = await this.read(KEY_CID);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(this.cid)) { this.cid = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join(''); await this.write(KEY_CID, this.cid); }
    if (this.bridge) {
      // createStartUpPageContainer works once per launch; fall back to rebuild if it does not succeed.
      const page = this.pageFor({ key: 'start', text: START_TEXT });
      let created: unknown = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
      if (created !== StartUpPageCreateResult.success) created = `create=${String(created)} rebuild=${String(await this.bridge.rebuildPageContainer(new RebuildPageContainer(page)))}`;
      this.layoutKey = this.layoutOf({ key: 'start', text: START_TEXT });
      this.shownText = new Map([[TEXT_ID, START_TEXT]]);
      this.log(`startup page: ${String(created)}`);
      this.bridge.onEvenHubEvent((ev) => this.onEvent(ev));
    }
    if (this.token) this.connect();
    else void this.setup();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.resume(); });
    if (typeof window !== 'undefined') { window.addEventListener('online', () => this.resume()); window.addEventListener('pageshow', () => this.resume()); }
    this.changed();
  }

  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  /** Draw a view the hub sent. */
  private onHubView(v: DashView) { void this.render(v); }

  // ---------- one-time setup: pair over the tailnet ----------
  async setup() {
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = null; }
    if (this.token) return;
    let why = 'Waiting for Tailscale...';
    try {
      const r = await fetch(`${TAILNET_HUB}/dash/pair/tailnet`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok && typeof j.token === 'string' && j.token.length >= 32) {
        this.token = j.token; await this.write(KEY_TOKEN, this.token);
        this.log('paired over the tailnet'); this.retry = 300; this.connect(); this.changed(); return;
      }
      why = String(j.error || `Hub said ${r.status}`).slice(0, 80);
    } catch { /* Tailscale off: keep waiting */ }
    this.showLocal(`${SETUP_TEXT}\n\n${why}`, `Setup: ${why}`);
    this.changed();
    this.setupTimer = setTimeout(() => void this.setup(), 15000);
  }

  // ---------- storage ----------
  async read(key: string): Promise<string> {
    try { const v = this.bridge ? await this.bridge.getLocalStorage(key) : ''; if (v) return v; } catch { /* fall through */ }
    try { return window.localStorage.getItem(key) || ''; } catch { return ''; }
  }
  async write(key: string, value: string) {
    try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
    try { if (this.bridge) await this.bridge.setLocalStorage(key, value); } catch { /* ignore */ }
  }

  // ---------- pairing (phone page) ----------
  private async post(path: string, body: object) {
    // text/plain keeps this a simple request (no CORS preflight).
    const r = await fetch(this.hub.replace(/\/$/, '') + path, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  async pairStart(hub: string) {
    this.hub = hub.trim().replace(/\/$/, '') || DEFAULT_HUB; await this.write(KEY_HUB, this.hub);
    const j = await this.post('/dash/pair/start', {});
    return String(j.where || 'shown');
  }
  async pairFinish(code: string) {
    const j = await this.post('/dash/pair/finish', { code });
    if (!j.token) throw new Error('hub returned no token');
    this.token = j.token; await this.write(KEY_TOKEN, this.token);
    this.retry = 300; this.connect(); this.changed();
  }
  async forget() {
    this.token = ''; await this.write(KEY_TOKEN, '');
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    const ws = this.ws; this.ws = null; try { ws?.close(); } catch { /* ignore */ }
    this.connected = false; this.stopMic();
    if (BAKED_TOKEN) { this.token = BAKED_TOKEN; this.retry = 300; this.connect(); this.changed(); return; }
    void this.setup();
  }

  // ---------- hub connection ----------
  connect() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (!this.token) return;
    const old = this.ws; this.ws = null; try { old?.close(); } catch { /* ignore */ }
    const base = this.hub.replace(/^http/, 'ws').replace(/\/$/, '');
    const url = `${base}/glasses?app=dashboard${DRY_RUN ? '&dryrun=1' : ''}`;
    if (!this.connected) { this.status = 'Connecting...'; this.changed(); }
    let opened = false;
    const ws = new WebSocket(url, ['dash.v1', `t.${this.token}`]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const openTimer = setTimeout(() => { if (ws.readyState === WebSocket.CONNECTING) ws.close(); }, 8000);
    ws.onopen = () => {
      clearTimeout(openTimer);
      if (this.ws !== ws) return;
      opened = true;
      this.retry = 300; this.connected = true; this.status = DRY_RUN ? 'Connected (dry run)' : 'Connected';
      if (this.offlineTimer) { clearTimeout(this.offlineTimer); this.offlineTimer = null; }
      this.lastMsg = Date.now();
      ws.send(JSON.stringify({ type: 'hello', app: 'dashboard', build: BUILD, dryRun: DRY_RUN, caps: ['texts', 'raw', 'list'], cid: this.cid }));
      if (this.pingTimer) clearInterval(this.pingTimer);
      let lastTick = Date.now();
      this.pingTimer = setInterval(() => {
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        // 1.1.1: a tick far later than PING_MS means this WebView was asleep (phone or simulator held its timers), not
        // that the socket died: messages may still be queued. Give it one more round, and ask the hub to redraw now.
        const now = Date.now(), gap = now - lastTick; lastTick = now;
        if (gap > 2 * PING_MS) { this.lastMsg = Math.max(this.lastMsg, now - PING_MS); this.log(`app timers held for ${Math.round(gap / 1000)} s; redrawing`); this.sendJson({ type: 'foreground' }); }
        if (Date.now() - this.lastMsg > DEAD_MS) { this.log('no reply from the hub for 12 s; reconnecting'); try { ws.close(); } catch { /* ignore */ } return; }
        try { ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch { /* ignore */ }
      }, PING_MS);
      while (this.logQueue.length) ws.send(JSON.stringify({ type: 'log', msg: this.logQueue.shift() }));
      this.changed();
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      if (typeof e.data !== 'string') return;
      let msg: { type?: string; state?: string; text?: unknown };
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'dash_view' && typeof msg.text === 'string') {
        this.onHubView(msg as unknown as DashView);
        // 1.1.1: tell the hub when this view is on the glasses (it can time a push end to end); a superseded view is not acked
        const seq = (msg as { seq?: unknown }).seq, mine = this.seq;
        if (Number.isInteger(seq)) void this.queue.then(() => { if (this.seq === mine) this.sendJson({ type: 'shown', seq }); });
      }
      else if (msg.type === 'dash_redraw') this.layoutKey = '';
      else if (msg.type === 'dash_exit') { this.stopMic(); void this.bridge?.shutDownPageContainer(1); }
      else if (msg.type === 'remote_ptt') { if (msg.state === 'start') void this.startMic(); else this.stopMic(); }
    };
    ws.onclose = () => {
      clearTimeout(openTimer);
      if (this.ws !== ws) return;
      this.connected = false; this.stopMic();
      if (!opened && this.hubs.length > 1) { const i = this.hubs.indexOf(this.hub); this.hub = this.hubs[(i + 1) % this.hubs.length]; this.retry = Math.min(this.retry, 1000); }
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      // Keep the current screen; only a long outage replaces it with the offline screen.
      this.status = 'Reconnecting...'; this.changed();
      if (!this.offlineTimer) this.offlineTimer = setTimeout(() => { this.offlineTimer = null; if (!this.connected) this.showLocal(OFFLINE_TEXT, "Can't reach your Mac mini. Retrying..."); }, OFFLINE_AFTER_MS);
      this.retryTimer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 10000);
    };
    ws.onerror = () => { /* onclose follows */ };
  }
  /** 1.1.1: back from the background (Even app or WebView) or the network came back: resync now, not at the next poll.
   *  A socket silent for longer than two pings is replaced at once (no backoff); a live one asks the hub to redraw. */
  resume() {
    if (!this.token) return;
    if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastMsg > 2 * PING_MS - 1000) { this.retry = 300; this.connect(); return; }
    if (this.sendJson({ type: 'foreground' })) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) { this.retry = 300; this.connect(); }
  }
  private sendJson(o: object) { if (this.ws?.readyState === WebSocket.OPEN) { this.ws.send(JSON.stringify(o)); return true; } return false; }

  // ---------- rendering ----------
  private shownOffline() { return this.lastView?.key === 'local'; }
  private showLocal(text: string, status: string) {
    this.status = status;
    void this.render({ key: 'local', text });
  }

  /** Both view kinds become one list of text and image containers. */
  private norm(v: DashView): Norm {
    if (v.raw && Array.isArray(v.raw.texts) && v.raw.texts.length) {
      const seen = new Set<number>(); const texts: NText[] = []; const images: NImage[] = [];
      for (const t of v.raw.texts) {
        const id = clampInt(t.id, 1, 8, 0); if (!id || seen.has(id) || texts.length >= 8) continue; seen.add(id);
        const x = clampInt(t.x, 0, 575, 0), y = clampInt(t.y, 0, 287, 0);
        texts.push({ id, name: `t${id}`, x, y, w: clampInt(t.w, 1, 576 - x, 576 - x), h: clampInt(t.h, 1, 288 - y, 288 - y), text: cleanText(String(t.text ?? '')),
          capture: t.capture === true, pad: clampInt(t.pad, 0, 32, 4), color: t.color === undefined ? undefined : clampInt(t.color, 0, 4, 4),
          // 0.3.0 glass panels: a rounded, lit border drawn by the firmware (no image bytes)
          border: t.border === undefined ? undefined : clampInt(t.border, 0, 5, 0), radius: t.radius === undefined ? undefined : clampInt(t.radius, 0, 10, 0), borderColor: t.borderColor === undefined ? undefined : clampInt(t.borderColor, 0, 15, 15),
          // 0.9.8 scrolling text: lines visible at once, and a hub-chosen first line (applied once per anchor number)
          vis: t.vis === undefined ? undefined : clampInt(t.vis, 1, 20, 7), from: t.from === undefined ? undefined : clampInt(t.from, 0, 100000, 0), anchor: t.anchor === undefined ? undefined : clampInt(t.anchor, 0, 2e9, 0) });
      }
      const L = v.raw.list;
      let list: NList | undefined;
      if (L && Array.isArray(L.items) && L.items.length) {
        const x = clampInt(L.x, 0, 575, 0), y = clampInt(L.y, 0, 287, 0);
        list = { id: clampInt(L.id, 20, 29, 20), name: 'list', x, y, w: clampInt(L.w, 20, 576 - x, 576 - x), h: clampInt(L.h, 20, 288 - y, 288 - y),
          items: L.items.slice(0, 20).map((i) => cutAt(cleanText(String(i ?? '')).replace(/\n/g, ' '), 63) || ' '), pad: clampInt(L.pad, 0, 32, 4),
          border: clampInt(L.border ?? 0, 0, 5, 0), radius: clampInt(L.radius ?? 0, 0, 10, 0), borderColor: clampInt(L.borderColor ?? 15, 0, 15, 15),
          itemWidth: clampInt(L.itemWidth ?? 0, 0, 576, 0), select: L.select !== false, capture: L.capture !== false };
      }
      if (texts.length) {
        if (list?.capture) texts.forEach((t) => (t.capture = false));
        else if (texts.filter((t) => t.capture).length !== 1) { texts.forEach((t) => (t.capture = false)); texts[0].capture = true; }
        for (const im of v.raw.images || []) {
          const id = clampInt(im.id, 10, 13, 0); if (!id || seen.has(id) || typeof im.raw !== 'string' || images.length >= 4) continue; seen.add(id);
          images.push({ id, name: `img${id}`, x: clampInt(im.x, 0, 556, 0), y: clampInt(im.y, 0, 268, 0), w: clampInt(im.w, 20, 288, 20), h: clampInt(im.h, 20, 144, 20), raw: im.raw, hash: String(im.hash ?? '') });
        }
        return { texts, images, z: true, list };
      }
    }
    const tiles = v.image?.tiles?.slice(0, 4) || [];
    const ex = (v.texts || []).filter((t) => t.id >= 2 && t.id <= 7).slice(0, 6);
    const content = cleanText(v.text);
    if ((!tiles.length && !ex.length) || !v.panel) {
      return { texts: [{ id: TEXT_ID, name: TEXT_NAME, x: 0, y: 0, w: 576, h: 288, text: content, capture: true, pad: 4 }], images: [], z: false };
    }
    const p = v.panel;
    return {
      texts: [{ id: TEXT_ID, name: TEXT_NAME, x: p.x, y: p.y, w: p.w, h: p.h, text: content, capture: true, pad: 4 },
        ...ex.map((t) => ({ id: t.id, name: `t${t.id}`, x: t.x, y: t.y, w: t.w, h: t.h, text: cleanText(t.text), capture: false, pad: t.pad === undefined ? 4 : clampInt(t.pad, 0, 32, 4),
          // 0.7.0: an extra text may be a lit card (firmware border), like the glass panel
          ...(t.border ? { border: clampInt(t.border, 0, 5, 0), radius: clampInt(t.radius ?? 0, 0, 10, 0), borderColor: clampInt(t.borderColor ?? 15, 0, 15, 15) } : {}), ...(t.color !== undefined ? { color: clampInt(t.color, 0, 4, 4) } : {}) }))],
      images: tiles.map((t, i) => ({ id: 10 + i, name: `img${i}`, x: t.x, y: t.y, w: t.w, h: t.h, raw: t.raw, hash: t.hash })),
      z: false,
    };
  }
  private layoutOf(v: DashView) {
    const n = this.norm(v);
    return JSON.stringify([n.z, n.texts.map((t) => [t.id, t.name, t.x, t.y, t.w, t.h, t.capture ? 1 : 0, t.pad, t.color ?? 4, t.border ?? 0, t.radius ?? 0, t.borderColor ?? 0]), n.images.map((i) => [i.id, i.name, i.x, i.y, i.w, i.h]), (v.menu || []).slice(0, 10), n.list ? [n.list.id, n.list.x, n.list.y, n.list.w, n.list.h, n.list.border, n.list.items, n.list.capture ? 1 : 0, n.list.select ? 1 : 0] : 0]);
  }

  private pageFor(v: DashView) {
    const menu = (v.menu || []).slice(0, 10);
    const menuObject = menu.length
      ? { menuObject: new MenuContainerProperty({ menuItems: menu.map((m) => new MenuItemProperty({ itemID: m.id, itemName: m.name })) }) }
      : {};
    const n = this.norm(v);
    // Raw (Canvas) views stack images behind texts; zOrderIndex is all-or-none per page.
    const imageObject = n.images.map((im, i) => new ImageContainerProperty({ xPosition: im.x, yPosition: im.y, width: im.w, height: im.h, containerID: im.id, containerName: im.name, ...(n.z ? { zOrderIndex: 1 + i } : {}) }));
    const textObject = n.texts.map((t, i) => new TextContainerProperty({ xPosition: t.x, yPosition: t.y, width: t.w, height: t.h, containerID: t.id, containerName: t.name, content: this.shownFor(t),
      isEventCapture: t.capture ? 1 : 0, paddingLength: t.pad, borderWidth: t.border ?? 0, ...(t.border ? { borderColor: t.borderColor ?? 15, borderRadius: t.radius ?? 0 } : {}), ...(n.z ? { zOrderIndex: 10 + i } : {}), ...(t.color !== undefined ? { textColor: t.color } : {}) }));
    const L = n.list;
    const listObject = L ? [new ListContainerProperty({ xPosition: L.x, yPosition: L.y, width: L.w, height: L.h, containerID: L.id, containerName: L.name, paddingLength: L.pad, isEventCapture: L.capture ? 1 : 0,
      borderWidth: L.border, ...(L.border ? { borderColor: L.borderColor, borderRadius: L.radius } : {}), ...(n.z ? { zOrderIndex: 30 } : {}),
      itemContainer: new ListItemContainerProperty({ itemCount: L.items.length, itemWidth: L.itemWidth, isItemSelectBorderEn: L.select ? 1 : 0, itemName: L.items }) })] : [];
    return { containerTotalNum: imageObject.length + textObject.length + listObject.length, ...(imageObject.length ? { imageObject } : {}), textObject, ...(listObject.length ? { listObject } : {}), ...menuObject };
  }

  private enqueue(fn: () => Promise<unknown>) {
    this.queue = this.queue.then(fn, fn).catch((err) => this.log('render error: ' + String(err)));
    return this.queue;
  }

  render(v: DashView) {
    const mySeq = ++this.seq;
    this.lastView = v;
    const n0 = this.norm(v);
    const cap = n0.texts.find((t) => t.capture) || n0.texts[0];
    this.text = [cap.text, ...n0.texts.filter((t) => t !== cap).map((t) => t.text)].join('\n\n'); // phone mirror
    this.changed();
    if (!this.bridge) return Promise.resolve();
    return this.enqueue(async () => {
      if (mySeq !== this.seq) return; // a newer view arrived while waiting
      const key = this.layoutOf(v);
      const n = this.norm(v);
      if (key !== this.layoutKey) { await this.rebuild(v, n, key, mySeq, 'layout'); return; }
      const force = this.forceText; this.forceText = false;
      for (const t of n.texts) {
        const old = this.shownText.get(t.id) ?? '';
        if ((this.shownFor(t) === old && !force) || mySeq !== this.seq) continue;
        const ok = await this.sendText(t, old, force);
        if (ok !== true) { this.log(`text ${t.id} upgrade ${String(ok)}; rebuilding`); await this.rebuild(v, n, key, mySeq, 'upgrade failed'); return; }
      }
      if (n.images.length) await this.sendTiles(v, n, mySeq, false);
    });
  }

  // 0.7.0 continuous scrolling, reworked in 0.9.8. A long text lives in ONE firmware-scrolled container and the glasses
  // scroll it smoothly line by line. A container holds under 1000 bytes and every content change puts the firmware's
  // scroll back at the top of the container, so a longer text is shown through a window of whole lines:
  //  - at the bottom edge the next window starts with exactly the lines on screen, so the swap draws the same picture
  //    and reading carries on (0.9.7 carried ~3 lines, so the text jumped by half a screen);
  //  - at the top edge the window moves up half a screen (0.9.7 jumped to ~900 bytes earlier, a full-screen jump);
  //  - the hub may anchor the window (from = first line, applied once per anchor number), e.g. a chat opens on its
  //    newest lines; otherwise text that grows at the end keeps its place;
  //  - the hub hears {type:'flow', atEnd} when the wearer reaches the end of the text or scrolls up from it.
  private win = new Map<number, { full: string; lines: string[]; start: number; anchor?: number; atEnd: boolean }>();
  private visOf(t: NText) { return t.vis ?? Math.max(1, Math.floor((t.h - 2 * t.pad - 2 * (t.border ?? 0)) / 27)); }
  /** Lines from `start` that fit one container: the shown text and the line after it. */
  private windowOf(w: { lines: string[]; start: number }) {
    let n = 0, end = w.start;
    while (end < w.lines.length) { const b = bytes(w.lines[end]) + (end > w.start ? 1 : 0); if (end > w.start && n + b > CREATE_MAX) break; n += b; end++; }
    const text = w.lines.slice(w.start, end).join('\n');
    return { text: cleanText(bytes(text) > CREATE_MAX ? cutAt(text, CREATE_MAX) : text), end };
  }
  private shownFor(t: NText): string {
    if (bytes(t.text) <= CREATE_MAX && t.from === undefined) { this.win.delete(t.id); return t.text; }
    let w = this.win.get(t.id);
    if (!w || w.full !== t.text || (t.anchor !== undefined && t.anchor !== w.anchor)) {
      const lines = t.text.split('\n');
      let start = 0;
      if (t.anchor !== undefined && (!w || t.anchor !== w.anchor)) start = t.from ?? 0;               // a new anchor from the hub
      else if (w && (t.anchor !== undefined || t.text.startsWith(w.lines.slice(0, w.start).join('\n')))) start = w.start; // same place
      start = Math.max(0, Math.min(start, lines.length - 1));
      w = { full: t.text, lines, start, anchor: t.anchor, atEnd: start + this.visOf(t) >= lines.length };
      this.win.set(t.id, w);
    }
    return this.windowOf(w).text;
  }
  private flowState(w: { atEnd: boolean }, atEnd: boolean) { if (w.atEnd !== atEnd) { w.atEnd = atEnd; this.sendJson({ type: 'flow', atEnd }); } }
  /** Move the capture container's window; true when it moved (the swipe is then used up here). */
  private slide(dir: 1 | -1): boolean {
    const v = this.lastView; if (!v) return false;
    const n = this.norm(v), t = n.texts.find((x) => x.capture); if (!t) return false;
    const w = this.win.get(t.id); if (!w || w.full !== t.text) return false;
    const vis = this.visOf(t);
    if (dir === 1) {
      const { end } = this.windowOf(w);
      if (end >= w.lines.length) { this.flowState(w, true); return false; } // the real end: the hub hears scroll_down
      w.start = Math.max(w.start + 1, end - vis);                               // the lines on screen stay where they are
    } else {
      if (w.start <= 0) return false;
      w.start = Math.max(0, w.start - Math.max(2, Math.ceil(vis / 2)));
      this.flowState(w, false);
    }
    void this.enqueue(async () => { const old = this.shownText.get(t.id) ?? ''; await this.sendText(t, old, true); });
    return true;
  }
  private async sendText(t: NText, old: string, force = false): Promise<unknown> {
    const content = this.shownFor(t);
    if (content === old && !force) return true;
    const ok = await deadline(this.bridge!.textContainerUpgrade(new TextContainerUpgrade({ containerID: t.id, containerName: t.name, contentOffset: 0, contentLength: old.length, content })), 4000, `text ${t.id}`).catch((err) => 'error: ' + String(err));
    if (ok === true) this.shownText.set(t.id, content);
    return ok;
  }

  private async rebuild(v: DashView, n: Norm, key: string, mySeq: number, why: string) {
    let ok = await deadline(this.bridge!.rebuildPageContainer(new RebuildPageContainer(this.pageFor(v))), 6000, 'rebuild');
    if (ok !== true && mySeq === this.seq) { await sleep(200); ok = await deadline(this.bridge!.rebuildPageContainer(new RebuildPageContainer(this.pageFor(v))), 4000, 'rebuild retry'); }
    this.layoutKey = ok === true ? key : '';
    this.shownText = new Map(n.texts.map((t) => [t.id, this.shownFor(t)]));
    this.tileHash = new Map();
    if (ok !== true) this.log(`rebuild (${why}) for ${v.key}: ${String(ok)}`);
    if (n.images.length) { await sleep(250); await this.sendTiles(v, n, mySeq, true); }
  }

  private async sendTiles(v: DashView, n: Norm, mySeq: number, all: boolean) {
    const results: string[] = [];
    const t0 = Date.now();
    let sent = 0;
    for (const im of n.images) {
      if (!all && this.tileHash.get(im.id) === im.hash) { results.push('same'); continue; }
      let r = '';
      for (let attempt = 0; attempt < 4; attempt++) {
        if (mySeq !== this.seq) return; // superseded: the next view re-checks every tile
        try {
          r = String(await deadline(this.bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: im.id, containerName: im.name, imageData: b64ToBytes(im.raw) })), 8000, 'image'));
        } catch (err) { r = 'error: ' + String(err); }
        if (r === 'success' || r === 'imageSizeInvalid') break;
        await sleep(300 * (attempt + 1));
      }
      sent++;
      results.push(r);
      if (r === 'success') this.tileHash.set(im.id, im.hash); else this.tileHash.delete(im.id);
    }
    if (sent) {
      this.sendJson({ type: 'image_ack', key: v.key, results });
      this.log(`tiles for ${v.key}: ${results.join(',')} (${sent} sent) in ${Date.now() - t0} ms`);
    }
  }

  // ---------- input ----------
  private onEvent(ev: EvenHubEvent) {
    const audio = ev.audioEvent as { audioPcm?: unknown } | undefined;
    if (audio) {
      if (!this.talking || this.ws?.readyState !== WebSocket.OPEN) return;
      const pcm = pcmBytes(audio.audioPcm);
      if (pcm && pcm.length) { try { this.ws.send(new Uint8Array(pcm)); } catch { /* ignore */ } }
      return;
    }
    const menu = (ev as { menuItemClickEvent?: { itemID?: number } }).menuItemClickEvent;
    if (menu && menu.itemID) { this.sendJson({ type: 'menu', itemID: menu.itemID }); return; }
    const src = ev.textEvent || ev.listEvent || ev.sysEvent;
    if (!src) return;
    if (ev.listEvent) { // 0.9.0: firmware list: the highlight moved (or was tapped); tell the hub which row
      const le = ev.listEvent as { currentSelectItemIndex?: number; eventType?: number };
      const idx = Number(le.currentSelectItemIndex ?? 0), et = le.eventType ?? OsEventTypeList.CLICK_EVENT;
      if (et !== OsEventTypeList.LONG_PRESS_EVENT && et !== OsEventTypeList.LONG_PRESS_RELEASE_EVENT) this.lastTouch = Date.now();
      if (et === OsEventTypeList.CLICK_EVENT) { this.sendJson({ type: 'gesture', gesture: 'click', index: idx }); return; }
      if (et === OsEventTypeList.DOUBLE_CLICK_EVENT) { this.gesture('double'); return; }
      if (et !== OsEventTypeList.LONG_PRESS_EVENT && et !== OsEventTypeList.LONG_PRESS_RELEASE_EVENT) {
        this.sendJson({ type: 'list_sel', index: idx, event: et });
        if (et === OsEventTypeList.SCROLL_TOP_EVENT || et === OsEventTypeList.SCROLL_BOTTOM_EVENT) this.log(`list edge ${et} at ${idx}`);
        return;
      }
    }
    const t = src.eventType ?? OsEventTypeList.CLICK_EVENT; // protobuf drops the zero value (CLICK)
    // Firmware can deliver the same event twice ~50-100 ms apart: drop repeats within 400 ms,
    // but never drop a long-press release (the mic must always stop).
    const now = Date.now(), sig = String(t);
    if (t !== OsEventTypeList.LONG_PRESS_RELEASE_EVENT && sig === this.lastEvt.sig && now - this.lastEvt.t < 400) return;
    this.lastEvt = { sig, t: now };
    switch (t) {
      case OsEventTypeList.FOREGROUND_EXIT_EVENT:
      case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      case OsEventTypeList.SYSTEM_EXIT_EVENT:
        this.stopMic(); return;
      case OsEventTypeList.FOREGROUND_ENTER_EVENT:
        // Re-send the current text (the firmware may have dropped it while we were away).
        this.forceText = true; if (this.lastView) void this.render(this.lastView);
        this.resume();
        return;
      case OsEventTypeList.LONG_PRESS_EVENT:
        // 0.9.2: a hold that starts within 1 s of a swipe or tap is the ring held while scrolling: no mic.
        if (now - this.lastTouch < 1000) { this.holdIgnored = true; this.log(`hold ignored ${now - this.lastTouch} ms after a swipe or tap`); return; }
        this.holdIgnored = false; void this.startMic(); return;
      case OsEventTypeList.LONG_PRESS_RELEASE_EVENT: this.holdIgnored = false; this.stopMic(); return;
      case OsEventTypeList.DOUBLE_CLICK_EVENT: this.lastTouch = now; this.gesture('double'); return;
      case OsEventTypeList.SCROLL_TOP_EVENT: this.lastTouch = now; if (!this.slide(-1)) this.gesture('scroll_up'); return;
      case OsEventTypeList.SCROLL_BOTTOM_EVENT: this.lastTouch = now; if (!this.slide(1)) this.gesture('scroll_down'); return;
      case OsEventTypeList.CLICK_EVENT: this.lastTouch = now; this.gesture('click'); return;
    }
  }

  gesture(g: Gesture) {
    if (this.sendJson({ type: 'gesture', gesture: g })) return;
    // Not connected and waiting on a backoff timer (phones and the simulator may hold timers back): a touch reconnects
    // now. The gesture itself is not replayed; the hub resumes the screen it had.
    if (this.token && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) { this.retry = 300; this.connect(); }
    // Not connected: during a short drop gestures are ignored (the hub resumes the same screen); once the offline
    // screen is up, double tap still opens the exit dialog.
    if (g === 'double' && this.shownOffline()) { this.stopMic(); void this.bridge?.shutDownPageContainer(1); }
  }

  async startMic() {
    if (this.talking || this.ws?.readyState !== WebSocket.OPEN) return;
    this.talking = true;
    this.sendJson({ type: 'ptt', state: 'start' });
    try { await this.bridge?.audioControl(true, AudioInputSource.Glasses); } catch (e) { this.log('mic on failed: ' + String(e)); }
    this.changed();
  }
  stopMic() {
    if (!this.talking) return;
    this.talking = false;
    void this.bridge?.audioControl(false).catch(() => { /* ignore */ });
    this.sendJson({ type: 'ptt', state: 'stop' });
    this.changed();
  }
}