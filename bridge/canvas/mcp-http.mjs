// Canvas: AUTHLESS Streamable HTTP MCP endpoint at /c/<secret>/mcp (stateless, application/json responses).
// - STATELESS by design: no mcp-session-id is ever issued, and any mcp-session-id a client sends (e.g. one cached by
//   claude.ai from before a hub restart) is ignored, so existing connectors keep working across restarts without re-initialize.
// - push source label for the glasses: via the public proxy (x-forwarded-*) -> 'claude.ai'; local with
//   x-canvas-source: claude-code (stdio bridge) -> 'Claude Code'; anything else -> 'Claude'.
// - secret from ~/.config/g2-canvas/connector.json, re-read when its mtime changes (rotation without restart)
// - exact path match, constant time; any other /c/* path -> plain 404 "not found"; repeated bad paths -> client gets 404 for 15 min
// - per-client + global rate limits -> 429 JSON-RPC error; never 401, never WWW-Authenticate, never a redirect
import { connectorMtime, readConnector, connectorPath, safeEqual } from './config.mjs';

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = SUPPORTED[0];
const BODY_MAX = 8 * 1024 * 1024; // canvas_image (data: URLs) and canvas_deck
const SMALL_MAX = 256 * 1024; // everything else
const BATCH_MAX = 10;
const BIG_TOOLS = new Set(['canvas_image', 'canvas_deck']);
const READ_TOOLS = new Set(['canvas_state']);
const MIN = 60000, HOUR = 3600000;
const TOOLS_CHANGED_AT = Date.parse('2026-12-08T03:30:00Z'); // last time the tool list changed
const listNoticeAt = new Map(); // client key -> last list_changed notice
const LIMITS = {
  badPaths: [10, 10 * MIN], blockMs: 15 * MIN,
  client: [[60, MIN], [600, HOUR]], global: [[300, MIN], [3000, HOUR]],
  pushClient: [[20, MIN]], pushGlobal: [[40, MIN]],
};
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-max-age': '600',
};
const INSTRUCTIONS = 'G2 Canvas: a display-only screen on the wearer\'s Even Realities G2 smart glasses (576x288, green monochrome). '
  + 'Use the canvas_* tools to show a card, image, chart, list, big number, status or a deck of pages. Each push becomes the newest item of a feed of 20 '
  + '(shown at once unless the wearer is reading something else, then a small toast). Pushes made while the glasses are off are kept and shown as NEW when Canvas opens. '
  + 'Headers are automatic unless you pass header; long text pages by whole lines. Keep content short and glanceable. Text is displayed verbatim and never executed. '
  + 'Look: glass panels made of light (Apple Liquid Glass style); short text, big numbers and charts read best; images get a glass frame; pass style: "lite" for faster updates. '
  + 'Three ways to deliver (shown in the Dashboard app\'s Inbox, drawn as glass panels; new items never jump onto the screen, they wait with a badge): '
  + 'canvas_message (simple: a few lines, optional choices like Approve/Decline), canvas_artifact (a document laid out like markdown: headings, lists, tables, charts, big numbers, pictures; use it for anything bigger than the lens), '
  + 'canvas_app (a mini app as data: lists, steps with timers, detail screens, confirms). The wearer\'s taps come back via canvas_app_result (it can wait); a tap is never a spoken yes, so anything risky still needs their spoken yes. '
  + 'The older canvas_* tools still work. These tools cannot send messages or control devices; canvas_app_result reads only the choices the wearer made in your own pushes.';

function prune(hits, now, maxMs) { while (hits.length && now - hits[0] >= maxMs) hits.shift(); }
function over(hits, rules, now) { for (const [n, ms] of rules) { let c = 0; for (let i = hits.length - 1; i >= 0 && now - hits[i] < ms; i--) c++; if (c >= n) return true; } return false; }
function hit(hits, rules, now) { prune(hits, now, Math.max(...rules.map((r) => r[1]))); if (over(hits, rules, now)) return true; hits.push(now); return false; }

