// POST /remote: a small remote control (the Apple Watch app, scripts) for whatever is on the glasses.
// Own token, 5 requests a second, 4 KB bodies. Tailnet and loopback only: server.mjs answers 404 to anything that came
// through the public Funnel before this code runs (public-gate.mjs). Contract and replies: docs/REMOTE.md.
import { timingSafeEqual } from 'node:crypto';

const RATE = 5;          // requests per second, all callers together
const BODY_MAX = 4096;
/** Every accepted action -> what it is. `clear` is the old name for a tap (it dismissed a card). */
const ACTIONS = new Map([
  ['tap', 'click'], ['clear', 'click'], ['double_tap', 'double'],
  ['swipe_up', 'scroll_up'], ['scroll_up', 'scroll_up'], ['swipe_down', 'scroll_down'], ['scroll_down', 'scroll_down'],
  ['talk_start', 'start'], ['talk_stop', 'stop'], ['talk_toggle', 'toggle'],
]);

/**
 * @param dashboard (what) => Promise<{status, ...reply}> | null. null = no Dashboard session is connected.
 * @param oldApp    the Claude on G2 app: { count(), gesture(g), talk(state), talking(), busy() }
 */
export function createRemoteRoute({ token, remoteToken, dashboard, oldApp, readJson, send, log = () => {} }) {
  const same = (given, expected) => {
    if (!expected) return false;
    const a = Buffer.from(given), b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  /** REMOTE_TOKEN or BRIDGE_TOKEN, in the Authorization header only. Returns 'remote' | 'main' | null. */
  function who(req) {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return null;
    const given = h.slice(7).trim();
    return same(given, remoteToken) ? 'remote' : same(given, token) ? 'main' : null;
  }
  let hits = [];
  function limited() {
    const now = Date.now();
    hits = hits.filter((t) => now - t < 1000);
    if (hits.length >= RATE) return true;
    hits.push(now);
    return false;
  }

  return async function handle(req, res) {
    if (limited()) { log('remote: rate limited'); return send(res, 429, { ok: false, error: 'rate limited' }); }
    const from = who(req);
    if (!from) { log('remote: unauthorized'); return send(res, 401, { error: 'unauthorized' }); }
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
    let body;
    try { body = await readJson(req, BODY_MAX); } catch (e) { return send(res, 400, { ok: false, error: e.message }); }
    const action = typeof body?.action === 'string' ? body.action : '', what = ACTIONS.get(action);
    if (!what) { log(`remote: rejected action ${JSON.stringify(action.slice(0, 40))} (${from})`); return send(res, 400, { ok: false, error: 'invalid action' }); }

    // Dashboard first: it is the one app in daily use. The old app gets the action only when no Dashboard is connected.
    let dash;
    try { dash = await dashboard(what); } catch (e) { log(`remote: ${action} failed: ${e.message}`); return send(res, 500, { ok: false, error: 'dashboard error' }); }
    if (dash) {
      const { status, ...reply } = dash;
      log(`remote: ${action} (${from}) dashboard ${status}${reply.code ? ` ${reply.code}` : ''}`);
      return send(res, status, reply);
    }
    if (!oldApp.count()) { log(`remote: ${action} (${from}) - glasses not connected`); return send(res, 409, { ok: false, code: 'not_connected', error: 'glasses not connected' }); }
    if (what === 'double') return send(res, 409, { ok: false, code: 'unsupported', error: 'the Claude app has no double tap' });
    if (['start', 'stop', 'toggle'].includes(what)) oldApp.talk(what === 'toggle' ? (oldApp.talking() ? 'stop' : 'start') : what);
    else oldApp.gesture(what);
    log(`remote: ${action} (${from}) glasses=${oldApp.count()} talking=${oldApp.talking()}`);
    return send(res, 200, { ok: true, app: 'claude', glasses: oldApp.count(), talking: oldApp.talking(), busy: oldApp.busy() });
  };
}
