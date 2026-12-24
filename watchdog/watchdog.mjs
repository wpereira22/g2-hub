#!/usr/bin/env node
// g2 watchdog. Run once a minute by launchd (see the README for an example plist).
// Checks the glasses hub (127.0.0.1:8799). A hub that misses 3 checks in a row is restarted with launchctl. A crash
// loop (launchd "runs" up by 3+ in 5 min) or a hub still down after 3 restarts gets ONE short note pushed through the
// Canvas connector (canvas_message) per outage. It never texts or emails. Log: ~/Library/Logs/g2-bridge/watchdog.log
//
// It is tolerant of a slow but alive hub. An early version restarted after two missed 5-second checks and killed an
// overloaded hub three times in ten minutes while someone was talking through the glasses. Now: a check may take 15 s;
// a restart needs 3 misses in a row; and a hub whose process is running with glasses connected is left alone until it
// has been unresponsive for 3 minutes. Every restart that is held back is logged with the reason. The limits are
// WD_HUB_TIMEOUT_MS, WD_FAILS and WD_BUSY_GRACE_MS. The launchd label is WD_HUB_LABEL (default com.example.g2-hub).
//
// Off unless WD_WHISPER_LABEL is set: the same care for the speech server. A server can be up and still fail every clip
// (seen after a GPU reset), so "does it answer" is not enough. See speech-check.mjs for the rules.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConnector, connectorPath, HUB_URL } from '../bridge/canvas/config.mjs';
import { HEALTH_FILE, SAMPLE_RATE, sendClip } from '../bridge/speech.mjs';
import { DEFAULTS as SPEECH, newState, shouldProbe, afterProbe } from './speech-check.mjs';

const HOME = homedir();
const HERE = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const STATE = env.WD_STATE || join(HERE, 'state.json');
const LOG = env.WD_LOG || join(HOME, 'Library/Logs/g2-bridge/watchdog.log');
const TIMEOUT_MS = { hub: Number(env.WD_HUB_TIMEOUT_MS || 15000) }; // how long one check may take
const FAILS_BEFORE_RESTART = Number(env.WD_FAILS || 3);        // misses in a row before a restart (one check a minute)
const BUSY_GRACE_MS = Number(env.WD_BUSY_GRACE_MS || 180000);  // a running hub with glasses connected: unresponsive this long before a restart
const PRESENCE = env.WD_PRESENCE || join(HOME, '.config/g2-dashboard/presence.json'); // the hub's own "glasses connected" (its last word, if it has gone quiet)
const HUB_PROBE = env.WD_HUB_URL || 'http://127.0.0.1:8799/';
const ONLY = env.WD_ONLY || '';                                // tests: check one target only
const FAKE_SVC = env.WD_FAKE_SVC ? JSON.parse(env.WD_FAKE_SVC) : null; // tests: what launchd would say
const HUB_LABEL = env.WD_HUB_LABEL || 'com.example.g2-hub';
const WHISPER_LABEL = env.WD_WHISPER_LABEL || '';               // empty = the speech check is off
const WHISPER_PROBE = env.WD_WHISPER_URL || env.WHISPER_URL || 'http://127.0.0.1:8178/inference';
const WHISPER_TIMEOUT_MS = Number(env.WD_WHISPER_TIMEOUT_MS || 20000);
const SPEECH_CFG = { ...SPEECH, fails: Number(env.WD_WHISPER_FAILS || SPEECH.fails), backoffMs: Number(env.WD_WHISPER_BACKOFF_MS || SPEECH.backoffMs), maxRestarts: Number(env.WD_WHISPER_MAX || SPEECH.maxRestarts) };
const DRY = process.argv.includes('--dry-run');
const MAX_RESTARTS = 3;

const TARGETS = {
  hub: { name: 'Glasses hub', domain: `gui/${process.getuid()}`, label: HUB_LABEL, sudo: false,
    plist: join(HOME, `Library/LaunchAgents/${HUB_LABEL}.plist`) },
};

mkdirSync(dirname(LOG), { recursive: true });
const stamp = () => new Date().toLocaleString('sv-SE', { hour12: false });
const log = (m) => appendFileSync(LOG, `${stamp()} ${m}\n`);
const load = () => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; } };
const save = (s) => writeFileSync(STATE, JSON.stringify(s, null, 1));