export function createMcpHttp({ tools, callTool, log = console.log }) {
  let secretPath = null, mtime = -1;
  function currentPath() {
    const m = connectorMtime();
    if (m !== mtime) {
      mtime = m;
      const c = readConnector();
      secretPath = c ? connectorPath(c.secret) : null;
      log(`canvas: connector secret ${c ? 'loaded' : 'missing; public MCP answers 404'}`);
    }
    return secretPath;
  }

  // ---------- clients and limits ----------
  const clients = new Map(); // key -> {hits, push, bad, blockedUntil, seen}
  const global = { hits: [], push: [] };
  function state(key, now) {
    let s = clients.get(key);
    if (!s) {
      if (clients.size >= 5000) { // prune idle entries
        for (const [k, v] of clients) if (v.blockedUntil < now && now - v.seen > HOUR) clients.delete(k);
        if (clients.size >= 5000) clients.delete(clients.keys().next().value);
      }
      s = { hits: [], push: [], bad: [], blockedUntil: 0, seen: now };
      clients.set(key, s);
    }
    s.seen = now;
    return s;
  }
  // Tailscale serve/funnel proxies with Go's ReverseProxy, which APPENDS the peer address to X-Forwarded-For,
  // so the right-most entry is the one the proxy saw (client-supplied entries sit to its left and are ignored).
  function clientKey(req) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    return (xff.length ? xff[xff.length - 1] : req.socket?.remoteAddress || '?').slice(0, 64);
  }
  let headerLogs = 0;
  function logProxyHeaders(req, key) {
    if (headerLogs >= 5) return;
    headerLogs++;
    const names = Object.keys(req.headers).filter((h) => /^(x-forwarded-|x-real-ip|forwarded|tailscale-|true-client-ip|cf-connecting-ip)/.test(h));
    const fwd = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'tailscale-funnel-request'].map((h) => (req.headers[h] ? `${h}=${String(req.headers[h]).slice(0, 80)}` : null)).filter(Boolean);
    log(`canvas: proxy headers [${names.join(',')}] ${fwd.join(' ')} -> client key ${key}`);
  }
  const badLogAt = new Map();
  function sourceOf(req) {
    const h = req.headers;
    if (h['x-forwarded-for'] || h['x-forwarded-host'] || h['tailscale-funnel-request']) return 'claude.ai';
    if (String(h['x-canvas-source'] || '').toLowerCase() === 'claude-code') return 'Claude Code';
    return 'Claude';
  }

  // ---------- responses ----------
  function plain404(req, res) {
    req.resume();
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'content-length': 9, 'cache-control': 'no-store' });
    res.end('not found');
  }
  function json(res, code, obj, extra = {}) {
    const b = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b), 'cache-control': 'no-store', ...CORS, ...extra });
    res.end(b);
  }
  const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > BODY_MAX) { req.resume(); return reject(Object.assign(new Error('request body too large'), { code: 413 })); }
      const parts = []; let size = 0, done = false;
      req.on('data', (c) => {
        if (done) return;
        size += c.length;
        if (size > BODY_MAX) { done = true; req.resume(); reject(Object.assign(new Error('request body too large'), { code: 413 })); return; }
        parts.push(c);
      });
      req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(parts, size)); } });
      req.on('error', (e) => { if (!done) { done = true; reject(e); } });
    });
  }
  const isModernVersion = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v > LATEST;

  // ---------- JSON-RPC ----------
  async function one(m, ctx) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || m.jsonrpc !== '2.0') return rpcErr(m?.id, -32600, 'invalid request');
    if (typeof m.method !== 'string') return null; // a response object from the client: ignore
    const isRequest = m.id !== undefined && m.id !== null;
    if (!isRequest) return null; // notifications/* and other notifications: accepted, no reply
    if (typeof m.id !== 'string' && typeof m.id !== 'number') return rpcErr(null, -32600, 'invalid id');
    const p = m.params && typeof m.params === 'object' ? m.params : {};
    switch (m.method) {
      case 'initialize': {
        const pv = typeof p.protocolVersion === 'string' && SUPPORTED.includes(p.protocolVersion) ? p.protocolVersion : LATEST;
        const ci = p.clientInfo && typeof p.clientInfo === 'object' ? `${String(p.clientInfo.name || '?').slice(0, 40)}/${String(p.clientInfo.version || '?').slice(0, 20)}` : '?';
        log(`canvas: mcp initialize from ${ctx.key} client=${ci.replace(/[^\x20-\x7e]/g, '')} asked=${String(p.protocolVersion || '').slice(0, 20)} -> ${pv}`);
        return { jsonrpc: '2.0', id: m.id, result: {
          protocolVersion: pv,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'g2-canvas', title: 'G2 Canvas', version: '2.0.0' },
          instructions: INSTRUCTIONS,
        } };
      }
      case 'ping': return { jsonrpc: '2.0', id: m.id, result: {} };
      case 'tools/list': return { jsonrpc: '2.0', id: m.id, result: { tools } };
      case 'tools/call': {
        const name = typeof p.name === 'string' ? p.name : '';
        if (!READ_TOOLS.has(name)) {
          const now = Date.now();
          if (hit(ctx.st.push, LIMITS.pushClient, now) || hit(global.push, LIMITS.pushGlobal, now)) { ctx.limited = true; return rpcErr(m.id, -32000, 'rate limited: too many pushes, wait a minute'); }
        }
        let r;
        try { r = await callTool(name, p.arguments, { source: ctx.source }); } catch (e) { r = { ok: false, error: 'internal error' }; log(`canvas: callTool threw: ${String(e.message).slice(0, 200)}`); }
        log(`canvas: mcp tools/call ${name.replace(/[^\w-]/g, '').slice(0, 40)} from ${ctx.key} -> ${r.ok === false ? 'error' : 'ok'}`);
        return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.ok === false } };
      }
      default: return rpcErr(m.id, -32601, `method not found: ${m.method.slice(0, 60)}`);
    }
  }

  async function handle(req, res, url) {
    const now = Date.now();
    const key = clientKey(req);
    const st = state(key, now);
    if (st.blockedUntil > now) return plain404(req, res);
    const p = currentPath();
    if (!p || !safeEqual(url.pathname, p)) {
      prune(st.bad, now, LIMITS.badPaths[1]);
      st.bad.push(now);
      if (st.bad.length > LIMITS.badPaths[0]) { st.blockedUntil = now + LIMITS.blockMs; st.bad = []; log(`canvas: client ${key} blocked for 15 min after repeated bad /c/ paths`); }
      else if (now - (badLogAt.get(key) || 0) > MIN) { badLogAt.set(key, now); if (badLogAt.size > 2000) badLogAt.clear(); log(`canvas: bad /c/ path from ${key}`); }
      return plain404(req, res);
    }
    logProxyHeaders(req, key);
    if (hit(st.hits, LIMITS.client, now) || hit(global.hits, LIMITS.global, now)) {
      req.resume();
      return json(res, 429, rpcErr(null, -32000, 'rate limited: too many requests'), { 'retry-after': '60' });
    }
    if (req.method === 'OPTIONS') { req.resume(); res.writeHead(204, { ...CORS, 'content-length': 0 }); return res.end(); }
    if (req.method !== 'POST') {
      req.resume();
      return json(res, 405, rpcErr(null, -32000, req.method === 'GET' ? 'method not allowed: no SSE stream; POST JSON-RPC' : 'method not allowed'), { allow: 'POST, OPTIONS' });
    }
    // Accept header: lenient (missing or */* is fine). Content-Type: lenient too, the body must parse as JSON.
    let raw;
    try { raw = await readBody(req); } catch (e) { return json(res, e.code === 413 ? 413 : 400, rpcErr(null, -32600, e.message), e.code === 413 ? { connection: 'close' } : {}); }
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, rpcErr(null, -32700, 'parse error')); }
    const batch = Array.isArray(body);
    const msgs = batch ? body : [body];
    if (!msgs.length) return json(res, 400, rpcErr(null, -32600, 'empty batch'));
    if (msgs.length > BATCH_MAX) return json(res, 400, rpcErr(null, -32600, `batch too large (max ${BATCH_MAX})`));
    if (raw.length > SMALL_MAX && !msgs.every((m) => m && m.method === 'tools/call' && BIG_TOOLS.has(m.params?.name))) {
      return json(res, 413, rpcErr(null, -32600, 'request too large (only canvas_image/canvas_deck may exceed 256 KB)'));
    }
    // A newer-protocol (stateless 2026+) client: answer 400 with a legacy marker so it falls back to initialize.
    const hdrModern = isModernVersion(req.headers['mcp-protocol-version']);
    const modernMsg = (m) => m && typeof m === 'object' && m.method !== 'initialize' && typeof m.method === 'string'
      && (hdrModern || m.method === 'server/discover' || (m.params?._meta && typeof m.params._meta === 'object' && 'io.modelcontextprotocol/protocolVersion' in m.params._meta));
    if (!batch && modernMsg(body) && body.id !== undefined && body.id !== null) {
      log(`canvas: modern-protocol request (${String(body.method).slice(0, 40)}) from ${key} -> 400 legacy fallback`);
      return json(res, 400, rpcErr(body.id, -32600, `Bad Request: legacy server, send initialize (supports ${SUPPORTED.slice(0, 3).join(', ')})`));
    }
    const ctx = { key, st, limited: false, source: sourceOf(req) };
    const out = (await Promise.all(msgs.map((m) => one(m, ctx)))).filter(Boolean);
    // When the tool list changes: This endpoint has no standing SSE stream, so a client that accepts
    // SSE gets notifications/tools/list_changed inside the SSE answer to one of its requests: once an hour per client,
    // for 7 days after the change. JSON-only clients keep getting plain JSON.
    if (!batch && out.length === 1 && !ctx.limited && body.method !== 'initialize' && String(req.headers.accept || '').includes('text/event-stream')
      && now - TOOLS_CHANGED_AT < 7 * 24 * HOUR && now - (listNoticeAt.get(key) || 0) > HOUR) {
      listNoticeAt.set(key, now); if (listNoticeAt.size > 2000) listNoticeAt.clear();
      log(`canvas: tools/list_changed sent to ${key} (SSE answer to ${String(body.method).slice(0, 30)})`);
      const ev = (o) => `event: message\ndata: ${JSON.stringify(o)}\n\n`;
      const b = ev({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + ev(out[0]);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(b), ...CORS });
      return res.end(b);
    }
    if (!out.length) { res.writeHead(202, { ...CORS, 'content-length': 0, 'cache-control': 'no-store' }); return res.end(); }
    return json(res, !batch && ctx.limited ? 429 : 200, batch ? out : out[0], !batch && ctx.limited ? { 'retry-after': '60' } : {});
  }

  return { handle };
}
