// Run state from a phone: the running app on the phone posts how the run is going (heart rate from the watch included)
// every 10 seconds, and the Dashboard's Run screen shows it. This file is the hub's half: pairing, tokens, the latest
// post of each phone, and the words for a heart rate that is live, old or missing. The contract is docs/VITALS.md.
//
//   POST /vitals/pair        {device}      -> {ok, id, secret, code}      the glasses ask "Allow this phone?" with the same code
//   POST /vitals/pair/check  {id, secret}  -> {ok, state, token?}         waiting | allowed (token, once) | refused | expired
//   POST /vitals             (Bearer) run state                           -> {ok, showing, next_s}
//   GET  /vitals             (Bearer) what the hub has from this phone    -> {ok, run}
//
// Every phone has its own token, only its sha256 is kept, and a token is good for /vitals and nothing else. A phone can
// read back only what it sent. Run state lives in memory: it is not written to disk and heart rates are not logged.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { clean } from './textfit.mjs';

const POST_EVERY_S = 10;
const ASK_MS = 2 * 60000;        // how long the glasses keep asking
const LIVE_S = 30;               // a heart rate this fresh is "now" (three posts)
const OLD_S = 5 * 60;            // up to here it is shown with its age; after that there is no reading
const QUIET_S = 35;              // no post for this long: say so
const GONE_S = 10 * 60;          // no post for this long: the run is over as far as the screen goes
const MAX_PHONES = 5;
const STATES = new Set(['running', 'paused', 'ended', 'idle']);
const WATCH = new Set(['ok', 'none', 'not_allowed', 'unknown']);

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return timingSafeEqual(x, y); };
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** A phone's post -> clean values, or null when it is not run state. A field that is missing or absurd becomes null. */
export function parseRun(b) {
  if (!b || typeof b !== 'object' || !STATES.has(b.state)) return null;
  return {
    state: b.state,
    run: typeof b.run === 'string' ? clean(b.run).slice(0, 64) : '',
    elapsed_s: num(b.elapsed_s, 0, 7 * 86400),
    distance_m: num(b.distance_m, 0, 1e6),
    pace_s_per_km: num(b.pace_s_per_km, 60, 7200),
    steps_per_min: num(b.steps_per_min, 1, 300),
    hr_bpm: num(b.hr_bpm, 25, 250),
    hr_age_s: num(b.hr_age_s, 0, 86400) ?? 0, // seconds since it was measured, so the two clocks need not agree
    watch: WATCH.has(b.watch) ? b.watch : 'unknown',
  };
}
export const ago = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s ago` : `${Math.round(s / 60)} min ago`);

/** The heart rate line. It always has something to show, and an old number never looks like a live one. */
export function heart(p, now) {
  if (p?.hr) {
    const age = Math.max(0, (now - p.hr.at) / 1000);
    if (age <= LIVE_S) return { state: 'live', bpm: p.hr.bpm, age_s: age, text: String(Math.round(p.hr.bpm)) };
    if (age <= OLD_S) return { state: 'old', bpm: p.hr.bpm, age_s: age, text: `${Math.round(p.hr.bpm)}  (${ago(age)})` };
  }
  const why = p?.watch === 'none' ? 'No Watch' : p?.watch === 'not_allowed' ? 'Allow Health on the Watch' : 'No reading';
  return { state: 'none', bpm: null, age_s: null, text: `--  ${why}` };
}

/**
 * @param tokensFile   where the phones' token hashes are kept
 * @param writeSecret  (file, content) => void, mode 600
 * @param glasses      () => how many glasses are connected (nobody to ask = no pairing)
 * @param changed      () => void, called when a screen may have to be drawn again
 */
export function createVitals({ tokensFile, writeSecret, glasses, showing = () => false, changed = () => {}, log = console.log, now = Date.now }) {
  const phones = new Map(); // token hash -> {at, ...run state, hr: {bpm, at} | null, last}
  const posts = new Map();  // token hash -> times of recent posts
  let ask = null;           // the one pairing in progress: {id, secret, code, device, until, state, token}
  let asks = [];

  const tokens = () => { try { const l = JSON.parse(readFileSync(tokensFile, 'utf8')).phones; return Array.isArray(l) ? l : []; } catch { return []; } };
  function phoneOf(req) {
    const h = String(req.headers.authorization || ''), t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (t.length < 32) return null;
    const mine = sha(t);
    return tokens().some((x) => same(x.sha256 || '', mine)) ? mine : null;
  }
  /** The pairing in progress, brought up to date: unanswered it expires, and an answer nobody picks up is dropped. */
  const settle = () => {
    if (!ask || now() < ask.until) return ask;
    if (ask.state === 'waiting') { ask.state = 'expired'; ask.until = now() + ASK_MS; changed(); } else ask = null;
    return ask;
  };

  /** What the glasses should ask right now, or null. */
  const pending = () => { const a = settle(); return a?.state === 'waiting' ? { id: a.id, code: a.code, device: a.device } : null; };
  function answer(id, yes) {
    const a = settle(); if (!a || a.id !== id || a.state !== 'waiting') return false;
    if (yes) {
      const token = randomBytes(32).toString('base64url');
      try { writeSecret(tokensFile, JSON.stringify({ phones: [...tokens().slice(-(MAX_PHONES - 1)), { device: a.device, sha256: sha(token), created: new Date(now()).toISOString() }] }, null, 1)); }
      catch (e) { a.state = 'refused'; log(`vitals: could not save the phone: ${e.message}`); changed(); return false; }
      a.token = token;
    }
    a.state = yes ? 'allowed' : 'refused'; a.until = now() + ASK_MS; // time to pick the answer up
    log(`vitals: phone ${yes ? 'allowed' : 'refused'} on the glasses`); changed(); return true;
  }

  function store(key, r) {
    const was = phones.get(key), t = now(), sameRun = was && was.run === r.run && was.state !== 'ended' && was.state !== 'idle';
    let hr = r.hr_bpm !== null ? { bpm: r.hr_bpm, at: t - r.hr_age_s * 1000 } : null;
    if (sameRun && was.hr && (!hr || was.hr.at > hr.at)) hr = was.hr; // the last good reading of this run is kept, with its age
    const over = r.state === 'ended' || r.state === 'idle';
    const last = r.state === 'ended' ? { distance_m: r.distance_m, elapsed_s: r.elapsed_s } : was?.last || null;
    phones.set(key, { ...r, at: t, hr: over ? null : hr, last });
  }
  /** The run to show: the phone heard from last that is running or paused; otherwise the last run that ended, if any. */
  function current() {
    const t = now(), all = [...phones.values()].sort((a, b) => b.at - a.at);
    const live = all.find((p) => (p.state === 'running' || p.state === 'paused') && t - p.at < GONE_S * 1000);
    return { live: live || null, quiet_s: live && t - live.at > QUIET_S * 1000 ? Math.round((t - live.at) / 1000) : 0, last: all.find((p) => p.last)?.last || null };
  }

  async function handle(req, res, url, { readJson, send }) {
    const path = url.pathname, post = req.method === 'POST';
    // The phone app is a native app and sends no web origin. A page open in a browser has no business here.
    if (/^https?:/i.test(String(req.headers.origin || ''))) return send(res, 403, { ok: false, error: 'not from a web page' });
    let body = {};
    const read = async () => { try { body = await readJson(req, 4096); return body && typeof body === 'object'; } catch { return false; } };

    if (path === '/vitals/pair' && post) {
      if (!await read()) return send(res, 400, { ok: false, error: 'bad json' });
      const t = now(); asks = asks.filter((x) => t - x < 10 * 60000);
      if (asks.length >= 5) return send(res, 429, { ok: false, error: 'Too many tries. Wait 10 minutes.' });
      if (pending()) return send(res, 409, { ok: false, code: 'busy', error: 'The glasses are already asking about a phone.' });
      if (!glasses()) return send(res, 409, { ok: false, code: 'no_glasses', error: 'Open Dashboard on your glasses first.' });
      asks.push(t);
      const code = String(randomInt(0, 1e6)).padStart(6, '0');
      ask = { id: randomBytes(9).toString('base64url'), secret: randomBytes(24).toString('base64url'), code, device: clean(String(body.device || 'A phone')).replace(/\s+/g, ' ').trim().slice(0, 40) || 'A phone', until: t + ASK_MS, state: 'waiting', token: null };
      log('vitals: a phone asks to connect; the glasses show its code'); changed();
      return send(res, 200, { ok: true, id: ask.id, secret: ask.secret, code: `${code.slice(0, 3)} ${code.slice(3)}`, expires_s: ASK_MS / 1000, check_every_s: 2 });
    }
    if (path === '/vitals/pair/check' && post) {
      if (!await read()) return send(res, 400, { ok: false, error: 'bad json' });
      const a = settle();
      if (!a || !same(body.id || '', a.id) || !same(body.secret || '', a.secret)) return send(res, 404, { ok: false, error: 'no such request' });
      const token = a.state === 'allowed' ? a.token : null;
      const reply = { ok: true, state: a.state, ...(token ? { token } : {}) };
      if (a.state !== 'waiting') ask = null; // the answer is given once
      return send(res, 200, reply);
    }
    if (path !== '/vitals') return send(res, 404, { error: 'not found' });

    const key = phoneOf(req);
    if (!key) return send(res, 401, { ok: false, error: 'not paired' });
    if (req.method === 'GET') {
      const p = phones.get(key), t = now();
      return send(res, 200, { ok: true, run: p ? { state: p.state, run: p.run, elapsed_s: p.elapsed_s, distance_m: p.distance_m, pace_s_per_km: p.pace_s_per_km, steps_per_min: p.steps_per_min, watch: p.watch, posted_s_ago: Math.round((t - p.at) / 1000), heart: heart(p, t) } : null });
    }
    if (!post) return send(res, 405, { error: 'method not allowed' });
    const t = now(), hits = (posts.get(key) || []).filter((x) => t - x < 10000);
    if (hits.length >= 10) return send(res, 429, { ok: false, error: 'slow down', next_s: POST_EVERY_S });
    hits.push(t); posts.set(key, hits);
    const r = await read() ? parseRun(body) : null;
    if (!r) return send(res, 400, { ok: false, error: 'not run state' });
    store(key, r); changed();
    return send(res, 200, { ok: true, showing: !!showing(), next_s: POST_EVERY_S });
  }
  return { handle, pending, answer, current, heart: (p) => heart(p, now()) };
}