function launchctl(t, args) {
  const cmd = t.sudo ? 'sudo' : 'launchctl';
  const argv = t.sudo ? ['-n', 'launchctl', ...args] : args;
  return execFileSync(cmd, argv, { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
}
function svc(t) { // { domain: bool, loaded: bool, runs, pid }
  if (FAKE_SVC) return FAKE_SVC;
  try { launchctl(t, ['print', t.domain]); } catch { return { domain: false, loaded: false }; }
  try {
    const out = launchctl(t, ['print', `${t.domain}/${t.label}`]);
    const num = (k) => { const m = out.match(new RegExp(`^\\s*${k} = (\\d+)`, 'm')); return m ? Number(m[1]) : null; };
    return { domain: true, loaded: true, runs: num('runs'), pid: num('pid') };
  } catch { return { domain: true, loaded: false }; }
}

async function probe(key) {
  try {
    const r = await fetch(HUB_PROBE, { signal: AbortSignal.timeout(TIMEOUT_MS[key]) });
    return r.status < 500; // 401 = up and guarding
  } catch { return false; }
}

async function notify(title, text) {
  if (DRY) { log(`dry-run: would push note "${title}: ${text}"`); return true; }
  try {
    const c = readConnector();
    if (!c) throw new Error('no canvas connector');
    const r = await fetch(HUB_URL.replace(/\/+$/, '') + connectorPath(c.secret), { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', 'x-canvas-source': 'watchdog' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'canvas_message', arguments: { title, text, tone: 'warn' } } }) });
    const j = await r.json().catch(() => null);
    if (!j || j.error || j.result?.isError) throw new Error(`hub said ${r.status} ${JSON.stringify(j?.error || j?.result?.content || '').slice(0, 160)}`);
    log(`note pushed through Canvas: ${title}`);
    return true;
  } catch (e) { log(`note push failed (${e.message}); will retry next run`); return false; }
}

function restart(t, s) {
  if (DRY) { log(`dry-run: would restart ${t.label}`); return; }
  try {
    if (!s.loaded) launchctl(t, ['bootstrap', t.domain, t.plist]);
    else launchctl(t, ['kickstart', '-k', `${t.domain}/${t.label}`]);
    log(`${t.label}: ${s.loaded ? 'kickstart -k' : 'bootstrap'} sent`);
  } catch (e) { log(`${t.label}: restart failed: ${String(e.stderr || e.message).trim().slice(0, 200)}`); }
}

const state = load();
state.pending = state.pending || [];
const now = Date.now();
const hubUpNow = await probe('hub');
/** Glasses were connected, by the hub's own last report. */
const glassesConnected = () => { try { return JSON.parse(readFileSync(PRESENCE, 'utf8')).connected === true; } catch { return false; } };

for (const [key, t] of Object.entries(TARGETS)) {
  if (ONLY && ONLY !== key) continue;
  const st = state[key] = state[key] || { fails: 0, restarts: 0, notified: false, runsHist: [] };
  const up = key === 'hub' ? hubUpNow : await probe(key);
  const s = svc(t);

  // Crash-loop detection from launchd's run counter (a loop can look "up" at the minute mark).
  if (s.runs != null) {
    st.runsHist = [...(st.runsHist || []), [now, s.runs]].filter(([at]) => now - at <= 5 * 60000);
    const first = st.runsHist[0][1];
    if (s.runs < first) st.runsHist = [[now, s.runs]]; // launchd counter reset (reload/reboot)
    else if (s.runs - first >= 3 && !st.loopNotified) {
      log(`${t.label}: crash loop (runs ${first} -> ${s.runs} in 5 min)`);
      state.pending.push({ title: `${t.name} restarting over and over`, text: `${t.name} has restarted ${s.runs - first} times in 5 minutes. The watchdog has stopped interfering; it needs a look.` });
      st.loopNotified = true;
    }
    if (st.runsHist.length && s.runs === first && st.runsHist.length >= 5) st.loopNotified = false;
  }

  if (up) {
    if (st.fails) log(`${t.label}: back up after ${st.fails} failed check(s), ${st.restarts} restart(s)`);
    Object.assign(st, { fails: 0, restarts: 0, notified: false, downSince: 0 });
    continue;
  }
  st.fails += 1; if (!st.downSince) st.downSince = now;
  log(`${t.label}: ${s.pid != null ? 'NO ANSWER' : 'DOWN'} (check ${st.fails}; launchd ${s.domain ? (s.loaded ? `loaded pid=${s.pid ?? '-'} runs=${s.runs ?? '-'}` : 'not loaded') : 'no session'})`);

  if (st.loopNotified) continue; // do not fight a crash loop
  if (st.fails < FAILS_BEFORE_RESTART) { // grace: a busy machine, or KeepAlive/ThrottleInterval bringing it back
    if (st.fails >= 2) log(`${t.label}: restart held back (miss ${st.fails} of ${FAILS_BEFORE_RESTART} needed)`);
    continue;
  }
  // The hub's process is running and glasses are connected: a restart would cut the wearer off mid-sentence, and a slow hub
  // usually recovers by itself. Only an unresponsive stretch of BUSY_GRACE_MS earns a restart.
  if (key === 'hub' && s.pid != null && glassesConnected() && now - st.downSince < BUSY_GRACE_MS) {
    log(`${t.label}: restart held back (process running, glasses connected, no answer for ${Math.round((now - st.downSince) / 1000)} s of the ${Math.round(BUSY_GRACE_MS / 1000)} s allowed)`);
    continue;
  }
  if (st.restarts < MAX_RESTARTS) { st.restarts += 1; restart(t, s); }
  else if (!st.notified) {
    state.pending.push({ title: `${t.name} is down`, text: `${t.name} is down and ${MAX_RESTARTS} restarts did not bring it back. See ~/Library/Logs/g2-bridge/watchdog.log on the hub machine.` });
    st.notified = true;
  }
}

// The speech server: up is not enough, it has to transcribe. Nothing here runs unless WD_WHISPER_LABEL names its service.
if (WHISPER_LABEL && (!ONLY || ONLY === 'whisper')) {
  const t = { name: 'Speech to text', domain: `gui/${process.getuid()}`, label: WHISPER_LABEL, sudo: false };
  let health = null; try { health = JSON.parse(readFileSync(HEALTH_FILE, 'utf8')); } catch {}
  const st = state.whisper = { ...newState(), ...state.whisper };
  if (shouldProbe(st, health, now, SPEECH_CFG)) {
    let ok = true, why = '';
    try { await sendClip(WHISPER_PROBE, Buffer.alloc(SAMPLE_RATE * 2), { timeoutMs: WHISPER_TIMEOUT_MS }); } catch (e) { ok = false; why = e.name === 'TimeoutError' ? 'timed out' : e.message; }
    const s = ok ? null : svc(t);
    if (!ok && !s.loaded) { // someone unloaded it on purpose, or the label is wrong: starting it is not this script's call
      if (!st.unloaded) log(`${t.label}: speech is failing (${why}) and launchd has no such service loaded; nothing restarted`);
      st.unloaded = true;
    } else {
      const r = afterProbe(st, ok, now, SPEECH_CFG);
      state.whisper = r.st;
      log(`${t.label}: ${r.log}${why ? ` (${why}; ${health?.fails ?? '?'} clips failed in a row)` : ''}`);
      if (r.restart) restart(t, s);
      if (r.note) state.pending.push({ title: 'Speech to text is down', text: `The speech server fails every clip and ${SPEECH_CFG.maxRestarts} restarts did not help. Talking to the glasses will not work until it is looked at.` });
    }
  }
}

// Deliver queued notes once the hub can take them (a hub outage note waits until the hub is back).
if (state.pending.length && (hubUpNow || await probe('hub'))) {
  const keep = [];
  for (const n of state.pending) if (!(await notify(n.title, n.text))) keep.push(n);
  state.pending = keep.slice(-5);
}
const hourKey = new Date().getHours();
if (state.lastBeat !== hourKey) { state.lastBeat = hourKey; log(`ok-check: hub=${hubUpNow ? 'up' : 'down'}`); }
save(state);
