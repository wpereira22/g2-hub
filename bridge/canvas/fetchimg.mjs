// Canvas: safe image fetcher for a PUBLIC connector (SSRF guard).
// - http/https only, ports 80/443/8080/8443, no credentials in the URL
// - DNS resolved here; every resolved address must be public, and the socket connects to the vetted IP
//   (custom lookup => pinned, no DNS rebinding; Host header and TLS SNI stay the hostname)
// - manual redirects (max 3), each re-vetted; 10 s total; 8 MB streamed cap; raster magic bytes required
// - data: URLs decoded with a ~6 MB cap
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export class FetchError extends Error {}

const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const BAD_SUFFIXES = ['.ts.net', '.local', '.internal', '.localhost', '.localdomain', '.home.arpa', '.arpa', '.lan', '.intranet', '.corp', '.home'];

const v4Block = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) v4Block.addSubnet(a, p, 'ipv4');
const v6Block = new net.BlockList();
for (const [a, p] of [['::', 128], ['::1', 128], ['::', 96], ['100::', 64], ['2001::', 32], ['2001:10::', 28], ['2001:20::', 28], ['2001:db8::', 32],
  ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fd7a:115c:a1e0::', 48], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) v6Block.addSubnet(a, p, 'ipv6');
const v6Global = new net.BlockList(); v6Global.addSubnet('2000::', 3, 'ipv6');

function expand6(ip) {
  // -> array of 8 numbers
  let s = ip.toLowerCase().split('%')[0];
  const m4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m4) { const o = m4[2].split('.').map(Number); s = m4[1] + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16); }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail !== null && tail ? tail.split(':') : [];
  const fill = tail !== null ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((x) => parseInt(x || '0', 16));
}
const v4of = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** true if the literal IP address is publicly routable (not loopback/private/tailnet/link-local/multicast/reserved). */
export function isPublicIp(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return !v4Block.check(ip, 'ipv4');
  if (fam !== 6) return false;
  const g = expand6(ip);
  if (g.length !== 8 || g.some((x) => !(x >= 0 && x <= 0xffff))) return false;
  // Embedded IPv4 forms: mapped ::ffff:a.b.c.d, NAT64 64:ff9b::/96 and 64:ff9b:1::/48, 6to4 2002::/16, IPv4-compatible ::/96.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPublicIp(v4of(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b) return isPublicIp(v4of(g[6], g[7]));
  if (g[0] === 0x2002) return isPublicIp(v4of(g[1], g[2]));
  const norm = g.map((x) => x.toString(16)).join(':');
  if (!v6Global.check(norm, 'ipv6')) return false;
  return !v6Block.check(norm, 'ipv6');
}

function badHostname(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || !h.includes('.') && !net.isIP(h)) return true;
  return BAD_SUFFIXES.some((s) => h.endsWith(s));
}

function vetUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new FetchError('invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchError('only http(s) URLs are allowed');
  if (u.username || u.password) throw new FetchError('URLs with credentials are not allowed');
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) throw new FetchError('port not allowed (80, 443, 8080, 8443 only)');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (!isPublicIp(host)) throw new FetchError('address not allowed (private or reserved)'); }
  else if (badHostname(host)) throw new FetchError('host not allowed');
  return { u, host, port };
}

/** dns lookup replacement used by http(s).request: resolves, refuses if ANY address is non-public, returns vetted addresses. */
function pinnedLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  const done = (err, list) => {
    if (err) return cb(err);
    if (options && options.all) return cb(null, list);
    return cb(null, list[0].address, list[0].family);
  };
  if (net.isIP(hostname)) {
    if (!isPublicIp(hostname)) return done(new FetchError('address not allowed (private or reserved)'));
    return done(null, [{ address: hostname, family: net.isIP(hostname) }]);
  }
  if (badHostname(hostname)) return done(new FetchError('host not allowed'));
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return done(new FetchError(`DNS lookup failed (${err.code || 'error'})`));
    if (!addrs || !addrs.length) return done(new FetchError('DNS lookup returned nothing'));
    if (addrs.some((a) => !isPublicIp(a.address))) return done(new FetchError('host resolves to a private or reserved address'));
    let list = addrs;
    if (options && options.family) list = addrs.filter((a) => a.family === options.family);
    if (!list.length) return done(new FetchError('no address of the requested family'));
    done(null, list);
  });
}

export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0 && buf[3] === 0x2a)) return 'image/tiff';
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (/^(avif|avis)$/.test(brand)) return 'image/avif';
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return null;
}

