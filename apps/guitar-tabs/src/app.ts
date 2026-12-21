// Guitar Tabs for Even Realities G2: a song library, voice search (via your own hub) and a
// continuously scrolling tab player.
// Three text containers: a one-line header (status), a playhead line, and an 8-line body that also captures input.
import { waitForEvenAppBridge, OsEventTypeList, AudioInputSource, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { BODY_LINES, MAX_W, blockAt, buildScroll, fit, padTo, playheadX, textW, topAt, type Scroll, type Song } from './layout.ts';
import { BUILTIN } from './songs.ts';

const HEADER = { id: 1, name: 'hdr' };
const BODY = { id: 2, name: 'body' };
const CURSOR = { id: 3, name: 'cur' };
const LINE_H = 27;
export const SPEED_MIN = 0.25, SPEED_MAX = 3, SPEED_STEP = 0.05;
const SPEED_MODE_IDLE_MS = 5000;
const MAX_LISTEN_MS = 12000;
const MAX_PCM = 16000 * 2 * 15;
// Your hub's address: set VITE_TABS_HUB in .env (see .env.example) and list the same host in app.json's whitelist.
export const DEFAULT_HUB = (import.meta.env.VITE_TABS_HUB as string | undefined) || 'https://your-hub.example.ts.net:9447';

export interface Settings { countIn: boolean; loop: boolean; keepAlive: boolean; playhead: boolean; speeds: Record<string, number> }
export interface Result { id: string; title: string; artist: string; type: string; rating: number | null; votes: number; url: string }
export type Gesture = 'tap' | 'double' | 'next' | 'prev' | 'hold' | 'release';
type Listener = () => void;

export class TabsApp {
  bridge: EvenAppBridge | null = null;
  songs: Song[] = [];
  userSongs: Song[] = [];
  settings: Settings = { countIn: true, loop: false, keepAlive: false, playhead: true, speeds: {} };
  screen: 'library' | 'results' | 'player' = 'library';
  cursor = 0;
  song: Song | null = null;
  scroll: Scroll | null = null;
  beat = 0; // position in the song, in beats
  playing = false;
  ended = false;
  speedMode = false;
  // voice search
  hub = DEFAULT_HUB;
  token = '';
  pairNote = ''; // why the Mac mini could not be reached without a code, for the phone page
  voice: 'idle' | 'listening' | 'working' = 'idle';
  notice = '';
  query = '';
  results: Result[] = [];
  resultCursor = 0;
  header = '';
  cursorLine = '';
  body = '';
  private countInUntil = 0;
  private countInBeatMs = 0;
  private t0 = 0; // wall clock at which `beat0` was the position
  private beat0 = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private speedTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private listenTimer: ReturnType<typeof setTimeout> | null = null;
  private pcm: Uint8Array[] = [];
  private pcmBytes = 0;
  private sent = { header: '\u0000', cursor: '\u0000', body: '\u0000' };
  private pumping = false;
  private lastGesture = { g: '', t: 0 };
  private listeners = new Set<Listener>();
  private imuOn = false;

  onChange(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private changed() { for (const fn of this.listeners) fn(); }

  // ---------- startup ----------
  async start() {
    this.rebuildSongs();
    try {
      this.bridge = await Promise.race([
        waitForEvenAppBridge(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no Even app bridge')), 6000)),
      ]);
    } catch (e) { console.warn('[tabs]', String(e)); this.bridge = null; }
    await this.load();
    if (!this.token) void this.pairAuto(); // no code to type: see pairAuto
    this.rebuildSongs();
    this.render();
    if (this.bridge) {
      const layout = {
        containerTotalNum: 3,
        textObject: [
          { xPosition: 0, yPosition: 0, width: 576, height: LINE_H, containerID: HEADER.id, containerName: HEADER.name, content: this.header, isEventCapture: 0, paddingLength: 0, borderWidth: 0 },
          { xPosition: 0, yPosition: LINE_H, width: 576, height: LINE_H, containerID: CURSOR.id, containerName: CURSOR.name, content: this.cursorLine || ' ', isEventCapture: 0, paddingLength: 0, borderWidth: 0 },
          { xPosition: 0, yPosition: LINE_H * 2, width: 576, height: 288 - LINE_H * 2, containerID: BODY.id, containerName: BODY.name, content: this.body, isEventCapture: 1, paddingLength: 0, borderWidth: 0 },
        ],
      } as never;
      // a page reload finds the startup page already there: rebuild it instead
      let result: unknown = await this.bridge.createStartUpPageContainer(layout);
      if (result !== 0) result = `rebuild:${await this.bridge.rebuildPageContainer(layout)}`;
      console.log('[tabs] startup page', result);
      this.sent = { header: this.header, cursor: this.cursorLine || ' ', body: this.body };
      this.bridge.onEvenHubEvent((ev) => this.onEvent(ev));
    }
    this.changed();
  }

  // ---------- storage ----------
  private async read(key: string): Promise<string> {
    try { const v = this.bridge ? await this.bridge.getLocalStorage(key) : ''; if (v) return v; } catch { /* fall through */ }
    try { return window.localStorage.getItem(key) || ''; } catch { return ''; }
  }
  private async write(key: string, value: string) {
    try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
    try { if (this.bridge) await this.bridge.setLocalStorage(key, value); } catch { /* ignore */ }
  }
  private async load() {
    try { const s = JSON.parse((await this.read('tabs.songs')) || '[]'); if (Array.isArray(s)) this.userSongs = s.filter((x) => x && typeof x.text === 'string' && typeof x.id === 'string'); } catch { /* ignore */ }
    try { Object.assign(this.settings, JSON.parse((await this.read('tabs.settings')) || '{}')); } catch { /* ignore */ }
    if (!this.settings.speeds || typeof this.settings.speeds !== 'object') this.settings.speeds = {};
    this.token = await this.read('tabs.token');
    this.hub = (await this.read('tabs.hub')) || DEFAULT_HUB;
  }
  saveSettings() { void this.write('tabs.settings', JSON.stringify(this.settings)); this.changed(); }
  private rebuildSongs() {
    this.songs = [...this.userSongs, ...BUILTIN];
    this.cursor = Math.max(0, Math.min(this.cursor, this.songs.length - 1));
  }
  saveSong(song: Song, openIt = false) {
    const i = this.userSongs.findIndex((s) => s.id === song.id);
    if (i >= 0) this.userSongs[i] = song; else this.userSongs.unshift(song);
    void this.write('tabs.songs', JSON.stringify(this.userSongs));
    this.rebuildSongs();
    if (openIt || (this.song && this.song.id === song.id)) this.open(song.id); else { this.render(); this.changed(); }
  }
  deleteSong(id: string) {
    this.userSongs = this.userSongs.filter((s) => s.id !== id);
    void this.write('tabs.songs', JSON.stringify(this.userSongs));
    if (this.song && this.song.id === id) this.toLibrary();
    this.rebuildSongs(); this.render(); this.changed();
  }

  // ---------- hub (voice search) ----------
  private async hubPost(path: string, body: unknown, raw = false): Promise<any> {
    const headers: Record<string, string> = { 'content-type': raw ? 'application/octet-stream' : 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    let r: Response;
    try {
      r = await fetch(`${this.hub.replace(/\/$/, '')}${path}`, { method: 'POST', headers, body: raw ? (body as BodyInit) : JSON.stringify(body ?? {}), signal: AbortSignal.timeout(30000) });
    } catch { throw new Error('Cannot reach the Mac mini (phone on the tailnet?)'); }
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { this.token = ''; await this.write('tabs.token', ''); throw new Error('Not connected to the Mac mini: hold again to reconnect'); } // the next hold connects again by itself
    if (!r.ok || j.ok === false) throw new Error(j.error || `hub error ${r.status}`);
    return j;
  }
  /** Connect to the Mac mini without a code. Over Tailscale the hub itself checks (with tailscaled) that this request
   *  comes from one of the tailnet owner's own devices, and only then hands this app its own token. Nothing is baked into the package. */
  async pairAuto(): Promise<boolean> {
    if (this.token) return true;
    try {
      const r = await fetch(`${this.hub.replace(/\/$/, '')}/tabs/pair/tailnet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok && typeof j.token === 'string' && j.token.length >= 20) { this.token = j.token; await this.write('tabs.token', this.token); this.pairNote = ''; this.changed(); return true; }
      this.pairNote = j.error || `The Mac mini answered ${r.status}.`;
    } catch { this.pairNote = 'The Mac mini is not reachable. Turn on Tailscale on this phone, then open Guitar Tabs again.'; }
    this.changed();
    return false;
  }
  async pairStart(hub: string) {
    this.hub = (hub || DEFAULT_HUB).trim().replace(/\/$/, ''); await this.write('tabs.hub', this.hub);
    await this.hubPost('/tabs/pair/start', {});
  }
  async pairFinish(code: string) {
    const j = await this.hubPost('/tabs/pair/finish', { code });
    this.token = j.token; await this.write('tabs.token', this.token);
    this.say('Paired: hold to search by voice'); this.changed();
  }
  async forget() { this.token = ''; await this.write('tabs.token', ''); this.changed(); }

  private say(msg: string, ms = 4000) {
    this.notice = msg;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { this.notice = ''; this.render(); this.changed(); }, ms);
    this.render(); this.changed();
  }
  async startVoice() {
    if (this.voice !== 'idle') return;
    if (!this.token && !(await this.pairAuto())) { this.say('Voice search needs Tailscale on your phone', 6000); return; }
    if (this.voice !== 'idle') return;
    if (this.playing) this.pause();
    this.voice = 'listening'; this.pcm = []; this.pcmBytes = 0; this.notice = '';
    this.render(); this.changed();
    try { await this.bridge?.audioControl(true, AudioInputSource.Glasses); } catch (e) { console.warn('[tabs] mic', String(e)); }
    if (this.listenTimer) clearTimeout(this.listenTimer);
    this.listenTimer = setTimeout(() => void this.stopVoice(), MAX_LISTEN_MS);
  }
  async stopVoice() {
    if (this.voice !== 'listening') return;
    if (this.listenTimer) clearTimeout(this.listenTimer);
    void this.bridge?.audioControl(false).catch(() => { /* ignore */ });
    this.voice = 'working'; this.notice = 'Listening done...';
    this.render(); this.changed();
    const all = new Uint8Array(this.pcmBytes);
    let o = 0; for (const c of this.pcm) { all.set(c, o); o += c.length; }
    this.pcm = []; this.pcmBytes = 0;
    try {
      const { text } = await this.hubPost('/tabs/stt', all, true);
      if (!text) { this.voice = 'idle'; this.say("Didn't catch that. Hold and say a song name."); return; }
      await this.search(text);
    } catch (e) { this.voice = 'idle'; this.say(e instanceof Error ? e.message : String(e), 6000); }
  }
  async search(q: string) {
    this.voice = 'working'; this.notice = `Searching: ${q}`; this.render(); this.changed();
    try {
      const j = await this.hubPost('/tabs/search', { q });
      this.voice = 'idle'; this.notice = '';
      this.query = j.q; this.results = j.results || []; this.resultCursor = 0;
      if (!this.results.length) { this.say(`No tabs found for "${q}"`); return; }
      this.stopClock(); this.playing = false; this.screen = 'results';
      this.render(); this.changed();
    } catch (e) { this.voice = 'idle'; this.say(e instanceof Error ? e.message : String(e), 6000); }
  }
  async loadResult(i: number) {
    const r = this.results[i];
    if (!r) return;
    const existing = this.userSongs.find((s) => s.id === `ug-${r.id}`);
    if (existing) { this.open(existing.id); return; }
    this.voice = 'working'; this.notice = `Loading ${r.title}...`; this.render(); this.changed();
    try {
      const j = await this.hubPost('/tabs/get', { url: r.url });
      this.voice = 'idle'; this.notice = '';
      this.saveSong({ id: j.id, title: String(j.title).slice(0, 60), artist: String(j.artist || '').slice(0, 40), text: String(j.text).slice(0, 60000) }, true);
    } catch (e) { this.voice = 'idle'; this.say(e instanceof Error ? e.message : String(e), 6000); }
  }

  // ---------- navigation ----------
  get speed(): number { return (this.song && this.settings.speeds[this.song.id]) || 1; }
  /** Beats per second at the current speed. */
  private get bps(): number { return this.scroll ? (this.scroll.meta.bpm * this.speed) / 60 : 1.5; }
  open(id: string) {
    const i = this.songs.findIndex((s) => s.id === id);
    if (i < 0) return;
    this.stopClock();
    this.cursor = i; this.song = this.songs[i]; this.scroll = buildScroll(this.song);
    this.beat = 0; this.playing = false; this.ended = false; this.speedMode = false; this.screen = 'player';
    this.render(); this.changed();
  }
  toLibrary() {
    this.stopClock();
    this.playing = false; this.speedMode = false; this.screen = 'library'; this.song = null; this.scroll = null;
    this.render(); this.changed();
  }
  play() {
    if (!this.scroll || this.playing) return;
    if (this.ended) { this.beat = 0; this.ended = false; }
    this.playing = true;
    const now = Date.now();
    if (this.settings.countIn && this.beat === 0) {
      this.countInBeatMs = 1000 / this.bps;
      this.countInUntil = now + this.countInBeatMs * this.scroll.meta.beatsPerBar;
    } else this.countInUntil = 0;
    this.t0 = this.countInUntil || now; this.beat0 = this.beat;
    this.setImu(true);
    this.tick();
  }
  pause() {
    if (!this.playing) return;
    this.syncBeat();
    this.playing = false; this.stopClock(); this.render(); this.changed();
  }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  private syncBeat() {
    if (!this.playing || this.countInUntil) return;
    this.beat = Math.min(this.scroll ? this.scroll.total : 0, this.beat0 + ((Date.now() - this.t0) / 1000) * this.bps);
  }
  private rebase() { this.t0 = Date.now(); this.beat0 = this.beat; }
  /** Jump to the start of the next (+1) or previous (-1) pair / line / tab system. */
  nudge(delta: number) {
    const sc = this.scroll;
    if (!sc) return;
    this.syncBeat();
    const i = blockAt(sc, this.beat), b = sc.blocks;
    let target: number;
    if (delta > 0) target = i + 1 < b.length ? b[i + 1].beat : sc.total;
    else target = this.beat - b[i].beat > Math.min(1, b[i].beats * 0.3) ? b[i].beat : b[Math.max(0, i - 1)].beat;
    this.beat = target; this.ended = false;
    if (this.playing) { this.countInUntil = 0; this.rebase(); }
    this.render(); this.changed();
  }
  setSpeed(v: number) {
    if (!this.song) return;
    this.syncBeat();
    const s = Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(v / SPEED_STEP) * SPEED_STEP));
    if (Math.abs(s - 1) < 0.001) delete this.settings.speeds[this.song.id]; else this.settings.speeds[this.song.id] = s;
    if (this.playing && !this.countInUntil) this.rebase();
    this.saveSettings(); this.render();
  }
  private enterSpeedMode() {
    this.speedMode = true;
    this.armSpeedTimer();
    this.render(); this.changed();
  }
  private armSpeedTimer() {
    if (this.speedTimer) clearTimeout(this.speedTimer);
    this.speedTimer = setTimeout(() => { this.speedMode = false; this.render(); this.changed(); }, SPEED_MODE_IDLE_MS);
  }

  // ---------- clock ----------
  private stopClock() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.countInUntil = 0; this.setImu(false); }
  /** Position comes from the wall clock, so a late or throttled timer catches up instead of drifting. */
  tick() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.playing || !this.scroll) return;
    const now = Date.now();
    if (this.countInUntil && now >= this.countInUntil) this.countInUntil = 0;
    if (!this.countInUntil) {
      this.beat = this.beat0 + ((now - this.t0) / 1000) * this.bps;
      if (this.beat >= this.scroll.total) {
        if (this.settings.loop) { this.beat = 0; this.rebase(); }
        else { this.beat = this.scroll.total; this.playing = false; this.ended = true; this.stopClock(); this.render(); this.changed(); return; }
      }
    }
    this.render(); this.changed();
    console.log('[dbg] tick', Date.now() % 100000, this.beat.toFixed(2));
    this.timer = setTimeout(() => this.tick(), 80);
  }
  private setImu(on: boolean) {
    // Optional heartbeat: IMU reports from the glasses keep waking the page if the phone throttles timers.
    if (!this.bridge || this.imuOn === (on && this.settings.keepAlive)) return;
    this.imuOn = on && this.settings.keepAlive;
    this.bridge.imuControl(this.imuOn, 500 as never).catch(() => { /* not supported: timers only */ });
  }

  // ---------- input ----------
  private onEvent(ev: EvenHubEvent) {
    if (ev.audioEvent) {
      if (this.voice !== 'listening' || this.pcmBytes >= MAX_PCM) return;
      const raw = (ev.audioEvent as { audioPcm: unknown }).audioPcm;
      const pcm = raw instanceof Uint8Array ? raw
        : Array.isArray(raw) ? Uint8Array.from(raw as number[])
        : typeof raw === 'string' ? Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)) : null;
      if (pcm && pcm.length) { this.pcm.push(new Uint8Array(pcm)); this.pcmBytes += pcm.length; }
      return;
    }
    const sys = ev.sysEvent;
    if (sys && (sys.imuData || sys.eventType === OsEventTypeList.IMU_DATA_REPORT)) { if (this.playing) this.tick(); return; }
    const src = ev.textEvent || ev.listEvent || sys;
    if (!src) return;
    const t = src.eventType;
    if (t === OsEventTypeList.FOREGROUND_EXIT_EVENT || t === OsEventTypeList.ABNORMAL_EXIT_EVENT || t === OsEventTypeList.SYSTEM_EXIT_EVENT) {
      this.pause();
      if (this.voice === 'listening') { if (this.listenTimer) clearTimeout(this.listenTimer); void this.bridge?.audioControl(false).catch(() => {}); this.voice = 'idle'; }
      return;
    }
    if (t === OsEventTypeList.FOREGROUND_ENTER_EVENT) { this.sent = { header: '\u0000', cursor: '\u0000', body: '\u0000' }; this.render(); return; }
    let g: Gesture | null = null;
    if (t === undefined || t === null || t === OsEventTypeList.CLICK_EVENT) g = 'tap'; // protobuf drops the zero value
    else if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) g = 'double';
    else if (t === OsEventTypeList.SCROLL_BOTTOM_EVENT) g = 'next';
    else if (t === OsEventTypeList.SCROLL_TOP_EVENT) g = 'prev';
    else if (t === OsEventTypeList.LONG_PRESS_EVENT) g = 'hold';
    else if (t === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) g = 'release';
    if (!g) return;
    const now = Date.now();
    if (this.lastGesture.g === g && now - this.lastGesture.t < 60) return; // same input reported twice
    this.lastGesture = { g, t: now };
    this.gesture(g);
  }
  gesture(g: Gesture) {
    // voice search: hold to talk, let go (or tap) to search
    if (this.voice === 'listening') { if (g === 'release' || g === 'tap' || g === 'double') void this.stopVoice(); return; }
    if (this.voice === 'working') return;
    if (g === 'release') return;
    if (this.screen === 'library') {
      if (g === 'next') this.cursor = Math.min(this.songs.length - 1, this.cursor + 1);
      else if (g === 'prev') this.cursor = Math.max(0, this.cursor - 1);
      else if (g === 'tap') { this.open(this.songs[this.cursor].id); return; }
      else if (g === 'hold') { void this.startVoice(); return; }
      else if (g === 'double') { void this.bridge?.shutDownPageContainer(1); return; }
      this.render(); this.changed();
      return;
    }
    if (this.screen === 'results') {
      if (g === 'next') this.resultCursor = Math.min(this.results.length - 1, this.resultCursor + 1);
      else if (g === 'prev') this.resultCursor = Math.max(0, this.resultCursor - 1);
      else if (g === 'tap') { void this.loadResult(this.resultCursor); return; }
      else if (g === 'hold') { void this.startVoice(); return; }
      else if (g === 'double') { this.screen = 'library'; }
      this.render(); this.changed();
      return;
    }
    if (this.speedMode) {
      this.armSpeedTimer();
      if (g === 'next') this.setSpeed(this.speed + SPEED_STEP);
      else if (g === 'prev') this.setSpeed(this.speed - SPEED_STEP);
      else if (g === 'double') this.setSpeed(1);
      else { this.speedMode = false; if (this.speedTimer) clearTimeout(this.speedTimer); this.render(); this.changed(); }
      return;
    }
    if (g === 'tap') this.toggle();
    else if (g === 'next') this.nudge(1);
    else if (g === 'prev') this.nudge(-1);
    else if (g === 'double') this.toLibrary();
    else if (g === 'hold') this.enterSpeedMode();
  }

  // ---------- drawing ----------
  private headerLine(left: string, right: string): string {
    const room = MAX_W - textW(right) - 12;
    return padTo(fit(left, room), MAX_W - textW(right)) + right;
  }
  private listRows<T>(items: T[], sel: number, label: (x: T) => string): string[] {
    const n = items.length;
    const top = Math.min(Math.max(0, sel - Math.floor(BODY_LINES / 2)), Math.max(0, n - BODY_LINES));
    return items.slice(top, top + BODY_LINES).map((x, k) => fit(`${top + k === sel ? '> ' : '    '}${label(x)}`, MAX_W));
  }
  private compose(): { header: string; cursor: string; body: string } {
    if (this.voice === 'listening') {
      return { header: this.headerLine('VOICE SEARCH', 'let go: search'), cursor: '', body: ['', '      Listening...', '', '      Say a song name, e.g. "Wonderwall by Oasis".', '      Let go of the touchpad when you are done.'].join('\n') };
    }
    if (this.screen === 'results') {
      const rows = this.listRows(this.results, this.resultCursor, (r) => `${r.title}  -  ${r.artist}   (${r.type === 'Tabs' ? 'tab' : 'chords'}${r.votes ? `, ${r.votes >= 1000 ? (r.votes / 1000).toFixed(1) + 'k' : r.votes} votes` : ''})`);
      const left = this.notice || `"${this.query}"   ${this.resultCursor + 1}/${this.results.length}`;
      return { header: this.headerLine(left, this.notice ? '' : 'tap: load   2x: back'), cursor: '', body: rows.join('\n') };
    }
    if (this.screen === 'library' || !this.scroll || !this.song) {
      const rows = this.listRows(this.songs, this.cursor, (s) => `${s.title}${s.artist ? '  -  ' + s.artist : ''}`);
      const left = this.notice || `GUITAR TABS   ${this.cursor + 1}/${this.songs.length}`;
      return { header: this.headerLine(left, this.notice ? '' : 'tap: open   hold: voice search'), cursor: '', body: rows.join('\n') };
    }
    const sc = this.scroll;
    // before the first play, show the very top (chord charts, notes)
    const top = !this.playing && this.beat === 0 ? 0 : Math.floor(topAt(sc, this.beat) + 1e-6);
    const bi = blockAt(sc, this.beat), blk = sc.blocks[bi];
    const section = sc.sections[Math.min(sc.lines.length - 1, blk.start)] || '';
    const name = section ? `${section}  -  ${sc.meta.title}` : sc.meta.title;
    const pct = `${Math.round(this.speed * 100)}%`;
    const tempo = sc.meta.hasBpm ? `${Math.round(sc.meta.bpm * this.speed)} bpm ${pct}` : pct;
    const prog = `${Math.min(100, Math.round((this.beat / sc.total) * 100))}%`;
    let header: string;
    if (this.notice) header = this.headerLine(this.notice, '');
    else if (this.speedMode) header = this.headerLine(`SPEED ${pct}${sc.meta.hasBpm ? `  ${Math.round(sc.meta.bpm * this.speed)} bpm` : ''}`, 'swipe: +/-  2x: 100%  tap: done');
    else if (this.playing && this.countInUntil) {
      const left = Math.max(1, Math.ceil((this.countInUntil - Date.now()) / this.countInBeatMs));
      const beats = sc.meta.beatsPerBar;
      const count = Array.from({ length: beats }, (_, k) => (k < beats - left ? '.' : String(beats - k))).join('  ');
      header = this.headerLine(name, `ready  ${count}`);
    } else if (this.playing) header = this.headerLine(`▶ ${name}`, tempo);
    else if (this.ended) header = this.headerLine(`END  ${sc.meta.title}`, 'tap: again   2x: songs');
    else {
      const extra = [tempo, sc.meta.capo ? `capo ${sc.meta.capo}` : ''].filter(Boolean).join('  ');
      header = this.headerLine(`|| ${name}  ${prog}`, this.beat === 0 ? `${extra}   tap: play` : extra);
    }
    let cursor = '';
    // the playhead runs over a tab system while it rests at the top of the screen
    if (this.playing && !this.countInUntil && this.settings.playhead && blk.kind === 'tab' && blk.page && top === blk.start) {
      const half = Math.floor((this.beat - blk.beat) * 2) / 2;
      const x = playheadX(blk.page, Math.max(0, half));
      if (x !== null) cursor = padTo('', x) + 'v';
    }
    return { header, cursor, body: sc.lines.slice(top, top + BODY_LINES).join('\n') };
  }
  render() {
    const v = this.compose();
    this.header = v.header; this.cursorLine = v.cursor; this.body = v.body;
    void this.pump();
  }
  /** One container write; a reply that never comes must not freeze the display, so give up after 3 s. */
  private upgrade(arg: unknown): Promise<unknown> {
    const b = this.bridge!;
    return Promise.race([b.textContainerUpgrade(arg as never).then((r) => { console.log('[dbg] up', (arg as any).containerID, (arg as any).content.length, r); return r; }), new Promise((_, rej) => setTimeout(() => rej(new Error('write timed out')), 3000))]);
  }
  /** Sends only what changed, one Bluetooth write at a time, always converging on the latest state. */
  private async pump() {
    if (this.pumping || !this.bridge) return;
    this.pumping = true;
    try {
      for (let guard = 0; guard < 50; guard++) {
        if (this.body !== this.sent.body) {
          const content = this.body || ' '; this.sent.body = this.body;
          await this.upgrade({ containerID: BODY.id, containerName: BODY.name, contentOffset: 0, contentLength: content.length, content } as never);
        } else if ((this.cursorLine || ' ') !== this.sent.cursor) {
          const content = this.cursorLine || ' '; this.sent.cursor = content;
          await this.upgrade({ containerID: CURSOR.id, containerName: CURSOR.name, contentOffset: 0, contentLength: content.length, content } as never);
        } else if (this.header !== this.sent.header) {
          const content = this.header; this.sent.header = content;
          await this.upgrade({ containerID: HEADER.id, containerName: HEADER.name, contentOffset: 0, contentLength: content.length, content } as never);
        } else break;
      }
    } catch (e) { console.warn('[tabs] send failed', String(e)); this.sent = { header: '\u0000', cursor: '\u0000', body: '\u0000' }; }
    this.pumping = false;
    // something changed while the last write was failing: try again shortly
    if (this.sent.body === '\u0000') setTimeout(() => void this.pump(), 300);
  }
}
