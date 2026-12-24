// Tabs follow-along: the matcher by itself, then the Dashboard's Tabs screen driven in-process by a fake phone with a
// made-up transcript (no network, no ports, no whisper). usage: node tests/tabs-follow.test.mjs (about 40 s)
// With WHISPER_URL set it also "sings" a song in real time (the Mac's `say` voice over a plucked guitar) into a real
// whisper.cpp server: WHISPER_URL=http://127.0.0.1:8178/inference node tests/tabs-follow.test.mjs (macOS only, ~80 s more)
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const tmp = mkdtempSync(join(tmpdir(), 'follow-'));
process.env.DASH_CFG_DIR = tmp; process.env.DASH_MENU_FILE = join(tmp, 'menu.json'); process.env.DASH_TABS_FILE = join(tmp, 'tabs-songs.json');
process.env.DASH_FOLLOW_EVERY_MS = '200'; process.env.DASH_FOLLOW_IDLE_MS = '5000';
const { createDashboard } = await import('../bridge/dashboard/index.mjs');
const { buildScroll } = await import('../bridge/dashboard/tabs-layout.mjs');
const { BUILTIN } = await import('../bridge/dashboard/tabs-songs.mjs');
const { createFollower, canFollow } = await import('../bridge/dashboard/tabs-follow.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0, n = 0; const ok = (c, m) => { n++; console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const grace = BUILTIN.find((s) => s.id === 'amazing-grace'), sc = buildScroll(grace);

// ---------- the matcher ----------
ok(canFollow(sc) && !canFollow(buildScroll(BUILTIN.find((s) => s.id === 'ode-to-joy'))), 'a song with lyrics can be followed; a tab without words cannot');
let f = createFollower(sc);
for (const t of ['', '[MUSIC]', '(upbeat music)', 'you', 'Thank you.', 'okay so the one thing I was going to say about dinner', 'Thanks for watching, see you in the next one']) f.hear(t);
ok(f.block === 0 && f.pos === 0, 'an intro, whisper\'s made-up words and talking leave it on the first line');
f.hear('Amazing grace how'); ok(f.block === 0, 'half a line: it stays on that line');
f.hear('Amazing grace how sweet the sound'); ok(f.block === 1, 'the line is sung: on to the next');
f.hear('Amazing grace how sweet the sound'); f.hear('Amazing grace how sweet the sound'); ok(f.block === 1, 'hearing the same words again does not move it');
f.hear('Amazing grace how sweet the sound that saved a rich like me'); ok(f.block === 2, 'a word written down wrong is fine');
f.cut(); f.hear('was blind but now I see'); ok(f.block === 4, 'a skipped line: it goes to the one being sung');
f = createFollower(sc); f.hear('through many dangers toils and snares'); const held = f.block; f.hear('through many dangers toils and snares I have already come'); ok(held === 0 && f.block === 10, 'a skipped verse: it goes there once it is heard twice');
f.cut(); f.hear('amazing grace how sweet the sound'); const once = f.block; f.hear('amazing grace how sweet the sound that saved a wretch'); ok(once === 10 && f.block === 1, 'back to the top: only when it is heard twice');
f.setBlock(6); f.hear('how precious did that grace appear'); ok(f.block === 7, 'moved by hand: it goes on from there');
const rep = buildScroll({ id: 'r', title: 'Rep', text: '[Chorus]\n[G]Carry the river home\n[C]Carry the river home\n[G]Carry the river home\n[D]Down to the silver sea\n[Verse]\n[G]Morning is breaking slow\n' });
f = createFollower(rep); const seen = [];
for (const t of ['carry the', 'carry the river home', 'carry the river home', 'carry the river home carry the river home', 'carry the river home carry the river home carry the river home']) { f.hear(t); seen.push(f.block); }
ok(seen.join() === '0,1,1,2,3', `a line that repeats counts once each time it is sung  [${seen.join()}]`);

// ---------- the screen, with a made-up transcript ----------
const txt = (c, id) => String((c.last()?.raw?.texts || []).find((t) => t.id === id)?.text || ''), flat = (c, id) => txt(c, id).replace(/\s+/g, ' ');
/** A fake phone on a fake socket: says hello like the Dashboard app, sends gestures, and opens or closes the microphone
 *  when the hub asks (remote_ptt) and says so, like apps/dashboard/src/app.ts. */
class FakeWs extends EventEmitter {
  constructor(c) { super(); this.readyState = 1; this.c = c; }
  send(s) { const m = JSON.parse(s); if (m.type === 'dash_view') { this.c.views.push(m); this.c.stamp?.(); } else if (m.type === 'remote_ptt' && !this.c.deaf) setTimeout(() => this.c.ring(m.state === 'start'), 5); }
  ping() { this.emit('pong'); } terminate() { this.close(); } close() { if (this.readyState !== 1) return; this.readyState = 3; this.emit('close', 1000); }
}
async function phone(dash, song) {
  const c = { views: [], mic: false, opened: 0, deaf: false }; c.ws = new FakeWs(c);
  const up = (o) => c.ws.emit('message', Buffer.from(JSON.stringify(o)), false);
  c.audio = (b) => c.ws.emit('message', b, true);
  c.last = () => c.views.at(-1); c.items = () => c.last()?.raw?.list?.items || [];
  c.text = () => (c.last()?.raw?.texts || []).map((t) => t.text).join('\n') || String(c.last()?.text || '');
  c.ring = (on) => { if (on === c.mic) return; c.mic = on; if (on) c.opened++; up({ type: 'ptt', state: on ? 'start' : 'stop' }); };
  c.g = async (gesture, extra = {}, ms = 300) => { up({ type: 'gesture', gesture, ...extra }); await sleep(ms); };
  c.close = () => c.ws.close();
  dash.attach(c.ws); up({ type: 'hello', app: 'dashboard', build: 'test', caps: ['texts', 'raw', 'list'], cid: 'testclient1' }); await sleep(100);
  for (let k = 0; k < 4 && !/^Tabs/.test(txt(c, 2)); k++) await c.g('scroll_up');
  await c.g('click'); await c.g('click', { index: song }); return c;
}
const logs = [];
async function screen() {
  let said = '';
  let broken = false;
  const dash = createDashboard({ transcribe: async () => { if (broken) throw new Error('whisper HTTP 500'); return said; }, log: (m) => logs.push(m) }), c = await phone(dash, 2);
  const hear = async (text, ms = 700) => { said = text; for (let i = 0; i < 4; i++) { c.audio(Buffer.alloc(6400)); await sleep(ms / 4); } };
  ok(/Amazing Grace/.test(txt(c, 2)) && /Tap = follow me · Swipe = scroll/.test(flat(c, 7)), `a song with lyrics offers to follow  [${flat(c, 7)}]`);
  await c.g('click', {}, 500);
  ok(c.mic && /^● .*listening 0%/.test(flat(c, 2)) && /Sing: it finds your line/.test(txt(c, 7)), `tap: the glasses' microphone opens and it waits  [${flat(c, 2)}]`);
  const start = txt(c, 4); await hear('', 2500);
  ok(txt(c, 4) === start, 'nobody sings: nothing scrolls');
  await hear('amazing grace how sweet the sound that saved a wretch like me I once was lost but now am found');
  ok(txt(c, 4) !== start && /Was blind, but now I see/.test(txt(c, 4).split('\n').slice(0, 4).join()), 'singing: the next line is at the top');
  const at = txt(c, 4); await c.g('scroll_down'); ok(txt(c, 4) !== at && c.mic, 'a swipe moves it by hand and it keeps listening');
  await hear('was blind');
  await c.g('click', {}, 400); ok(!c.mic && /^\|\| /.test(txt(c, 2)), 'tap: stopped, microphone closed');
  await sleep(300); await c.g('click', {}, 400); c.ring(false); await sleep(300); ok(!c.mic && /^\|\| /.test(txt(c, 2)), 'the ring held and let go closes the microphone: the screen says it stopped');
  await c.g('click', {}, 400); await c.g('double', {}, 400); ok(!c.mic && c.items().length > 0, 'double tap: back to the list, microphone closed');
  await c.g('click', { index: 2 }, 300); c.deaf = true; await c.g('click', {}, 100); await c.g('click', {}, 300); c.deaf = false; c.ring(true); await sleep(300); ok(!/Listening/.test(c.text()), 'a late answer from the phone is not taken for a hold'); c.ring(false); await sleep(200);
  said = ''; await c.g('click', {}, 300); for (let i = 0; i < 24; i++) { c.audio(Buffer.alloc(6400)); await sleep(250); }
  ok(!c.mic && /No singing for a while/.test(txt(c, 7)), 'nobody sings for a long time: the microphone closes by itself');
  broken = true; await c.g('click', {}, 300); for (let i = 0; i < 8; i++) { c.audio(Buffer.alloc(6400)); await sleep(250); }
  ok(!c.mic && /Speech to text is not working/.test(txt(c, 7)), 'the speech server fails every clip: it says so within seconds and closes the microphone'); broken = false;
  c.deaf = true; await c.g('click', {}, 6800); ok(/did not open the microphone/.test(txt(c, 7)), 'the phone does not answer: it says so'); c.deaf = false;
  writeFileSync(join(tmp, 'menu.json'), JSON.stringify({ tabs: { follow: false } })); await sleep(300); await c.g('click', {}, 400);
  ok(!c.mic && /ready/.test(txt(c, 2)), 'menu.json can give every song the timed scroll back');
  await c.g('double', {}, 400); writeFileSync(join(tmp, 'menu.json'), '{}'); await c.g('click', { index: 0 }, 400); await c.g('click', {}, 400);
  ok(!c.mic && /ready/.test(txt(c, 2)), 'a tab without lyrics keeps its timed scroll');
  const top = txt(c, 4); await sleep(9000); ok(txt(c, 4) !== top && /^▶ /.test(txt(c, 2)), 'and the timed scroll moves the sheet by itself');
  await c.g('click', {}, 300); await c.g('double', {}, 300); await c.g('double', {}, 300); await c.g('scroll_down', {}, 300);
  await dash.callTool('dashboard_show', { title: 'Build', lines: ['All tests passed.'] }); await sleep(100);
  ok(/^Notes/.test(c.text()) && /All tests passed/.test(c.text()), 'the Notes screen shows pushed text');
  await c.g('click'); ok(/^‹ Build/.test(c.text()), 'a tap opens the note under its title');
  ok(!/wretch|amazing grace how/i.test(logs.join('\n')), 'what is sung is not in the log'); c.close();
}

// ---------- a song, in real time, over a guitar ----------
async function sung() {
  const whisper = async (pcm) => { // the same request bridge/server.mjs makes
    const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    const fd = new FormData(); fd.append('file', new Blob([h, pcm]), 'a.wav'); fd.append('response_format', 'json'); fd.append('temperature', '0.0');
    const r = await fetch(process.env.WHISPER_URL, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) }); return (await r.json()).text || '';
  };
  const dash = createDashboard({ transcribe: whisper, log: (m) => logs.push(m) });
  const say = (text, i) => { const a = join(tmp, `${i}.aiff`), w = join(tmp, `${i}.wav`); execFileSync('say', ['-r', '105', '-o', a, text]); execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', a, w]); const b = readFileSync(w); return b.subarray(b.indexOf('data') + 8); };
  const lyric = (k) => sc.lines[sc.blocks[k].start + 1], parts = [], cues = []; let len = 0;
  const add = (b) => { parts.push(b); len += b.length; }, gap = (s) => add(Buffer.alloc(Math.round(s * 16000) * 2));
  const sing = (k) => { const from = len; add(say(lyric(k), k)); cues.push({ k, from: from / 32000, to: len / 32000 }); };
  gap(6); for (const k of [0, 1, 2, 3]) { sing(k); gap(0.7); } const solo = len / 32000; gap(8); const soloEnd = len / 32000; for (const k of [4, 5, 6, 7]) { sing(k); gap(0.7); } gap(1);
  const pcm = Buffer.concat(parts), N = pcm.length / 2;
  for (let s = 0, v = 1; s < N; s += 8000) for (const hz of [98, 147, 196, 247, 392]) { // plucked strings, strummed twice a second all the way through
    const p = Math.round(16000 / hz), b = Array.from({ length: p }, () => (v = (v * 16807) % 2147483647) / 1073741823 - 1);
    for (let i = 0; i < 8000 && s + i < N; i++) { const x = b[i % p]; b[i % p] = 0.498 * (x + b[(i + 1) % p]); const o = (s + i) * 2; pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm.readInt16LE(o) * 0.8 + x * 1800))), o); }
  }
  const c = await phone(dash, 2); await c.g('click', {}, 400);
  const t0 = Date.now(), from = c.views.length, stamps = []; c.stamp = () => stamps.push((Date.now() - t0) / 1000);
  for (let o = 0; o < pcm.length; o += 3200) { c.audio(pcm.subarray(o, o + 3200)); const wait = t0 + (o + 3200) / 32 - Date.now(); if (wait > 0) await sleep(wait); }
  await sleep(1200);
  // which block is on the second row of each frame (the chord row of the pair being sung)
  const tops = c.views.slice(from).map((v, i) => { const l = String((v.raw?.texts || []).find((t) => t.id === 4)?.text || '').split('\n'); const top = sc.lines.findIndex((_, q) => l.every((x, z) => (sc.lines[q + z] ?? '').trim() === x.trim())); return { t: stamps[i] ?? 0, top }; });
  const at = (t) => tops.filter((x) => x.t <= t).at(-1)?.top ?? 0, first = at(0.5);
  ok(at(5.9) === first, 'a 6 second guitar intro: it waits on the first line');
  // 0.8 s before the end: the voice's file closes with about half a second of quiet
  const vis = cues.filter((q) => { const top = at(q.to - 0.8), s = sc.blocks[q.k].start; return s >= top - 2 && s + 1 < top + 8; });
  ok(vis.length === cues.length, `every line was on the screen while it was sung  [${vis.length}/${cues.length}]`);
  const lags = []; for (const q of cues.slice(0, 7)) { const want = sc.blocks[q.k + 1].start - 1, hit = tops.find((x) => x.top >= want); if (hit) lags.push(hit.t - q.to); }
  ok(lags.length === 7 && Math.max(...lags) < 2.5, `it moved on after each line  [seconds after the line ended: ${lags.map((x) => x.toFixed(1)).join(' ')}]`);
  ok(at(solo + 2.5) === at(soloEnd), 'an 8 second solo: it waits');
  const rows = tops.map((x) => x.top); ok(rows.every((x, i) => !i || x >= rows[i - 1]), 'it never jumped back');
  c.close();
}

try { await screen(); if (process.env.WHISPER_URL) await sung(); else console.log('SKIP the real-time sung song (set WHISPER_URL to run it)'); } catch (e) { console.log('ERROR', e.stack); fail++; }
if (fail) console.log(logs.slice(-12).join('\n'));
rmSync(tmp, { recursive: true, force: true });
console.log(`${n - fail}/${n}`); process.exit(fail ? 1 : 0);
