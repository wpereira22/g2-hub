// The watchdog's patience, with a made-up hub: no launchctl call is made (--dry-run), no live
// state or log is touched. usage: node tests/watchdog.test.mjs
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let fail = 0; const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const WD = new URL('../watchdog/watchdog.mjs', import.meta.url).pathname;
let delay = 0, dead = false; // what the made-up service does with a request
const srv = createServer((req, res) => { if (dead) return req.socket.destroy(); setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }, delay); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;
function rig(only, extra = {}) {
  const D = mkdtempSync(join(tmpdir(), 'wd-test-')), S = join(D, 'state.json'), L = join(D, 'log.txt'), P = join(D, 'presence.json');
  const envv = { ...process.env, WD_STATE: S, WD_LOG: L, WD_PRESENCE: P, WD_ONLY: only, WD_HUB_URL: url, WD_HUB_TIMEOUT_MS: '600', WD_BUSY_GRACE_MS: '180000', ...extra };
  return {
    presence: (connected) => writeFileSync(P, JSON.stringify({ connected })),
    age: (ms) => { const j = JSON.parse(readFileSync(S, 'utf8')); for (const k of ['hub']) if (j[k]?.downSince) j[k].downSince -= ms; writeFileSync(S, JSON.stringify(j)); }, // pretend the outage began earlier
    // the server lives in this process, so the watchdog is run without blocking it
    run: (svc) => new Promise((res) => { import('node:child_process').then(({ spawn }) => { const p = spawn(process.execPath, [WD, '--dry-run'], { env: { ...envv, WD_FAKE_SVC: JSON.stringify(svc) }, stdio: 'ignore' }); p.on('exit', res); }); }),
    log: () => (existsSync(L) ? readFileSync(L, 'utf8') : ''), lines: () => (existsSync(L) ? readFileSync(L, 'utf8').trim().split('\n').filter(Boolean) : []),
  };
}
const ALIVE = { domain: true, loaded: true, runs: 5, pid: 4242 }, GONE = { domain: true, loaded: true, runs: 5, pid: null };
const restarts = (w) => w.lines().filter((l) => /would restart/.test(l)).length;

// a hub that answers, but slowly (the machine is busy): never touched
let w = rig('hub'); w.presence(true); delay = 300;
for (let i = 0; i < 4; i++) await w.run(ALIVE);
ok(restarts(w) === 0 && !/NO ANSWER|DOWN/.test(w.log()), 'a hub that answers within the limit, however often, is never restarted');

// a hub that stops answering while glasses are connected and its process is running
w = rig('hub'); w.presence(true); dead = true;
await w.run(ALIVE); await w.run(ALIVE);
ok(restarts(w) === 0 && /restart held back \(miss 2 of 3 needed\)/.test(w.log()), 'two misses in a row: no restart (it took two before), and the log says it was held back');
await w.run(ALIVE);
ok(restarts(w) === 0 && /restart held back \(process running, glasses connected, no answer for \d+ s of the 180 s allowed\)/.test(w.log()), `three misses, process running, glasses connected: still held back, with the reason  [${w.lines().at(-1).replace(/^\S+ \S+ /, '')}]`);
w.age(200000); await w.run(ALIVE);
ok(restarts(w) === 1, 'unresponsive for over 3 minutes: now it is restarted');
dead = false; delay = 0; await w.run(ALIVE);
ok(/back up after 4 failed check\(s\), 1 restart\(s\)/.test(w.log()), 'and when it answers again the outage is closed in the log');

// no glasses connected: three misses are enough
w = rig('hub'); w.presence(false); dead = true;
await w.run(ALIVE); await w.run(ALIVE);
ok(restarts(w) === 0, 'no glasses connected, two misses: not yet');
await w.run(ALIVE);
ok(restarts(w) === 1, 'no glasses connected, three misses: restarted');

