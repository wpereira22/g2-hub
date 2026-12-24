#!/usr/bin/env node
// G2 glasses hub: one process that every glasses app talks to. Its own built-in app is the voice loop
// (mic audio -> whisper.cpp -> claude -p -> captions); Dashboard, Canvas and Guitar Tabs are loaded as modules below.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { WebSocketServer } from 'ws';
import { isPublic, clientIp, publicHttpAllowed, protocolToken, createGate } from './public-gate.mjs';
import { createRemoteRoute } from './remote-route.mjs';
import { createSpeech, SAMPLE_RATE } from './speech.mjs';
import { renderForGlasses, SCREEN_W, SCREEN_H } from './glassimg.mjs';
import { youtubeStills, cleanup as cleanupStills } from './ytstills.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
// Timestamps on every log line (local time), so drop-offs can be matched to restarts and pushes.
for (const k of ['log', 'error', 'warn']) { const orig = console[k].bind(console); console[k] = (...a) => orig(new Date().toLocaleTimeString('en-US', { hour12: false, timeZone: process.env.G2_TZ || undefined }), ...a); }
const PORT = Number(process.env.PORT || 8799);
const WHISPER_URL = process.env.WHISPER_URL || 'http://127.0.0.1:8178/inference';
const TOKEN = process.env.BRIDGE_TOKEN || '';
const REMOTE_TOKEN = process.env.REMOTE_TOKEN || '';
const BRIDGE_URL = process.env.G2_BRIDGE_URL || `http://127.0.0.1:${PORT}`;
const CLAUDE_BIN = process.env.CLAUDE_BIN || ''; // empty = the voice agent is off
// The voice agent is a headless Claude Code session started in G2_AGENT_CWD (default: the home directory) with
// --permission-mode bypassPermissions: all tools, no permission prompts. That is a lot of trust to give a speech
// transcript; read the README's "Limits" before you run it, and point G2_AGENT_CWD somewhere small if unsure.
const AGENT_CWD = process.env.G2_AGENT_CWD || homedir();

const SCREEN_CHARS = 450;
const WRAP_COLS = 62; // characters per line on the 576px display (proportional font, conservative)
const PAGE_LINES = 9; // text lines per page; one more line is used for the page indicator
const MAX_CARDS = 12;
const SEND_INTERVAL_MS = 250; // ~4 updates/s
const LIVE_INTERVAL_MS = 1500;
const SESSION_IDLE_MS = 30 * 60 * 1000;
const CLAUDE_TIMEOUT_MS = 30 * 60 * 1000; // long tasks with subagents
const MAX_PCM_BYTES = SAMPLE_RATE * 2 * 120; // 2 minutes
const MIN_PCM_BYTES = SAMPLE_RATE * 2 * 0.3; // 300 ms

if (!TOKEN || TOKEN.length < 16) {
  console.error('BRIDGE_TOKEN missing or too short; refusing to start');
  process.exit(1);
}
if (/^change-me/i.test(TOKEN)) { // the example file's value is long enough to pass the check above, and everyone can read it
  console.error('BRIDGE_TOKEN is still the example value; make your own (openssl rand -hex 24)');
  process.exit(1);
}
if (REMOTE_TOKEN && (REMOTE_TOKEN.length < 16 || REMOTE_TOKEN === TOKEN)) {
  console.error('REMOTE_TOKEN too short or equal to BRIDGE_TOKEN; refusing to start');
  process.exit(1);
}

