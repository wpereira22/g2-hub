// Public (Tailscale Funnel) gate for the hub.
// Funnel publishes ONLY https://<your-hub>:10000/glasses (plus the paths that were already
// public: /c/<secret>/mcp, /dash/mcp, /dash/oauth*, /.well-known/oauth-*). Anything else that arrives from the
// internet gets a bare 404, and the only WebSocket allowed is the Dashboard's, with a token marked "public" in
// ~/.config/g2-dashboard/app-tokens.json, sent in the Sec-WebSocket-Protocol header ("t.<token>"), never in the URL.
// Failed public auth is rate limited per client IP and globally, with lockouts. Tokens are never logged.

const MIN = 60000;
const PER_IP = { fails: 5, windowMs: 10 * MIN, lockMs: 30 * MIN };
const GLOBAL = { fails: 30, windowMs: 10 * MIN, lockMs: 10 * MIN };
const CONNECT_PER_IP = { n: 30, windowMs: MIN };   // successful connects too, so a stolen token can't hammer it

/** True when the request came through Tailscale Funnel (from the internet), not the tailnet or loopback. */
export function isPublic(req) {
  if (req.headers['tailscale-funnel-request']) return true;
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (!xff) return false;   // direct loopback connection (local agents)
  return !isPrivateIp(xff);
}
function isPrivateIp(ip) {
  ip = ip.replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  const m = ip.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) { const a = +m[1], b = +m[2]; return a === 100 && b >= 64 && b <= 127; }   // tailnet CGNAT 100.64/10
  return /^fd7a:115c:a1e0:/i.test(ip);   // tailnet IPv6
}
export function clientIp(req) {
  return (String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?').slice(0, 64);
}

/** Paths that were public before this gate and must keep working over Funnel. */
export function publicHttpAllowed(pathname) {
  return pathname.startsWith('/c/') || pathname === '/dash/mcp' || pathname.startsWith('/dash/oauth') || pathname.startsWith('/.well-known/oauth-');
}

/** The token from "Sec-WebSocket-Protocol: dash.v1, t.<token>" (browsers can't set Authorization on a WebSocket). */
export function protocolToken(req) {
  const list = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim());
  const t = list.find((p) => p.startsWith('t.'));
  return t ? t.slice(2) : '';
}

export function createGate(log = console.log) {
  const fails = new Map();   // ip -> [timestamps]
  const locks = new Map();   // ip -> until
  const conns = new Map();   // ip -> [timestamps]
  let globalFails = [], globalLock = 0;
  const trim = (arr, ms, now) => arr.filter((t) => now - t < ms);

  function locked(ip, now = Date.now()) {
    if (globalLock > now) return 'global';
    const u = locks.get(ip); if (u && u > now) return 'ip';
    if (u) locks.delete(ip);
    return '';
  }
  function fail(ip, why) {
    const now = Date.now();
    const f = trim(fails.get(ip) || [], PER_IP.windowMs, now); f.push(now); fails.set(ip, f);
    globalFails = trim(globalFails, GLOBAL.windowMs, now); globalFails.push(now);
    if (f.length >= PER_IP.fails) { locks.set(ip, now + PER_IP.lockMs); fails.delete(ip); log(`public-gate: ${ip} locked out for ${PER_IP.lockMs / MIN} min after ${PER_IP.fails} failed tries`); }
    if (globalFails.length >= GLOBAL.fails && globalLock <= now) { globalLock = now + GLOBAL.lockMs; log(`public-gate: ${GLOBAL.fails} failed tries in ${GLOBAL.windowMs / MIN} min, public access paused for ${GLOBAL.lockMs / MIN} min`); }
    log(`public-gate: refused ${ip} (${why})`);
  }
  function connectOk(ip) {
    const now = Date.now();
    const c = trim(conns.get(ip) || [], CONNECT_PER_IP.windowMs, now); c.push(now); conns.set(ip, c);
    if (fails.size > 5000) fails.clear(); if (conns.size > 5000) conns.clear(); if (locks.size > 5000) locks.clear();
    return c.length <= CONNECT_PER_IP.n;
  }
  return { locked, fail, connectOk, status: () => ({ lockedIps: [...locks.values()].filter((u) => u > Date.now()).length, globalLock: globalLock > Date.now() }) };
}