function decodeDataUrl(src, maxBytes) {
  const comma = src.indexOf(',');
  if (comma < 0) throw new FetchError('malformed data: URL');
  const meta = src.slice(5, comma).toLowerCase();
  const payload = src.slice(comma + 1);
  const isB64 = /;base64$/.test(meta);
  const mime = meta.split(';')[0];
  if (mime && !mime.startsWith('image/')) throw new FetchError('data: URL must be an image/* type');
  if (mime === 'image/svg+xml') throw new FetchError('SVG is not supported; send PNG/JPEG');
  let buf;
  if (isB64) {
    const clean = payload.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new FetchError('malformed base64 in data: URL');
    if (Math.floor(clean.length * 3 / 4) > maxBytes) throw new FetchError(`data: URL image too large (max ${Math.round(maxBytes / 1048576)} MB)`);
    buf = Buffer.from(clean, 'base64');
  } else {
    if (payload.length > maxBytes * 3) throw new FetchError('data: URL image too large');
    try { buf = Buffer.from(decodeURIComponent(payload), 'latin1'); } catch { throw new FetchError('malformed data: URL'); }
  }
  if (buf.length > maxBytes) throw new FetchError('data: URL image too large');
  const type = sniffImage(buf);
  if (!type) throw new FetchError('data: URL is not a supported raster image (PNG/JPEG/GIF/WebP/BMP/TIFF/AVIF/HEIC)');
  return { buffer: buf, contentType: type, source: 'data' };
}

function requestOnce(u, port, signal, maxBytes) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ''), port, path: u.pathname + u.search, method: 'GET',
      headers: { 'user-agent': 'g2-canvas/1.0 (image fetch)', accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', 'accept-encoding': 'identity' },
      lookup: pinnedLookup, agent: false, signal, servername: net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? undefined : u.hostname,
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) { res.resume(); return resolve({ redirect: res.headers.location, code }); }
      if (code !== 200) { res.resume(); return reject(new FetchError(`image server answered HTTP ${code}`)); }
      const len = Number(res.headers['content-length'] || 0);
      if (len > maxBytes) { res.destroy(); return reject(new FetchError(`image too large (max ${Math.round(maxBytes / 1048576)} MB)`)); }
      const parts = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); reject(new FetchError(`image too large (max ${Math.round(maxBytes / 1048576)} MB)`)); return; }
        parts.push(c);
      });
      res.on('end', () => resolve({ buffer: Buffer.concat(parts, size), contentType: String(res.headers['content-type'] || '') }));
      res.on('error', (e) => reject(e instanceof FetchError ? e : new FetchError(`download failed (${e.code || e.message})`)));
    });
    req.on('error', (e) => reject(e instanceof FetchError ? e : e.cause instanceof FetchError ? e.cause
      : new FetchError(e.name === 'AbortError' ? 'image download timed out (10 s)' : `download failed (${e.code || e.message})`)));
    req.end();
  });
}

/** Fetch an image safely. Returns {buffer, contentType, source}. Throws FetchError with a short, model-readable reason. */
export async function fetchImage(source, { maxBytes = 8 * 1024 * 1024, dataMax = 6 * 1024 * 1024, timeoutMs = 10000, maxRedirects = 3 } = {}) {
  if (typeof source !== 'string') throw new FetchError('source must be a string');
  const src = source.trim();
  if (/^data:/i.test(src)) return decodeDataUrl(src, dataMax);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let current = src;
    for (let hop = 0; ; hop++) {
      const { u, port } = vetUrl(current);
      const r = await requestOnce(u, port, ac.signal, maxBytes);
      if (r.redirect) {
        if (hop >= maxRedirects) throw new FetchError('too many redirects');
        try { current = new URL(r.redirect, u).href; } catch { throw new FetchError('bad redirect'); }
        continue;
      }
      const type = sniffImage(r.buffer);
      if (!type) throw new FetchError(/svg/i.test(r.contentType) ? 'SVG is not supported; use PNG/JPEG' : 'not a supported raster image (PNG/JPEG/GIF/WebP/BMP/TIFF/AVIF/HEIC)');
      return { buffer: r.buffer, contentType: type, source: 'url' };
    }
  } catch (e) {
    if (ac.signal.aborted) throw new FetchError('image download timed out (10 s)');
    throw e instanceof FetchError ? e : new FetchError(`download failed (${e.message})`);
  } finally { clearTimeout(timer); }
}