const SYSTEM_PROMPT = [
  'You are Claude, answering by voice through the wearer\'s G2 smart glasses.',
  'Your reply is shown as captions on a small monochrome display: keep it short and plain,',
  'about 450 characters at most, no markdown, no lists, no emoji.',
  'If the answer needs more detail (steps, lists, numbers, long text), put the detail on a card',
  'with the show_on_glasses tool and keep the spoken-style reply to one or two sentences.',
  'Cards are paged: the user swipes forward and back through pages and taps to dismiss.',
  'To show a picture (a local file path or an image URL) use show_image; for a sequence of pictures',
  'and/or text pages use show_cards. To show the key moments of a YouTube video (a URL or a search phrase)',
  'use show_youtube_stills. The display is 576x288, 16 shades of green: prefer bold, simple images.',
  'The user\'s message is a speech transcript and may contain recognition errors.',
  'You run as a full Claude Code session on the wearer\'s own computer with all tools, MCP servers and skills,',
  'and you can start subagents for bigger jobs. Do real work when asked; keep what you say short, put details on cards,',
  'and for long tasks say what you are starting, then report the result. If a request is ambiguous and the action is',
  'destructive or hard to undo, ask a short confirming question first (speech may be misheard).',
].join(' ');

const MCP_CONFIG_PATH = process.env.G2_MCP_CONFIG_FILE || join(HERE, 'mcp-config.json'); // a test hub must not overwrite the live one
writeFileSync(
  MCP_CONFIG_PATH,
  JSON.stringify(
    {
      mcpServers: {
        glasses: {
          command: process.execPath,
          args: [join(HERE, 'mcp.mjs')],
          env: { G2_BRIDGE_URL: BRIDGE_URL },
        },
      },
    },
    null,
    2
  )
);
const ALLOWED_TOOLS = 'mcp__glasses__show_on_glasses,mcp__glasses__show_image,mcp__glasses__show_cards,mcp__glasses__show_youtube_stills,mcp__glasses__clear_glasses,WebSearch,WebFetch';

