// Canvas hub: shared paths and secret-file helpers (no secrets are ever logged or printed here).
import { readFileSync, writeFileSync, renameSync, chmodSync, mkdirSync, statSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const CFG_DIR = process.env.G2_CANVAS_CFG_DIR || join(homedir(), '.config/g2-canvas');
export const CONNECTOR_FILE = join(CFG_DIR, 'connector.json');
export const APP_TOKENS_FILE = join(CFG_DIR, 'app-tokens.json');
export const HUB_URL = process.env.G2_BRIDGE_URL || 'http://127.0.0.1:8799';
// claude.ai connectors only dial port 443, so the public path lives on Funnel :443.
// Set G2_PUBLIC_BASE (or publicBase in connector.json) to your own public https address, e.g. a Tailscale Funnel name.
export const DEFAULT_PUBLIC_BASE = process.env.G2_PUBLIC_BASE || 'https://your-hub.example.ts.net';
export const FUNNEL_PORT = 443;
export const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;

export const sha256 = (s) => createHash('sha256').update(String(s)).digest();
export const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');
/** Length-independent constant-time string compare (compares sha256 digests). */
export function safeEqual(a, b) { return timingSafeEqual(sha256(a), sha256(b)); }
export const newSecret = () => randomBytes(32).toString('base64url'); // 43 url-safe chars

export function ensureDir() { mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 }); try { chmodSync(CFG_DIR, 0o700); } catch {} }
export function writeSecretFile(file, content) {
  ensureDir();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

/** {secret, publicBase, created} or null. */
export function readConnector() {
  try {
    const j = JSON.parse(readFileSync(CONNECTOR_FILE, 'utf8'));
    if (!j || typeof j.secret !== 'string' || !SECRET_RE.test(j.secret)) return null;
    return { secret: j.secret, publicBase: typeof j.publicBase === 'string' ? j.publicBase : DEFAULT_PUBLIC_BASE, created: j.created || null };
  } catch { return null; }
}
export function connectorMtime() { try { return statSync(CONNECTOR_FILE).mtimeMs; } catch { return 0; } }
export function connectorPath(secret) { return `/c/${secret}/mcp`; }

export function readAppTokens() { try { return JSON.parse(readFileSync(APP_TOKENS_FILE, 'utf8')).tokens || []; } catch { return []; } }