// the process is not running at all: glasses or not, three misses
w = rig('hub'); w.presence(true);
await w.run(GONE); await w.run(GONE); await w.run(GONE);
ok(restarts(w) === 1 && /: DOWN \(check 3/.test(w.log()), 'the hub process is gone: restarted at the third miss even with glasses "connected" (that report is stale)');

// one slow minute then fine: nothing happens
w = rig('hub'); w.presence(false); dead = true; await w.run(ALIVE); dead = false; await w.run(ALIVE);
ok(restarts(w) === 0 && /back up after 1 failed check/.test(w.log()), 'one missed check and then an answer: no restart');


// the old values still work
w = rig('hub', { WD_FAILS: '2', WD_BUSY_GRACE_MS: '0' }); w.presence(true); dead = true;
await w.run(ALIVE); await w.run(ALIVE);
ok(restarts(w) === 1, 'with WD_FAILS=2 and WD_BUSY_GRACE_MS=0 it behaves as before: a restart at the second miss, glasses or not');

// ---- the speech server (off unless WD_WHISPER_LABEL is set) ----
let broken = true, clips = 0;
const speech = createServer((req, res) => { req.resume(); req.on('end', () => { clips++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(broken ? '{"error":"failed to process audio"}' : '{"text":""}'); }); });
await new Promise((r) => speech.listen(0, '127.0.0.1', r));
const HD = mkdtempSync(join(tmpdir(), 'wd-speech-')), HF = join(HD, 'speech.json');
const heard = (fails, ago = 1000) => writeFileSync(HF, JSON.stringify({ fails, lastFailAt: Date.now() - ago, lastOkAt: 0 }));
const W = { G2_SPEECH_HEALTH_FILE: HF, WD_WHISPER_URL: `http://127.0.0.1:${speech.address().port}/` }, ON = { ...W, WD_WHISPER_LABEL: 'com.example.whisper' };
const kicks = (x) => x.lines().filter((l) => /would restart com\.example\.whisper/.test(l)).length;

heard(9); w = rig('whisper', W); await w.run(ALIVE);
ok(clips === 0 && kicks(w) === 0, 'speech: with no label set, nothing is sent and nothing is restarted');
heard(2); w = rig('whisper', ON); await w.run(ALIVE);
ok(clips === 0 && kicks(w) === 0, 'speech: two failed clips are not enough');
heard(5, 3600000); await w.run(ALIVE); ok(clips === 0, 'speech: failures from an hour ago are not acted on');
heard(3); await w.run(ALIVE); ok(clips === 1 && kicks(w) === 1, 'speech: three failed clips and a failed test clip: restarted once');
heard(6); await w.run(ALIVE); ok(clips === 1 && kicks(w) === 1, 'speech: still inside the wait after a restart: left alone');
broken = false; w = rig('whisper', { ...ON, WD_WHISPER_BACKOFF_MS: '0' }); heard(4); clips = 0; await w.run(ALIVE); await w.run(ALIVE);
ok(clips === 1 && kicks(w) === 0 && /a test clip works: left alone/.test(w.log()), 'speech: the test clip works: no restart, and the same old failures are not looked at twice');
broken = true; w = rig('whisper', ON); heard(4); await w.run({ domain: true, loaded: false });
ok(kicks(w) === 0 && /no such service loaded; nothing restarted/.test(w.log()), 'speech: a service someone unloaded is not started again');
w = rig('whisper', { ...ON, WD_WHISPER_BACKOFF_MS: '0', WD_WHISPER_MAX: '2' }); heard(4); dead = false; for (let i = 0; i < 5; i++) await w.run(ALIVE);
ok(kicks(w) === 2 && w.lines().filter((l) => /Speech to text is down/.test(l)).length === 1, 'speech: after the last try it stops, and says so once');
speech.close();

// the waits and the memory between outages, without a server
const { shouldProbe, afterProbe, newState, DEFAULTS } = await import('../watchdog/speech-check.mjs');
{ let s = newState(), t = 1e12; const waits = [], bad = () => ({ fails: 3, lastFailAt: t });
  for (let i = 0; i < 5; i++) { const r = afterProbe(s, false, t); s = r.st; waits.push((s.nextAt - t) / 60000); t = s.nextAt; }
  ok(waits.join() === '2,4,8,16,32', `speech: each wait is twice the one before  [${waits.join()} min]`);
  s = afterProbe(newState(), false, t).st; s = afterProbe(s, true, t + 60000).st; t += 90000;
  ok(!shouldProbe(s, bad(), t) && shouldProbe(s, bad(), t + 60000), 'speech: works, then breaks again within the wait: no second restart until the wait is over');
  t += 60000; ok(afterProbe(s, false, t).st.restarts === 2, 'speech: breaking again soon counts on');
  ok(afterProbe(s, false, t + DEFAULTS.calmMs).st.restarts === 1, 'speech: after an hour of working it starts from the first step'); }
srv.close();
console.log(fail ? `${fail} FAILED` : 'ALL PASS'); process.exit(fail ? 1 : 0);
