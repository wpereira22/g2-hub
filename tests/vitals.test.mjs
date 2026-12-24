// Run state from a phone: pairing on the glasses, tokens, and every way a heart rate can be missing. A real HTTP server
// on a free loopback port, a fake phone and fake glasses. usage: node --test tests/vitals.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const D = mkdtempSync(join(tmpdir(), 'vitals-')); process.env.DASH_CFG_DIR = D;
writeFileSync(join(D, 'menu.json'), JSON.stringify({ list: ['tabs', 'run'] }));
const { createDashboard } = await import('../bridge/dashboard/index.mjs');
const { createVitals, parseRun, heart } = await import('../bridge/vitals.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const readJson = (req, limit) => new Promise((ok, no) => { const p = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > limit) no(new Error('too large')); else p.push(c); }); req.on('end', () => { try { ok(JSON.parse(Buffer.concat(p).toString() || '{}')); } catch (e) { no(e); } }); });
const logs = [];

class Ws extends EventEmitter { constructor() { super(); this.readyState = 1; this.views = []; } send(s) { const m = JSON.parse(s); if (m.type === 'dash_view') this.views.push(m); } ping() { this.emit('pong'); } terminate() {} close() { this.readyState = 3; this.emit('close', 1000); } }
function glasses(dash) {
  const ws = new Ws(); dash.attach(ws); const up = (o) => ws.emit('message', Buffer.from(JSON.stringify(o)), false);
  up({ type: 'hello', app: 'dashboard', build: 'test', caps: ['raw', 'list'] });
  const part = (id) => String((ws.views.at(-1)?.raw?.texts || []).find((t) => t.id === id)?.text ?? '');
  return { ws, part, frames: () => ws.views.length, text: () => (ws.views.at(-1)?.raw?.texts || []).map((t) => t.text).join('\n'), g: async (gesture) => { up({ type: 'gesture', gesture }); await sleep(20); }, close: () => ws.close() };
}
const dash = createDashboard({ transcribe: async () => '', log: (m) => logs.push(m) });
const srv = createServer((req, res) => void dash.handleHttp(req, res, new URL(req.url, 'http://x'), { readJson, send }));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const call = async (path, { token, body, method = 'POST', headers = {} } = {}) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body || {}) }); return { http: r.status, ...(await r.json()) }; };
test.after(() => { srv.close(); rmSync(D, { recursive: true, force: true }); });
const RUN = { state: 'running', run: 'r1', elapsed_s: 950, distance_m: 2930, pace_s_per_km: 324, steps_per_min: 164, hr_bpm: 142, hr_age_s: 2, watch: 'ok' };
const values = (g) => g.part(4).split('\n');
let token = '';

