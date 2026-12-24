// The hub as a process: what it refuses to start with, what it answers, and what must not end it. Loopback, a free port,
// a made-up speech server, temp folders. Needs `npm install` in bridge/. usage: node --test tests/hub.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSpeech } from '../bridge/speech.mjs';
const D = mkdtempSync(join(tmpdir(), 'hub-')), HUB = new URL('../bridge/server.mjs', import.meta.url).pathname, TOKEN = 'test-token-0123456789abcdef';
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
writeFileSync(join(D, 'menu.json'), JSON.stringify({ list: ['notes', 'run'] }));
function start(port, extra = {}) {
  const env = { ...process.env, PORT: String(port), BRIDGE_TOKEN: TOKEN, REMOTE_TOKEN: '', CLAUDE_BIN: '', HOME: D, DASH_CFG_DIR: D, TABS_CFG_DIR: D, G2_CANVAS_CFG_DIR: D, G2_MCP_CONFIG_FILE: join(D, 'mcp.json'), G2_SPEECH_HEALTH_FILE: join(D, 'speech.json'), ...extra };
  const p = spawn(process.execPath, [HUB], { env, stdio: ['ignore', 'pipe', 'pipe'] }); p.out = ''; p.stdout.on('data', (d) => { p.out += d; }); p.stderr.on('data', (d) => { p.out += d; }); p.done = new Promise((ok) => p.on('exit', ok)); return p;
}
const raw = (port, text) => new Promise((ok) => { const s = connect(port, '127.0.0.1', () => s.write(text)); let b = ''; s.on('data', (d) => { b += d; }); s.on('close', () => ok(b)); s.on('error', () => ok(b)); setTimeout(() => s.destroy(), 800); });
const port = await freePort(), hub = start(port), base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100 && !/listening/.test(hub.out); i++) await sleep(50);
test.after(() => { hub.kill(); rmSync(D, { recursive: true, force: true }); });

test('it will not start with the token from the example file', async () => {
  const p = start(await freePort(), { BRIDGE_TOKEN: 'change-me-to-a-long-random-string' }); assert.equal(await p.done, 1); assert.match(p.out, /example value/);
});
test('an address that is not one gets a 400, over HTTP and WebSocket, and the hub stays up', async () => {
  assert.match(await raw(port, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400/);
  assert.match(await raw(port, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'), /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`${base}/health`)).status, 200); assert.equal(hub.exitCode, null);
});
test('from the internet: no health, no show, no vitals', async () => {
  for (const path of ['/health', '/show', '/vitals', '/vitals/pair', '/remote']) assert.equal((await fetch(base + path, { headers: { 'tailscale-funnel-request': '1' } })).status, 404, path);
  assert.equal((await fetch(`${base}/vitals`, { method: 'POST' })).status, 401, 'on the tailnet it exists, and wants a token');
});
test('with no CLAUDE_BIN the voice agent is off, and says so', async () => {
  const r = await fetch(`${base}/ask`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '{"text":"hello"}' }); assert.match((await r.json()).reply, /voice agent is off/i);
});
test('speech: an error inside a 200 is a failure, failures are counted, a good clip clears the count, no words are stored', async () => {
  let reply = () => ({ code: 200, body: '{"error":"failed to process audio"}' });
  const w = createServer((req, res) => { req.resume(); req.on('end', () => { const r = reply(); res.writeHead(r.code, { 'content-type': 'application/json' }); res.end(r.body); }); }); await new Promise((ok) => w.listen(0, '127.0.0.1', ok));
  const f = join(D, 'h.json'), s = createSpeech({ url: `http://127.0.0.1:${w.address().port}/`, healthFile: f }), pcm = Buffer.alloc(32000), health = () => JSON.parse(readFileSync(f, 'utf8'));
  await assert.rejects(s.transcribe(pcm)); reply = () => ({ code: 500, body: '{}' }); await assert.rejects(s.transcribe(pcm)); reply = () => ({ code: 200, body: '<html>' }); await assert.rejects(s.transcribe(pcm));
  assert.equal(health().fails, 3); assert.ok(health().lastFailAt > 0);
  reply = () => ({ code: 200, body: '{"text":" secret words [BLANK_AUDIO]"}' }); assert.equal(await s.transcribe(pcm), 'secret words'); assert.equal(health().fails, 0);
  assert.ok(existsSync(f) && !readFileSync(f, 'utf8').includes('secret')); w.close();
});
