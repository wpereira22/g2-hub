#!/usr/bin/env node
// Rotate the public Canvas connector secret (also does the first-time setup).
//   node bridge/canvas/rotate.mjs          new secret -> connector.json -> add new Funnel :443 path -> remove ONLY the old canvas path
//   node bridge/canvas/rotate.mjs --print  print the current connector URL (no changes)
// The hub picks up the new secret from connector.json's mtime (no restart). Prints the new URL (it is a SECRET: share it only with claude.ai).
// It never touches any Funnel/serve route other than /c/<old-secret>/mcp and /c/<new-secret>/mcp on :443, and verifies that afterwards.
import { execFileSync } from 'node:child_process';
import { readConnector, writeSecretFile, newSecret, connectorPath, CONNECTOR_FILE, DEFAULT_PUBLIC_BASE, FUNNEL_PORT, SECRET_RE } from './config.mjs';

const TS = process.env.TAILSCALE_BIN || '/usr/local/bin/tailscale';
const HUB = 'http://127.0.0.1:8799';
const PATH_RE = /^\/c\/[A-Za-z0-9_-]{32,128}\/mcp$/;

function ts(args) { return execFileSync(TS, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }); }
function serveJson() { return JSON.parse(ts(['serve', 'status', '--json']) || '{}'); }
function hostKey(base) { return `${new URL(base).hostname}:${FUNNEL_PORT}`; }
/** Flattened snapshot of every serve/funnel route: {"host:port path": target} plus TCP and AllowFunnel. */
function snapshot(j) {
  const out = {};
  for (const [hp, w] of Object.entries(j.Web || {})) for (const [p, h] of Object.entries(w.Handlers || {})) out[`${hp} ${p}`] = JSON.stringify(h);
  out.__tcp = JSON.stringify(j.TCP || {});
  out.__funnel = JSON.stringify(j.AllowFunnel || {});
  return out;
}
function die(msg) { console.error(`rotate: ${msg}`); process.exit(1); }

const old = readConnector();
const base = (old && old.publicBase) || DEFAULT_PUBLIC_BASE;
if (process.argv.includes('--print')) {
  if (!old) die('no connector.json yet; run without --print to create one');
  console.log(base + connectorPath(old.secret));
  process.exit(0);
}

const before = serveJson();
const hk = hostKey(base);
const handlers = (before.Web && before.Web[hk] && before.Web[hk].Handlers) || {};
let oldPath = null;
if (old) {
  oldPath = connectorPath(old.secret);
  if (!PATH_RE.test(oldPath)) die('old secret has an unexpected shape; refusing');
  if (!handlers[oldPath]) { console.error(`rotate: note: the old canvas path is not in Funnel :${FUNNEL_PORT}; nothing to remove`); oldPath = null; }
  else if (handlers[oldPath].Proxy !== HUB + oldPath) die('old canvas Funnel handler does not point at the hub as expected; refusing to touch it');
}

const secret = newSecret();
if (!SECRET_RE.test(secret)) die('secret generation failed');
const newPath = connectorPath(secret);
if (handlers[newPath]) die('new path already exists (?!); refusing');

// 1) connector.json (atomic). The hub switches to the new secret on its next request.
writeSecretFile(CONNECTOR_FILE, JSON.stringify({ secret, publicBase: base, created: new Date().toISOString() }, null, 1) + '\n');
const rollback = (why) => {
  if (old) writeSecretFile(CONNECTOR_FILE, JSON.stringify({ secret: old.secret, publicBase: base, created: old.created }, null, 1) + '\n');
  die(`${why}; connector.json restored to the previous secret`);
};

// 2) add the new Funnel path (only that mount; existing routes are kept by tailscale).
try { ts(['funnel', '--bg', '--yes', `--https=${FUNNEL_PORT}`, '--set-path', newPath, HUB + newPath]); }
catch (e) { rollback(`adding the Funnel path failed (${String(e.stderr || e.message).split('\n')[0].slice(0, 200)})`); }

// 3) remove ONLY the old canvas path.
if (oldPath) {
  if (!PATH_RE.test(oldPath) || oldPath === newPath) die('refusing to remove an unexpected path');
  try { ts(['funnel', `--https=${FUNNEL_PORT}`, '--set-path', oldPath, 'off']); }
  catch (e) { console.error(`rotate: WARNING removing the old Funnel path failed (${String(e.stderr || e.message).split('\n')[0].slice(0, 200)}); the old URL already answers 404 because the hub uses the new secret`); }
}

// 4) verify: exactly {+new, -old}; every other route, TCP and AllowFunnel unchanged.
const after = serveJson();
const a = snapshot(before), b = snapshot(after);
const added = Object.keys(b).filter((k) => !(k in a));
const removed = Object.keys(a).filter((k) => !(k in b));
const changed = Object.keys(a).filter((k) => k in b && a[k] !== b[k]);
const expAdd = [`${hk} ${newPath}`], expRem = oldPath ? [`${hk} ${oldPath}`] : [];
const same = (x, y) => x.length === y.length && x.every((k) => y.includes(k));
const tcpOk = !changed.includes('__tcp') || !(before.TCP || {})[String(FUNNEL_PORT)] === false;
if (!same(added, expAdd) || !same(removed, expRem) || changed.filter((k) => k !== '__tcp' && k !== '__funnel').length || !tcpOk) {
  console.error('rotate: WARNING Funnel config changed unexpectedly:', JSON.stringify({ added: added.map((k) => k.replace(/\/c\/[^/]+\//, '/c/<secret>/')), removed: removed.map((k) => k.replace(/\/c\/[^/]+\//, '/c/<secret>/')), changed }));
  process.exitCode = 2;
}
if (changed.includes('__funnel') || changed.includes('__tcp')) console.error('rotate: note: TCP/AllowFunnel entries changed:', JSON.stringify({ before: [before.TCP, before.AllowFunnel], after: [after.TCP, after.AllowFunnel] }));

console.log(base + newPath);
