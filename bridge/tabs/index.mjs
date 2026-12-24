// Guitar Tabs on the G2 hub: voice search and tab download for the Guitar Tabs glasses app
// (apps/guitar-tabs). HTTP only, no WebSocket and no glasses screens: the app renders itself.
//
// Source: Ultimate Guitar (search page + tab page, both carry their data as JSON in a js-store
// attribute). Personal, low-volume use: results and tabs are cached in memory.
//
// Auth: the app's own paired token (never BRIDGE_TOKEN). Tokens: ~/.config/g2-tabs/app-tokens.json (sha256 only, last 5).
// Pairing, two ways:
//  - Over the tailnet, no code (2026-12-17, the scheme Dashboard has used since 0.9.3): POST /tabs/pair/tailnet. The hub
//    asks tailscaled itself (`tailscale whois <X-Forwarded-For>`) whether the request comes from an untagged device of
//    the tailnet owner, and that it matches Tailscale-User-Login. Only while a pairing window is open
//    (~/.config/g2-tabs/pair-window.json {until}); the first success closes it. Web pages are refused by Origin.
//    /tabs/* is never reachable from the internet (the public gate 404s it), so these headers come from tailscaled.
//  - A one-time code shown on the Claude or Dashboard glasses app (same scheme as Messages), as the fallback.
//
// HTTP (tailnet-only via :9447):
//   POST /tabs/pair/tailnet          -> {ok, token}   (owner's device over Tailscale, pairing window open)
//   POST /tabs/pair/start            -> {ok}
//   POST /tabs/pair/finish {code}    -> {ok, token}
//   GET  /tabs/status                -> {ok}
//   POST /tabs/stt     (Bearer) raw 16 kHz s16le mono PCM body -> {ok, text}
//   POST /tabs/search  (Bearer) {q}   -> {ok, q, results:[{id,title,artist,type,rating,votes,url}]}
//   POST /tabs/get     (Bearer) {url} -> {ok, id, title, artist, type, text}
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CFG_DIR = process.env.TABS_CFG_DIR || join(homedir(), '.config/g2-tabs');
const TOKENS_FILE = join(CFG_DIR, 'app-tokens.json');
const PAIR_WINDOW_FILE = join(CFG_DIR, 'pair-window.json');
const TAILSCALE_BIN = process.env.TAILSCALE_BIN || '/usr/local/bin/tailscale';
const tsJsonReal = (args) => new Promise((resolve) => execFile(TAILSCALE_BIN, [args[0], '--json', ...args.slice(1)], { timeout: 5000 }, (e, out) => { try { resolve(e ? null : JSON.parse(out)); } catch { resolve(null); } }));
const SAMPLE_RATE = 16000;
const MAX_PCM_BYTES = SAMPLE_RATE * 2 * 20; // 20 s
const MIN_PCM_BYTES = SAMPLE_RATE * 2 * 0.3;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const KEEP_TYPES = new Set(['Chords', 'Tabs']); // guitar only
const TYPE_ORDER = { Chords: 0, Tabs: 1 };

const sha = (s) => createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

function unescapeHtml(s) {
  return s.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
}
export function storeData(html) {
  const m = /class="js-store"\s+data-content="([^"]*)"/.exec(html);
  if (!m) throw new Error('Ultimate Guitar page format changed');
  return JSON.parse(unescapeHtml(m[1]))?.store?.page?.data || {};
}

