// When should the speech server be restarted? Pure decisions, no I/O, so they can be tested without a server.
//
// The evidence is what really happened: the hub counts clips that failed in a row (bridge/speech.mjs). After enough of them
// the watchdog sends one second of silence itself. Only if that fails too is the server restarted. Then it waits, twice as
// long each time (2, 4, 8, 16, 32 minutes), and after the last try it stops and says so once.

export const DEFAULTS = {
  fails: 3,                 // clips that failed in a row before anything is done
  freshMs: 30 * 60000,      // failures older than this are not acted on
  backoffMs: 2 * 60000,     // wait after the first restart; doubles each time
  maxRestarts: 5,
  calmMs: 60 * 60000,       // working this long: the next outage starts again from the first step
};
const blank = () => ({ trouble: false, restarts: 0, nextAt: 0, clearedAt: 0, okSince: 0, notified: false });

/** Is a test clip worth sending now? `health` is the hub's file (or null). */
export function shouldProbe(st, health, now, cfg = DEFAULTS) {
  if (now < (st.nextAt || 0)) return false; // still in the wait after a restart, even if it worked in between
  if (st.trouble) return true;
  if (!health || !(health.fails >= cfg.fails)) return false;
  return health.lastFailAt > (st.clearedAt || 0) && now - health.lastFailAt <= cfg.freshMs;
}
/** The test clip was answered (ok) or not. Returns the new state and what to do: {st, restart, note, log}. */
export function afterProbe(prev, ok, now, cfg = DEFAULTS) {
  const st = { ...blank(), ...prev };
  if (ok) {
    const log = st.trouble ? `working again after ${st.restarts} restart(s)` : 'clips failed, but a test clip works: left alone';
    return { st: { ...st, trouble: false, clearedAt: now, okSince: now, notified: false }, restart: false, note: false, log };
  }
  // It worked for a good while since the last outage: this is a new one, so begin at the short wait again.
  if (!st.trouble && st.okSince && now - st.okSince >= cfg.calmMs) st.restarts = 0;
  st.trouble = true;
  if (st.restarts >= cfg.maxRestarts) {
    const note = !st.notified;
    return { st: { ...st, notified: true, nextAt: now + cfg.backoffMs * 2 ** cfg.maxRestarts }, restart: false, note, log: `still failing after ${st.restarts} restarts: no more restarts` };
  }
  const wait = cfg.backoffMs * 2 ** st.restarts;
  st.restarts += 1; st.nextAt = now + wait;
  return { st, restart: true, note: false, log: `a test clip failed too: restart ${st.restarts} of ${cfg.maxRestarts}, next look in ${Math.round(wait / 60000)} min` };
}
export const newState = blank;
