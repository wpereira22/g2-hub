#!/usr/bin/env node
// Create a new receive-only Canvas app token (opens ONLY wss://.../glasses?app=canvas).
// Stores only its sha256 in ~/.config/g2-canvas/app-tokens.json (keeps the last 3 older ones unless --replace),
// and writes the plaintext to apps/canvas/.env as VITE_CANVAS_TOKEN (mode 600). Prints nothing secret.
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { APP_TOKENS_FILE, readAppTokens, sha256hex, writeSecretFile } from './config.mjs';

const PROJECT = process.env.G2_CANVAS_PROJECT || new URL('../../apps/canvas', import.meta.url).pathname;
const ENV_FILE = join(PROJECT, '.env');
const replace = process.argv.includes('--replace');

const t = randomBytes(32).toString('base64url');
const list = replace ? [] : readAppTokens().slice(-3);
list.push({ sha256: sha256hex(t), created: new Date().toISOString() });
writeSecretFile(APP_TOKENS_FILE, JSON.stringify({ tokens: list }, null, 1) + '\n');

mkdirSync(PROJECT, { recursive: true });
let lines = [];
try { lines = readFileSync(ENV_FILE, 'utf8').split('\n').filter((l) => l && !/^VITE_CANVAS_TOKEN=/.test(l)); } catch {}
lines.push(`VITE_CANVAS_TOKEN=${t}`);
const tmp = `${ENV_FILE}.${process.pid}.tmp`;
writeFileSync(tmp, lines.join('\n') + '\n', { mode: 0o600 });
chmodSync(tmp, 0o600); renameSync(tmp, ENV_FILE); chmodSync(ENV_FILE, 0o600);

const gi = join(PROJECT, '.gitignore');
let g = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
if (!g.split('\n').some((l) => l.trim() === '.env')) { writeFileSync(gi, g + (g && !g.endsWith('\n') ? '\n' : '') + '.env\n'); console.log('added .env to .gitignore'); }
console.log(`token written: ${ENV_FILE} (600); sha256 stored in ${APP_TOKENS_FILE} (600); ${list.length} valid token(s)`);