/** Speech -> search phrase: drop filler like "search for", "the tab for", "by". */
export function cleanQuery(s) {
  let q = String(s || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ');
  q = q.replace(/^\s*(?:(?:please|ok|okay|hey|um|uh)\s+)*(?:(?:search|look|find|load|open|show|get|play)(?:\s+(?:for|up|me))*\s+)?/, '');
  q = q.replace(/^\s*(?:the\s+)?(?:guitar\s+)?(?:tabs?|chords?)\s+(?:for|to|of)\s+/, '');
  q = q.replace(/\s+(?:guitar\s+)?(?:tabs?|chords?)\s*$/, '');
  q = q.replace(/\s+by\s+/, ' ');
  return q.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function pickResults(results) {
  const best = new Map();
  for (const r of results || []) {
    if (!r || !KEEP_TYPES.has(r.type) || !r.tab_url || !/^https:\/\/tabs\.ultimate-guitar\.com\/tab\//.test(r.tab_url)) continue;
    if (r.marketing_type) continue; // Pro / Official: paywalled
    const key = `${r.artist_name}|${r.song_name}|${r.type}`.toLowerCase();
    const cur = best.get(key);
    if (!cur || (r.votes || 0) > (cur.votes || 0)) best.set(key, r);
  }
  const list = [...best.values()];
  // keep the site's song order (its relevance), and within a song chords before tabs
  const songOrder = new Map();
  for (const r of list) { const k = `${r.artist_name}|${r.song_name}`.toLowerCase(); if (!songOrder.has(k)) songOrder.set(k, songOrder.size); }
  list.sort((a, b) => {
    const sa = songOrder.get(`${a.artist_name}|${a.song_name}`.toLowerCase()), sb = songOrder.get(`${b.artist_name}|${b.song_name}`.toLowerCase());
    return sa - sb || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || (b.votes || 0) - (a.votes || 0);
  });
  return list.slice(0, 12).map((r) => ({
    id: String(r.id), title: String(r.song_name || ''), artist: String(r.artist_name || ''), type: r.type,
    rating: r.rating ? Math.round(r.rating * 10) / 10 : null, votes: r.votes || 0, url: r.tab_url,
  }));
}

/** Ultimate Guitar wiki markup -> plain text the app's parser understands. */
export function ugToText(content, meta = {}) {
  let t = String(content || '').replace(/\r/g, '');
  t = t.replace(/\[\/?tab\]/g, '').replace(/\[ch\]([^\[]*?)\[\/ch\]/g, '$1').replace(/\[\/?(?:b|i|u|img|url)[^\]]*\]/g, '');
  const head = [];
  if (meta.capo) head.push(`Capo: ${meta.capo}`);
  const tuning = meta.tuning?.value;
  if (tuning && !/^E A D G B E$/i.test(tuning.trim())) head.push(`Tuning: ${tuning}`);
  return (head.length ? head.join('\n') + '\n\n' : '') + t.replace(/\n{3,}/g, '\n\n').trim();
}

async function ugFetch(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html', 'accept-language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(15000), redirect: 'follow' });
  // a search with no hits answers 404 but still carries the page data
  if (!r.ok && !(r.status === 404 && url.includes('/search.php'))) throw new Error(`Ultimate Guitar HTTP ${r.status}`);
  return r.text();
}

/** Search and tab download on their own (no HTTP, no pairing). The Guitar Tabs app reaches them through handleHttp below;
 *  the Dashboard's Tabs screen (2026-12-17) calls them directly. Results and tabs are cached in memory. */
export function createTabSearch({ fetchPage = ugFetch } = {}) {
  const cache = new Map(); // key -> {exp, value}
  const cached = async (key, ttl, fn) => {
    const c = cache.get(key);
    if (c && c.exp > Date.now()) return c.value;
    const value = await fn();
    cache.set(key, { exp: Date.now() + ttl, value });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return value;
  };

  async function search(q) {
    return cached(`s:${q}`, 10 * 60000, async () => {
      const d = storeData(await fetchPage(`https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(q)}`));
      return pickResults(d.results || []);
    });
  }
  async function getTab(url) {
    return cached(`t:${url}`, 24 * 3600000, async () => {
      const d = storeData(await fetchPage(url));
      const tab = d.tab || {}, tv = d.tab_view || {};
      const content = tv.wiki_tab?.content;
      if (!content) throw new Error('This tab has no text (Pro or removed)');
      return { id: `ug-${tab.id || sha(url).slice(0, 10)}`, title: String(tab.song_name || 'Untitled'), artist: String(tab.artist_name || ''), type: tab.type || '', text: ugToText(content, tv.meta || {}) };
    });
  }
  return { search, getTab, cached: () => cache.size };
}

export function createTabs({ transcribe, showCode, log = console.log, fetchPage = ugFetch, tsJson = tsJsonReal }) {
  let pending = null, pairHits = [], tailHits = [];
  const { search, getTab, cached } = createTabSearch({ fetchPage });

  function tokens() { try { return JSON.parse(readFileSync(TOKENS_FILE, 'utf8')).tokens || []; } catch { return []; } }
  function checkToken(t) { if (!t || t.length < 20) return false; const h = sha(t); return tokens().some((x) => safeEq(x.sha256 || '', h)); }
  function addToken() {
    const t = randomBytes(32).toString('base64url');
    const list = tokens().slice(-4); list.push({ sha256: sha(t), created: new Date().toISOString() });
    mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${TOKENS_FILE}.tmp`; writeFileSync(tmp, JSON.stringify({ tokens: list }, null, 1), { mode: 0o600 }); renameSync(tmp, TOKENS_FILE);
    return t;
  }

  const pairWindowOpen = () => { try { return Date.now() < Number(JSON.parse(readFileSync(PAIR_WINDOW_FILE, 'utf8')).until || 0); } catch { return false; } };
  const closePairWindow = () => { try { mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 }); writeFileSync(PAIR_WINDOW_FILE, JSON.stringify({ until: 0, closed: new Date().toISOString() }), { mode: 0o600 }); } catch {} };
  /** Pairing with no code: the caller must be an untagged device of the tailnet owner, as tailscaled itself reports it. */
  async function pairTailnet(req, res, send) {
    const now = Date.now();
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const login = String(req.headers['tailscale-user-login'] || '');
    const origin = String(req.headers.origin || '');
    const webOrigin = /^https?:\/\//i.test(origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) && !/^https:\/\/([a-z0-9-]+\.)*(evenrealities|evenhub|even-realities)\.[a-z]+$/i.test(origin);
    const refuse = (code, why, msg) => { log(`tabs: tailnet pairing refused (${why})`); return send(res, code, { ok: false, error: msg }); };
    if (!pairWindowOpen()) return refuse(410, 'window closed', 'Connecting is closed. Open the pairing window on the hub first.');
    if (webOrigin) return refuse(403, 'web page origin', 'Not allowed from a web page.');
    tailHits = tailHits.filter((t) => now - t < 10 * 60000);
    if (tailHits.length >= 10) return refuse(429, 'rate limit', 'Too many tries; wait 10 minutes.');
    tailHits.push(now);
    if (!/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(ip) || !login) return refuse(403, 'not via tailnet', 'Turn on Tailscale on this phone, then open Guitar Tabs again.');
    const [who, status] = await Promise.all([tsJson(['whois', ip]), tsJson(['status'])]);
    const owner = status && status.Self ? status.User?.[String(status.Self.UserID)]?.LoginName : '';
    const wl = who?.UserProfile?.LoginName || '';
    if (!owner || wl !== owner || login !== owner || (who?.Node?.Tags || []).length) return refuse(403, 'not the tailnet owner', 'This device is not allowed to connect.');
    const token = addToken();
    closePairWindow();
    log('tabs: glasses app paired over the tailnet; pairing window closed');
    return send(res, 200, { ok: true, token });
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0; const parts = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
      req.on('end', () => resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  }

  async function handleHttp(req, res, url, { send }) {
    // The app runs in the Even app's web view (another origin); no cookies, bearer token only.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'content-type, authorization');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const p = url.pathname;
    if (req.method === 'GET' && p === '/tabs/status') return send(res, 200, { ok: true });
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    const now = Date.now();
    if (p === '/tabs/pair/tailnet') return pairTailnet(req, res, send);
    if (p === '/tabs/pair/start' || p === '/tabs/pair/finish') {
      let body = {}; try { const b = await readBody(req, 2048); body = b.length ? JSON.parse(b.toString()) : {}; } catch (e) { return send(res, 400, { error: e.message }); }
      if (p === '/tabs/pair/start') {
        pairHits = pairHits.filter((t) => now - t < 10 * 60000);
        if (pairHits.length >= 5) return send(res, 429, { ok: false, error: 'Too many pairing attempts; wait 10 minutes.' });
        pairHits.push(now);
        const code = String(randomInt(0, 1e6)).padStart(6, '0');
        const shown = showCode(`Guitar Tabs pairing code\n\n${code.slice(0, 3)} ${code.slice(3)}\n\nType it on your phone in the Guitar Tabs app. If you did not ask for this, ignore it.`);
        if (!shown) return send(res, 409, { ok: false, error: 'Open Claude or Dashboard on your glasses first: the code is shown there.' });
        pending = { code, exp: now + 5 * 60000, attempts: 0 };
        log('tabs: pairing code shown on glasses');
        return send(res, 200, { ok: true });
      }
      const code = String(body.code || '').replace(/\D/g, '');
      if (!pending || now > pending.exp) { pending = null; return send(res, 410, { ok: false, error: 'No active code. Start again.' }); }
      if (++pending.attempts > 5) { pending = null; return send(res, 429, { ok: false, error: 'Too many wrong codes. Start again.' }); }
      if (!safeEq(code, pending.code)) return send(res, 403, { ok: false, error: 'Wrong code.' });
      pending = null;
      log('tabs: glasses app paired');
      return send(res, 200, { ok: true, token: addToken() });
    }
    const h = req.headers.authorization || '';
    if (!checkToken(h.startsWith('Bearer ') ? h.slice(7).trim() : '')) return send(res, 401, { ok: false, error: 'Not paired' });
    try {
      if (p === '/tabs/stt') {
        const pcm = await readBody(req, MAX_PCM_BYTES + 4096);
        if (pcm.length < MIN_PCM_BYTES) return send(res, 200, { ok: true, text: '' });
        const text = String((await transcribe(pcm.subarray(0, pcm.length - (pcm.length % 2)))) || '').replace(/\s+/g, ' ').trim();
        log(`tabs: heard "${text.slice(0, 60)}"`);
        return send(res, 200, { ok: true, text });
      }
      let body = {}; try { const b = await readBody(req, 8192); body = b.length ? JSON.parse(b.toString()) : {}; } catch (e) { return send(res, 400, { error: e.message }); }
      if (p === '/tabs/search') {
        const q = cleanQuery(body.q);
        if (!q) return send(res, 400, { ok: false, error: 'Say a song name' });
        // speech often garbles the artist: if nothing matches, drop words from the end and retry
        let used = q, results = await search(q);
        for (let words = q.split(' '), k = 0; !results.length && words.length > 1 && k < 3; k++) {
          words = words.slice(0, -1); used = words.join(' ');
          results = await search(used);
        }
        log(`tabs: search "${q}" (${used}) -> ${results.length}`);
        return send(res, 200, { ok: true, q: used, results });
      }
      if (p === '/tabs/get') {
        const u = String(body.url || '');
        if (!/^https:\/\/tabs\.ultimate-guitar\.com\/tab\/[\w\-/%.]+$/.test(u)) return send(res, 400, { ok: false, error: 'bad url' });
        return send(res, 200, { ok: true, ...(await getTab(u)) });
      }
    } catch (e) {
      log(`tabs: ${p} failed: ${e.message}`);
      return send(res, 502, { ok: false, error: e.name === 'TimeoutError' ? 'Tab site timed out' : e.message });
    }
    return send(res, 404, { error: 'not found' });
  }

  return { handleHttp, checkToken, status: () => ({ cached: cached() }) };
}
