// Unit checks for the tabs hub module's code-free pairing. Fake tailscaled, fake pages, a temp config folder.
// usage: node --test tests/tabs-pair.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const ROOT = join(import.meta.dirname, '..');
const D = mkdtempSync(join(tmpdir(), 'tabs-pair-'));
process.env.TABS_CFG_DIR = D;
const { createTabs } = await import(join(ROOT, 'bridge/tabs/index.mjs'));
const OWNER = 'owner@example.com';
const ts = (whoLogin = OWNER, tags = []) => async (args) => (args[0] === 'whois' ? { UserProfile: { LoginName: whoLogin }, Node: { Tags: tags, ComputedName: 'phone' } } : { Self: { UserID: 7 }, User: { 7: { LoginName: OWNER } } });
const logs = [];
const make = (tsJson = ts()) => createTabs({ transcribe: async () => 'wonderwall', showCode: () => false, log: (m) => logs.push(m), tsJson,
  fetchPage: async () => '<div class="js-store" data-content="{&quot;store&quot;:{&quot;page&quot;:{&quot;data&quot;:{&quot;results&quot;:[]}}}}"></div>' });
const call = async (app, path, { headers = {}, body = '{}', method = 'POST' } = {}) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead() {}, end() {} }; let out = null;
  const req = { method, headers, on(ev, fn) { if (ev === 'data') fn(Buffer.from(body)); if (ev === 'end') fn(); return this; }, destroy() {} };
  await app.handleHttp(req, res, new URL(`http://x${path}`), { send: (_r, code, obj) => { out = { code, ...obj }; } });
  return out;
};
const TAIL = { 'x-forwarded-for': '100.101.102.103', 'tailscale-user-login': OWNER };
const openWindow = (ms = 60000) => writeFileSync(join(D, 'pair-window.json'), JSON.stringify({ until: Date.now() + ms }));

test('window closed: no token, even for the owner', async () => {
  const r = await call(make(), '/tabs/pair/tailnet', { headers: TAIL });
  assert.equal(r.code, 410); assert.equal(r.token, undefined);
});
test('not over Tailscale, a tagged device, another user, a forged login, a web page: all refused', async () => {
  openWindow();
  assert.equal((await call(make(), '/tabs/pair/tailnet', { headers: { 'x-forwarded-for': '8.8.8.8', 'tailscale-user-login': OWNER } })).code, 403);
  assert.equal((await call(make(), '/tabs/pair/tailnet', { headers: { 'x-forwarded-for': '100.101.102.103' } })).code, 403);
  assert.equal((await call(make(ts(OWNER, ['tag:server'])), '/tabs/pair/tailnet', { headers: TAIL })).code, 403);
  assert.equal((await call(make(ts('guest@example.com')), '/tabs/pair/tailnet', { headers: TAIL })).code, 403);
  assert.equal((await call(make(ts('guest@example.com')), '/tabs/pair/tailnet', { headers: { ...TAIL, 'tailscale-user-login': 'guest@example.com' } })).code, 403);
  assert.equal((await call(make(), '/tabs/pair/tailnet', { headers: { ...TAIL, origin: 'https://evil.example' } })).code, 403);
  assert.equal((await call(make(async () => null), '/tabs/pair/tailnet', { headers: TAIL })).code, 403, 'tailscaled not answering is a refusal');
  assert.ok(!existsSync(join(D, 'app-tokens.json')), 'no token was made by any of these');
});
test('the owner\'s own device over Tailscale gets a token with no code; the window then closes', async () => {
  openWindow();
  const app = make();
  const r = await call(app, '/tabs/pair/tailnet', { headers: TAIL });
  assert.equal(r.code, 200); assert.ok(r.ok && r.token.length >= 40);
  const saved = JSON.parse(readFileSync(join(D, 'app-tokens.json'), 'utf8'));
  assert.equal(saved.tokens.length, 1); assert.ok(saved.tokens[0].sha256 && !JSON.stringify(saved).includes(r.token), 'only a hash is stored');
  assert.equal((await call(app, '/tabs/search', { headers: { authorization: `Bearer ${r.token}` }, body: JSON.stringify({ q: 'wonderwall' }) })).code, 200, 'the token works for search');
  assert.equal((await call(app, '/tabs/search', { headers: { authorization: 'Bearer wrongwrongwrongwrongwrong' }, body: '{"q":"x"}' })).code, 401);
  assert.equal((await call(app, '/tabs/pair/tailnet', { headers: TAIL })).code, 410, 'a second try finds the window closed');
  assert.ok(logs.some((l) => /paired over the tailnet/.test(l)) && !logs.join('\n').includes(r.token));
});
test('the Even app web view (no web origin, or an Even origin) is allowed', async () => {
  openWindow();
  assert.equal((await call(make(), '/tabs/pair/tailnet', { headers: { ...TAIL, origin: 'https://app.evenrealities.com' } })).code, 200);
  openWindow();
  assert.equal((await call(make(), '/tabs/pair/tailnet', { headers: { ...TAIL, origin: 'null' } })).code, 200);
});
test('the old code pairing still answers as before', async () => {
  assert.equal((await call(make(), '/tabs/pair/start')).code, 409); // no glasses app to show a code on
  assert.equal((await call(make(), '/tabs/status', { method: 'GET' })).code, 200);
});
test('status() answers', () => { assert.deepEqual(make().status(), { cached: 0 }); });