test('no glasses: the phone is told to open Dashboard, and nothing is pending', async () => {
  const r = await call('/vitals/pair', { body: { device: 'Phone' } });
  assert.equal(r.http, 409); assert.equal(r.error, 'Open Dashboard on your glasses first.');
});
test('pairing: the same code on both, a stray tap in the first second does nothing, a tap allows, the token comes once', async () => {
  const g = glasses(dash), before = g.text();
  const p = await call('/vitals/pair', { body: { device: 'Test phone' } });
  assert.equal(p.ok, true); assert.match(p.code, /^\d{3} \d{3}$/);
  assert.match(g.text(), /Allow this phone\?/); assert.ok(g.text().includes(p.code), 'the glasses show the code the phone shows'); assert.match(g.text(), /Test phone/);
  await g.g('click'); assert.match(g.text(), /Allow this phone\?/, 'a tap meant for the screen before is not a yes');
  assert.equal((await call('/vitals/pair/check', { body: { id: p.id, secret: p.secret } })).state, 'waiting');
  assert.equal((await call('/vitals/pair/check', { body: { id: p.id, secret: 'guess' } })).http, 404);
  assert.equal((await call('/vitals/pair', { body: { device: 'Another' } })).http, 409, 'one question at a time');
  await sleep(1050); await g.g('scroll_down'); assert.match(g.text(), /Allow this phone\?/, 'a swipe is not an answer');
  await g.g('click'); assert.ok(!/Allow this phone\?/.test(g.text())); assert.match(g.text(), /Phone allowed/); assert.ok(before.length > 0);
  const c = await call('/vitals/pair/check', { body: { id: p.id, secret: p.secret } });
  assert.equal(c.state, 'allowed'); assert.ok(c.token.length >= 40); token = c.token;
  assert.equal((await call('/vitals/pair/check', { body: { id: p.id, secret: p.secret } })).http, 404, 'the token is given once');
  const file = readFileSync(join(D, 'vitals-phones.json'), 'utf8');
  assert.ok(!file.includes(token) && /sha256/.test(file)); assert.equal(statSync(join(D, 'vitals-phones.json')).mode & 0o777, 0o600);
  g.close();
});
test('a double tap refuses, and no token is made', async () => {
  const g = glasses(dash), p = await call('/vitals/pair', { body: {} }); await sleep(1050); await g.g('double');
  assert.match(g.text(), /Phone refused/);
  const c = await call('/vitals/pair/check', { body: { id: p.id, secret: p.secret } }); assert.equal(c.state, 'refused'); assert.equal(c.token, undefined);
  assert.equal(JSON.parse(readFileSync(join(D, 'vitals-phones.json'), 'utf8')).phones.length, 1); g.close();
});
test('only a paired phone, never a web page, and only sensible data', async () => {
  assert.equal((await call('/vitals', { body: RUN })).http, 401);
  assert.equal((await call('/vitals', { token: 'x'.repeat(43), body: RUN })).http, 401);
  assert.equal((await call('/vitals', { token, body: RUN, headers: { origin: 'https://evil.example' } })).http, 403);
  assert.equal((await call('/vitals', { token, body: 'not json' })).http, 400);
  assert.equal((await call('/vitals', { token, body: { state: 'flying' } })).http, 400);
  assert.equal(parseRun({ state: 'running', hr_bpm: 900 }).hr_bpm, null); assert.equal(parseRun({ state: 'running', hr_bpm: '142' }).hr_bpm, null);
  assert.equal(dash.checkToken(token), false, 'a vitals token does not open the Dashboard socket');
});
test('the Run screen: five lines in fixed places, live, and nothing vanishes when a value is missing', async () => {
  const g = glasses(dash); await g.g('scroll_down'); assert.match(g.text(), /Start a run on your phone/);
  const r = await call('/vitals', { token, body: RUN }); assert.equal(r.next_s, 10); assert.equal(r.showing, true);
  assert.equal(g.part(3), 'HEART\nPACE\nMILES\nTIME\nSTEPS'); assert.deepEqual(values(g), ['142', '8:41 /mi', '1.82', '15:50', '164 /min']);
  await call('/vitals', { token, body: { state: 'running', run: 'r2', watch: 'none' } });
  assert.equal(g.part(3), 'HEART\nPACE\nMILES\nTIME\nSTEPS'); assert.deepEqual(values(g), ['--  No Watch', '--', '--', '--', '--']);
  await call('/vitals', { token, body: { state: 'running', run: 'r3', watch: 'not_allowed' } }); assert.equal(values(g)[0], '--  Allow Health on the Watch');
  await call('/vitals', { token, body: { state: 'running', run: 'r3', watch: 'ok' } }); assert.equal(values(g)[0], '--  No reading');
  const mine = await call('/vitals', { token, method: 'GET' }); assert.equal(mine.run.heart.state, 'none'); assert.equal(mine.run.heart.bpm, null);
  await call('/vitals', { token, body: { ...RUN, run: 'r3', state: 'ended' } }); assert.match(g.text(), /Last run:\s+1\.82 mi\s+in\s+15:50/);
  assert.ok(!logs.some((l) => /142|bpm/.test(l)), 'heart rates are not in the log'); g.close();
});
test('time passes: live, then old with its age, then no reading; a quiet phone is named; the next run starts clean', () => {
  let t = 1e12; const file = join(D, 'v2.json'), key = 'k'.repeat(43); writeFileSync(file, '{}');
  const v = createVitals({ tokensFile: file, writeSecret: writeFileSync, glasses: () => 1, now: () => t, log() {} }); void key;
  const out = []; const post = (o, tok) => new Promise((ok) => v.handle({ method: 'POST', headers: { authorization: `Bearer ${tok}` } }, {}, new URL('http://x/vitals'), { readJson: async () => o, send: (_r, c, b) => { out.push(c); ok(b); } }));
  const start = () => new Promise((ok) => v.handle({ method: 'POST', headers: {} }, {}, new URL('http://x/vitals/pair'), { readJson: async () => ({}), send: (_r, _c, b) => ok(b) }));
  const check = (p) => new Promise((ok) => v.handle({ method: 'POST', headers: {} }, {}, new URL('http://x/vitals/pair/check'), { readJson: async () => p, send: (_r, c, b) => ok({ c, ...b }) }));
  return (async () => {
    const lost = await start(); t += 121000; assert.equal(v.pending(), null); assert.equal(v.answer(lost.id, true), false, 'too late to allow'); assert.equal((await check(lost)).state, 'expired');
    const p = await start(); assert.ok(v.answer(p.id, true)); const tok = (await check(p)).token, now = () => v.current().live;
    await post(RUN, tok); assert.equal(v.heart(now()).text, '142');
    t += 10000; await post({ ...RUN, hr_bpm: null }, tok); assert.equal(v.heart(now()).state, 'live', 'one post without a reading keeps the last good one');
    t += 40000; await post({ ...RUN, hr_bpm: null }, tok); assert.equal(v.heart(now()).text, '142  (52 s ago)');
    t += 90000; assert.equal(v.heart(now()).text, '142  (2 min ago)'); assert.equal(v.current().quiet_s, 90);
    t += 300000; assert.equal(v.heart(now()).state, 'none', 'five minutes old is not a heart rate any more');
    await post({ ...RUN, run: 'next', hr_bpm: null }, tok); assert.equal(v.heart(now()).text, '--  No reading', 'the last run\'s number is not carried over');
    t += 11 * 60000; assert.equal(v.current().live, null, 'a phone that died does not leave a run on the screen');
    for (let i = 0; i < 12; i++) await post(RUN, tok); assert.equal(out.at(-1), 429);
    writeFileSync(file, '{"phones":[]}'); await post(RUN, tok); assert.equal(out.at(-1), 401, 'taking the phone out of the file cuts it off at once');
    assert.equal(heart(null, t).text, '--  No reading');
  })();
});
test('run is not in the menu: /vitals does not exist', async () => {
  writeFileSync(join(D, 'menu.json'), JSON.stringify({ list: ['tabs'] })); await sleep(5100);
  assert.equal((await call('/vitals', { token, body: RUN })).http, 404); assert.equal((await call('/vitals/pair')).http, 404);
});
