// Measures glyph advance widths of the G2 font using the simulator's automation API.
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import { PNG } from 'pngjs';
let current = 'ready';
export const cmdServer = http.createServer((q, r) => { r.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/plain; charset=utf-8' }); r.end(current); }).listen(5198, '127.0.0.1');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function shot() {
  const buf = Buffer.from(await (await fetch('http://127.0.0.1:9898/api/screenshot/glasses')).arrayBuffer());
  return PNG.sync.read(buf);
}
export async function show(t, wait = 450) { current = t; await fetch('http://127.0.0.1:9898/api/input', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'click' }) }); await sleep(wait); return shot(); }
export function lit(p) {
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    if (Math.max(p.data[i], p.data[i + 1], p.data[i + 2]) > 40 && p.data[i + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : [x0, y0, x1, y1];
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const N = 16, chars = process.argv[2] ?? '-0123456789 ', out = process.argv[3];
  const base = lit(await show('||'));
  console.log('base', base);
  const res = {};
  for (const c of chars) {
    const b = lit(await show('|' + c.repeat(N) + '|'));
    res[c] = (b[2] - b[0] - (base[2] - base[0])) / N;
    console.log(JSON.stringify(c), res[c], b.join(','));
  }
  if (out) writeFileSync(out, JSON.stringify(res));
  cmdServer.close();
}