// ---------- text helpers ----------
const ASCII_MAP = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'",
  '“': '"', '”': '"', '„': '"',
  '–': '-', '—': '-', '−': '-', '…': '...',
  ' ': ' ', '•': '*', '°': ' deg', '×': 'x',
};
function toAscii(s) {
  return String(s)
    .replace(/[‘-„–—−… •°×]/g, (c) => ASCII_MAP[c] || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\*\*|__|`+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\r/g, '')
    .replace(/[^\x0A\x20-\x7E]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');
}
function tail(s, n) {
  return s.length <= n ? s : '...' + s.slice(s.length - n + 3);
}

// ---------- display state ----------
// The screen shows either a deck of cards (text or image pages, swipe to page, tap to dismiss)
// or the conversation, paged from the newest page backwards.
const history = []; // {who:'You'|'Claude', text}
let liveYou = ''; // live caption while talking
let deck = null; // [{kind:'text', text} | {kind:'image', id, caption, area, tiles}]
let deckIndex = 0;
let convPage = 0; // 0 = newest conversation page
const clients = new Set();
let lastSent = 0;
let sendTimer = null;
let lastKey = '';
let imageSeq = 0;

function wrapLines(text, cols = WRAP_COLS) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (word.length > cols) { if (line) { out.push(line); line = ''; } for (let i = 0; i < word.length; i += cols) out.push(word.slice(i, i + cols)); continue; }
      if (!line) line = word; else if (line.length + 1 + word.length <= cols) line += ' ' + word; else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}
function paginate(text) {
  const lines = wrapLines(toAscii(text).trim());
  const pages = [];
  for (let i = 0; i < lines.length; i += PAGE_LINES) pages.push(lines.slice(i, i + PAGE_LINES).join('\n'));
  return pages.length ? pages : [''];
}
function conversationText() {
  const lines = history.slice(-20).map((h) => `${h.who}: ${h.text}`);
  if (liveYou) lines.push(`You: ${liveYou}`);
  return toAscii(lines.join('\n')).trim();
}
function pageMarker(i, n) { return n > 1 ? `${i + 1}/${n}` : ''; }
// Page indicator drawn with glyphs the G2 font has (checked in the simulator): ● ○ ━ █ ◀ ▶.
// Short decks get dots (current one filled); long ones get a timeline bar with a block for the
// current position, like a video scrubber. Arrows show which way you can still swipe.
const TRACK = 18;
function indicator(i, n, label = '') {
  if (n <= 1) return '';
  const back = i > 0 ? '◀' : ' ';
  const fwd = i < n - 1 ? '▶' : ' ';
  let mid;
  if (n <= 9) {
    mid = Array.from({ length: n }, (_, k) => (k === i ? '●' : '○')).join(' ');
  } else {
    const thumb = Math.max(2, Math.round(TRACK / n));
    const start = Math.round((TRACK - thumb) * (i / (n - 1)));
    mid = '━'.repeat(start) + '█'.repeat(thumb) + '━'.repeat(TRACK - thumb - start);
  }
  return `${back}  ${mid}  ${fwd}   ${label || `${i + 1}/${n}`}`;
}
/** What the glasses should show now: {type:'screen', text} or {type:'image', ...}. */
function currentView() {
  if (deck && deck.length) {
    deckIndex = Math.min(Math.max(0, deckIndex), deck.length - 1);
    const card = deck[deckIndex];
    const marker = pageMarker(deckIndex, deck.length);
    if (card.kind === 'image') {
      const dots = deck.length > 1 ? indicator(deckIndex, deck.length) : '';
      const caption = [card.caption, dots].filter(Boolean).join('   ');
      return { type: 'image', id: card.id, caption, area: card.area, tiles: card.tiles };
    }
    return { type: 'screen', text: deck.length > 1 ? `${indicator(deckIndex, deck.length)}\n${card.text}` : card.text };
  }
  const lines = wrapLines(conversationText());
  const pages = Math.max(1, Math.ceil(lines.length / PAGE_LINES));
  convPage = Math.min(Math.max(0, convPage), pages - 1);
  const end = lines.length - convPage * PAGE_LINES;
  const start = Math.max(0, end - PAGE_LINES);
  let text = lines.slice(start, end).join('\n');
  // Timeline across the whole conversation; the newest page is on the right.
  if (pages > 1) text = `${indicator(pages - 1 - convPage, pages, convPage ? `older ${pages - convPage}/${pages}` : 'newest')}\n${text}`;
  return { type: 'screen', text };
}
// Kept for /ask and older callers.
function renderScreen() { const v = currentView(); return v.type === 'screen' ? v.text : (v.caption || ''); }
function pushScreen(force = false) {
  const now = Date.now();
  const wait = SEND_INTERVAL_MS - (now - lastSent);
  if (!force && wait > 0) {
    if (!sendTimer) sendTimer = setTimeout(() => { sendTimer = null; pushScreen(true); }, wait);
    return;
  }
  if (sendTimer) { clearTimeout(sendTimer); sendTimer = null; }
  lastSent = now;
  const view = currentView();
  const key = view.type === 'image' ? `img:${view.id}:${view.caption}` : `txt:${view.text}`;
  if (key === lastKey && !force) return;
  lastKey = key;
  const msg = JSON.stringify(view);
  for (const ws of clients) if (ws.readyState === 1) ws.send(msg);
}
function setDeck(cards) { deck = cards && cards.length ? cards.slice(0, MAX_CARDS * 4) : null; deckIndex = 0; pushScreen(true); }
// Shared by the WebSocket gesture handler and POST /remote. Swipes page, tap dismisses.
function applyGesture(gesture) {
  if (deck) {
    if (gesture === 'scroll_down') deckIndex = Math.min(deck.length - 1, deckIndex + 1);
    else if (gesture === 'scroll_up') deckIndex = Math.max(0, deckIndex - 1);
    else if (gesture === 'click') { deck = null; convPage = 0; }
    else return false;
  } else {
    if (gesture === 'scroll_up') convPage += 1;
    else if (gesture === 'scroll_down') convPage = Math.max(0, convPage - 1);
    else if (gesture === 'click') convPage = 0;
    else return false;
  }
  pushScreen(true);
  return true;
}
async function imageCard(spec) {
  const caption = spec.caption ? toAscii(spec.caption).trim().slice(0, 120) : '';
  const area = caption ? { x: 0, y: 0, w: SCREEN_W, h: 240 } : { x: 0, y: 0, w: SCREEN_W, h: SCREEN_H };
  const r = await renderForGlasses(spec.image || spec.source, { area, mode: spec.mode, fit: spec.fit, invert: !!spec.invert, seek: spec.seek ?? null });
  return { kind: 'image', id: `i${++imageSeq}`, caption, area: r.area, tiles: r.tiles };
}
async function buildCards(list) {
  const cards = [];
  for (const spec of list.slice(0, MAX_CARDS)) {
    if (spec.image || spec.source) cards.push(await imageCard(spec));
    else if (typeof spec.text === 'string' && spec.text.trim()) for (const p of paginate(spec.text)) cards.push({ kind: 'text', text: p });
  }
  return cards;
}

// Talking state as reported by the glasses' own ptt start/stop messages.
let glassesTalking = false;
function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of clients) if (ws.readyState === 1) ws.send(msg);
}

function addHistory(who, text) {
  history.push({ who, text });
  if (history.length > 100) history.splice(0, history.length - 100);
}

// ---------- whisper ----------
const speech = createSpeech({ url: WHISPER_URL });
const transcribe = speech.transcribe;

// ---------- claude ----------
let session = { id: null, lastUsed: 0 };
let current = null; // running claude child

function askClaude(prompt) {
  if (!CLAUDE_BIN) {
    const off = 'The voice agent is off. Set CLAUDE_BIN on the hub to turn it on.';
    addHistory('You', prompt); addHistory('Claude', off); convPage = 0; pushScreen(true);
    return Promise.resolve(off);
  }
  return new Promise((resolve) => {
    if (current) { try { current.kill('SIGTERM'); } catch {} current = null; }
    const resume = session.id && Date.now() - session.lastUsed < SESSION_IDLE_MS ? session.id : null;
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--append-system-prompt', SYSTEM_PROMPT,
      '--mcp-config', MCP_CONFIG_PATH,
      '--permission-mode', 'bypassPermissions',
    ];
    if (resume) args.push('--resume', resume);

    addHistory('You', prompt);
    const entry = { who: 'Claude', text: '...' };
    history.push(entry);
    convPage = 0;
    pushScreen();

    const child = spawn(CLAUDE_BIN, args, {
      cwd: AGENT_CWD,
      env: { ...process.env, G2_BRIDGE_URL: BRIDGE_URL },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    current = child;
    child.stdin.end(prompt);

    let text = '';
    let finalText = null;
    let buf = '';
    let stderr = '';
    const killer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, CLAUDE_TIMEOUT_MS);

    const update = () => {
      entry.text = text.trim() || '...';
      if (current === child) pushScreen();
    };
    const handle = (ev) => {
      if (ev.session_id) session.id = ev.session_id;
      if (ev.type === 'stream_event') {
        const e = ev.event || {};
        if (e.type === 'message_start' && text && !/\s$/.test(text)) text += ' ';
        if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
          text += e.delta.text;
          update();
        }
      } else if (ev.type === 'result') {
        if (typeof ev.result === 'string' && ev.result.trim()) finalText = ev.result;
        if (ev.is_error) finalText = finalText || `Error: ${ev.subtype || 'failed'}`;
      }
    };
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try { handle(JSON.parse(line)); } catch {}
      }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('close', (code) => {
      clearTimeout(killer);
      session.lastUsed = Date.now();
      const reply = (finalText ?? text).trim() || (code ? `Error (claude exit ${code})` : '(no reply)');
      if (code && stderr) console.error('claude stderr:', stderr.trim());
      entry.text = reply;
      if (current === child) { current = null; pushScreen(true); }
      resolve(toAscii(reply).trim());
    });
    child.on('error', (err) => {
      clearTimeout(killer);
      entry.text = `Error: ${err.message}`;
      if (current === child) { current = null; pushScreen(true); }
      resolve(entry.text);
    });
  });
}

// ---------- push-to-talk per connection ----------
function attachGlasses(ws) {
  clients.add(ws);
  let talking = false;
  let chunks = [];
  let bytes = 0;
  let liveTimer = null;
  let liveBusy = false;
  let lastLiveBytes = 0;

  const pcm = () => Buffer.concat(chunks, bytes);
  const stopLive = () => { if (liveTimer) clearInterval(liveTimer); liveTimer = null; };

  ws.on('message', async (data, isBinary) => {
    if (isBinary) {
      if (!talking || bytes >= MAX_PCM_BYTES) return;
      const b = Buffer.from(data);
      chunks.push(b); bytes += b.length;
      return;
    }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }

    if (msg.type === 'ptt' && msg.state === 'start') {
      glassesTalking = true;
      talking = true; chunks = []; bytes = 0; lastLiveBytes = 0;
      liveYou = '...'; deck = null; convPage = 0; pushScreen();
      stopLive();
      liveTimer = setInterval(async () => {
        if (liveBusy || !talking || bytes < MIN_PCM_BYTES || bytes === lastLiveBytes) return;
        liveBusy = true; lastLiveBytes = bytes;
        try {
          const t = await transcribe(pcm());
          if (talking && t) { liveYou = t; pushScreen(); }
        } catch (e) { console.error('live transcribe:', e.message); }
        liveBusy = false;
      }, LIVE_INTERVAL_MS);
    } else if (msg.type === 'ptt' && msg.state === 'stop') {
      glassesTalking = false;
      if (!talking) return;
      talking = false; stopLive();
      const audio = pcm(); chunks = []; bytes = 0;
      if (audio.length < MIN_PCM_BYTES) { liveYou = ''; pushScreen(); return; }
      let t = '';
      try { t = await transcribe(audio); } catch (e) {
        console.error('transcribe:', e.message);
        liveYou = ''; addHistory('Claude', 'I could not hear that: speech to text is not working. Try again in a minute.'); return pushScreen(true);
      }
      liveYou = '';
      if (!t) { pushScreen(); return; }
      askClaude(t);
    } else if (msg.type === 'gesture') {
      applyGesture(msg.gesture);
    } else if (msg.type === 'log') {
      if (typeof msg.msg === 'string') console.log(`glasses: ${toAscii(msg.msg).slice(0, 300)}`);
    } else if (msg.type === 'image_ack') {
      const bad = (msg.results || []).filter((r) => r !== 'success');
      if (bad.length) console.error(`image ${msg.id}: ${JSON.stringify(msg.results)}`);
    }
  });
  ws.on('close', () => {
    clients.delete(ws); stopLive();
    if (talking) { liveYou = ''; glassesTalking = false; }
    if (clients.size === 0) glassesTalking = false;
  });
  ws.on('error', () => {});
  ws.send(JSON.stringify(currentView()));
  if (pendingPairCards) {
    if (Date.now() < pendingPairCards.exp) setDeck(pendingPairCards.cards);
    pendingPairCards = null;
  }
}

// ---------- HTTP ----------
const TOKEN_BUF = Buffer.from(TOKEN);
function authorized(req, url) {
  const h = req.headers.authorization || '';
  const given = h.startsWith('Bearer ') ? h.slice(7).trim() : url.searchParams.get('token') || '';
  const b = Buffer.from(given);
  return b.length === TOKEN_BUF.length && timingSafeEqual(b, TOKEN_BUF);
}
// POST /remote (the Watch, scripts): remote-route.mjs. `dashboardApp` is created further down; it is looked up per request.
const handleRemote = createRemoteRoute({
  token: TOKEN, remoteToken: REMOTE_TOKEN, readJson, send, log: (m) => console.log(m),
  dashboard: async (what) => (dashboardApp?.remote ? dashboardApp.remote(what) : null),
  oldApp: { count: () => clients.size, gesture: applyGesture, talk: (state) => broadcast({ type: 'remote_ptt', state }), talking: () => glassesTalking, busy: () => !!current },
});

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

/** The request's URL, or null when it is not one ("//", for example): `new URL` throws, and an uncaught throw here would end the hub. */
function urlOf(req) { try { return new URL(req.url, 'http://localhost'); } catch { return null; } }

const gate = createGate((m) => console.log(m));
const server = http.createServer(async (req, res) => {
  const url = urlOf(req);
  if (!url) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('bad request'); }
  // From the internet (Tailscale Funnel): only the paths that were already public; everything else is a bare 404.
  if (isPublic(req) && !publicHttpAllowed(url.pathname)) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, { ok: true, clients: clients.size, busy: !!current, session: !!session.id,
      apps: { dashboard: dashboardApp ? dashboardApp.status().sessions : null, canvas: canvasApp ? canvasApp.status().sessions : null, tabs: tabsApp ? true : null } });
  }
  // Canvas glasses app: authless public MCP at /c/<secret>/mcp (its own secret path + limits); never BRIDGE_TOKEN.
  if (url.pathname.startsWith('/c/')) {
    if (!canvasApp) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    try { return await canvasApp.handleHttp(req, res, url, { send }); }
    catch (e) { console.error('canvas: http error:', e.message); if (!res.headersSent) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); } return res.end('not found'); }
  }
  // The Canvas MCP resource has no OAuth: path-suffixed metadata lookups for /c/... get a plain 404 (never the Dashboard's OAuth).
  if (/^\/\.well-known\/oauth-(protected-resource|authorization-server)\/c(\/|$)/.test(url.pathname)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('not found');
  }
  if (url.pathname === '/remote') return handleRemote(req, res);
  // Dashboard glasses app: pairing (code shown on the Claude app); never BRIDGE_TOKEN.
  if (url.pathname.startsWith('/dash/')) {
    if (!dashboardApp) return send(res, 503, { error: 'dashboard disabled' });
    try { return await dashboardApp.handleHttp(req, res, url, { readJson, send }); } catch (e) { return send(res, 500, { error: 'dashboard error' }); }
  }
  // Run state from a phone (heart rate from a watch): its own per-phone token; off unless "run" is in the Dashboard's menu.
  if (url.pathname === '/vitals' || url.pathname.startsWith('/vitals/')) {
    if (!dashboardApp) return send(res, 503, { error: 'dashboard disabled' });
    try { return await dashboardApp.handleHttp(req, res, url, { readJson, send }); } catch (e) { return res.headersSent ? res.end() : send(res, 500, { error: 'dashboard error' }); }
  }
  // Guitar Tabs glasses app: voice search + tab download (its own paired token; never BRIDGE_TOKEN).
  if (url.pathname.startsWith('/tabs/')) {
    if (!tabsApp) return send(res, 503, { error: 'tabs disabled' });
    try { return await tabsApp.handleHttp(req, res, url, { send }); } catch (e) { if (!res.headersSent) return send(res, 500, { error: 'tabs error' }); return res.end(); }
  }
  if (!authorized(req, url)) return send(res, 401, { error: 'unauthorized' });
  if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
  let body;
  try { body = await readJson(req, 20 * 1024 * 1024); } catch (e) { return send(res, 400, { error: e.message }); }

  if (url.pathname === '/show') {
    if (typeof body.text !== 'string' || !body.text.trim()) return send(res, 400, { error: 'text required' });
    const text = body.text.slice(0, 8000);
    // Dashboard is the primary surface: pushes land there. The Claude app's deck is also set
    // when Dashboard isn't open, so whichever app the wearer has on still shows it.
    const dash = await toDashboard(text);
    let pages = 0;
    if (!dashboardOpen() || clients.size > 0) { const p = paginate(text); pages = p.length; setDeck(p.map((t) => ({ kind: 'text', text: t }))); }
    return send(res, 200, { ok: true, pages, target: dashboardOpen() ? 'dashboard' : clients.size ? 'claude' : 'stored', dashboard: dash });
  }
  if (url.pathname === '/image') {
    try {
      const card = await imageCard(body);
      setDeck([card]);
      return send(res, 200, { ok: true, glasses: clients.size });
    } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
  }
  if (url.pathname === '/cards') {
    if (!Array.isArray(body.cards) || !body.cards.length) return send(res, 400, { error: 'cards required' });
    try {
      const cards = await buildCards(body.cards);
      if (!cards.length) return send(res, 400, { ok: false, error: 'no usable cards' });
      setDeck(cards);
      return send(res, 200, { ok: true, pages: cards.length, glasses: clients.size });
    } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
  }
  if (url.pathname === '/youtube') {
    const target = String(body.url || body.query || body.target || '').trim();
    if (!target) return send(res, 400, { error: 'url or query required' });
    let r;
    try {
      r = await youtubeStills(target, { count: body.count, start: body.start, end: body.end });
      const cards = [];
      for (const st of r.stills) {
        const caption = `${st.label}  ${toAscii(r.title)}`.slice(0, 90);
        cards.push(await imageCard({ image: st.path, caption, fit: 'cover', mode: body.mode }));
      }
      setDeck(cards);
      return send(res, 200, { ok: true, title: r.title, url: r.url, stills: r.stills.map((s) => s.label), glasses: clients.size });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message });
    } finally { if (r) cleanupStills(r.dir); }
  }
  if (url.pathname === '/clear') {
    deck = null; convPage = 0; pushScreen(true);
    return send(res, 200, { ok: true });
  }
  if (url.pathname === '/ask') {
    if (typeof body.text !== 'string' || !body.text.trim()) return send(res, 400, { error: 'text required' });
    const reply = await askClaude(body.text.trim().slice(0, 4000));
    if (dashboardOpen() && reply) await toDashboard(`Claude\n${reply}`);
    return send(res, 200, { ok: true, reply, pinned: deck ? deck.filter((c) => c.kind === 'text').map((c) => c.text).join('\n') : null });
  }
  return send(res, 404, { error: 'not found' });
});

// ---------- Dashboard (the one glasses app in daily use; own paired token) ----------
// Loaded defensively: if the module fails, the hub and the other apps keep working.
let dashboardApp = null;
let pendingPairCards = null; // Dashboard pairing code waiting for the Claude app to open
try {
  const { createDashboard } = await import('./dashboard/index.mjs');
  dashboardApp = createDashboard({
    transcribe,
    // Only one glasses app runs at a time, so Claude is usually closed while Dashboard pairs:
    // hold the code for 5 minutes and show it the next time the Claude app connects.
    showCode: (text) => {
      const cards = paginate(text).map((t) => ({ kind: 'text', text: t }));
      if (clients.size > 0) { setDeck(cards); return 'shown'; }
      pendingPairCards = { cards, exp: Date.now() + 5 * 60000 };
      return 'queued';
    },
    log: (m) => console.log(m),
  });
} catch (e) { console.error('dashboard: disabled:', e.message); }

// ---------- Canvas (glasses app; display-only receiver for agent pushes over MCP) ----------
// Loaded defensively: if the module fails, the hub and the other apps keep working.
let canvasApp = null;
try {
  const { createCanvas } = await import('./canvas/index.mjs');
  canvasApp = createCanvas({ log: (m) => console.log(m) });
} catch (e) { console.error('canvas: disabled:', e.message); }

// ---------- Guitar Tabs (apps/guitar-tabs; HTTP-only voice search, own paired token) ----------
// Loaded defensively: if the module fails, the hub and the other apps keep working.
let tabsApp = null;
try {
  const { createTabs } = await import('./tabs/index.mjs');
  tabsApp = createTabs({
    transcribe,
    showCode: (text) => {
      // Pairing codes go only to the Claude app (BRIDGE_TOKEN holders), never onto the Dashboard (0.3.0).
      if (clients.size > 0) { setDeck(paginate(text).map((t) => ({ kind: 'text', text: t }))); return true; }
      return false;
    },
    log: (m) => console.log(m),
  });
} catch (e) { console.error('tabs: disabled:', e.message); }

// ---------- Dashboard as the primary surface ----------
function dashboardOpen() { try { return !!dashboardApp && dashboardApp.status().sessions > 0; } catch { return false; } }
async function toDashboard(text) {
  if (!dashboardApp) return false;
  const lines = String(text).split('\n');
  const title = lines.length > 1 ? lines.shift().trim().slice(0, 80) : '';
  try { const r = await dashboardApp.callTool('dashboard_show', { panel: 'claude', title, lines, focus: true }); return !!r?.ok; }
  catch (e) { console.error('dashboard push failed:', e.message); return false; }
}

// dash.v1: the Dashboard (0.9.3+) sends its token as a subprotocol "t.<token>"; the server answers with "dash.v1".
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, handleProtocols: (protocols) => (protocols.has('dash.v1') ? 'dash.v1' : false) });
const refuse = (socket, code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
server.on('upgrade', (req, socket, head) => {
  const url = urlOf(req);
  if (!url) return refuse(socket, 400, 'Bad Request');
  // From the internet (Tailscale Funnel): ONLY the Dashboard, ONLY with a public-marked token in the subprotocol header.
  if (isPublic(req)) {
    const ip = clientIp(req);
    if (url.pathname !== '/glasses' || url.searchParams.get('app') !== 'dashboard' || !dashboardApp) { gate.fail(ip, 'not the dashboard'); return refuse(socket, 404, 'Not Found'); }
    const lock = gate.locked(ip);
    if (lock) return refuse(socket, 429, 'Too Many Requests');
    if (url.searchParams.has('token')) { gate.fail(ip, 'token in URL'); return refuse(socket, 401, 'Unauthorized'); }
    if (!dashboardApp.checkPublicToken(protocolToken(req))) { gate.fail(ip, 'bad or missing token'); return refuse(socket, 401, 'Unauthorized'); }
    if (!gate.connectOk(ip)) return refuse(socket, 429, 'Too Many Requests');
    console.log(`public-gate: dashboard connected from ${ip}`);
    return wss.handleUpgrade(req, socket, head, (ws) => dashboardApp.attach(ws, { dry: false }));
  }
  if (url.pathname === '/glasses' && url.searchParams.get('app') === 'dashboard') {
    const h = req.headers.authorization || '';
    const t = protocolToken(req) || (h.startsWith('Bearer ') ? h.slice(7).trim() : url.searchParams.get('token') || '');
    if (!dashboardApp || !dashboardApp.checkToken(t)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    return wss.handleUpgrade(req, socket, head, (ws) => dashboardApp.attach(ws, { dry: url.searchParams.get('dryrun') === '1' }));
  }
  if (url.pathname === '/glasses' && url.searchParams.get('app') === 'canvas') {
    const h = req.headers.authorization || '';
    const t = h.startsWith('Bearer ') ? h.slice(7).trim() : url.searchParams.get('token') || '';
    if (!canvasApp || !canvasApp.checkToken(t)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    return wss.handleUpgrade(req, socket, head, (ws) => canvasApp.attach(ws));
  }
  if (url.pathname !== '/glasses' || !authorized(req, url)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => attachGlasses(ws));
});

server.listen(PORT, HOST, () => console.log(`g2-bridge listening on http://${HOST}:${PORT}`));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { if (current) try { current.kill('SIGTERM'); } catch {} process.exit(0); });
}
