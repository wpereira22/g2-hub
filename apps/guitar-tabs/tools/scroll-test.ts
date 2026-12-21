// Scroll-model check: every line fits, keyframes only move forward, tab systems rest fully on screen.
import { readFileSync } from 'node:fs';
import { buildScroll, topAt, blockAt, textW, MAX_W, BODY_LINES } from '../src/layout.ts';
import { BUILTIN } from '../src/songs.ts';
const files = process.argv.slice(2);
const songs = [...BUILTIN, ...files.map((f, i) => ({ id: `f${i}`, title: f, text: readFileSync(f, 'utf8') }))];
let bad = 0;
for (const s of songs) {
  const sc = buildScroll(s);
  const wide = sc.lines.filter((l) => textW(l) > MAX_W + 1).length;
  let mono = true; for (let k = 1; k < sc.keys.length; k++) if (sc.keys[k].top < sc.keys[k - 1].top || sc.keys[k].beat < sc.keys[k - 1].beat) mono = false;
  // while a tab system is played (before its transit), all its rows must be on screen
  let tabHidden = 0;
  for (const b of sc.blocks) if (b.kind === 'tab') {
    const t = Math.floor(topAt(sc, b.beat + b.beats * 0.5));
    if (b.start < t || b.start + b.n > t + BODY_LINES) tabHidden++;
  }
  const secs = (sc.total * 60) / sc.meta.bpm;
  const ok = !wide && mono && !tabHidden;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${s.title.slice(0, 40).padEnd(40)} lines=${sc.lines.length} blocks=${sc.blocks.length} ${Math.round(secs)}s @${sc.meta.bpm}bpm wide=${wide} mono=${mono} tabHidden=${tabHidden}`);
}
// sample a chord sheet's screens over time
if (files[0]) {
  const sc = buildScroll({ id: 'x', title: 'x', text: readFileSync(files[0], 'utf8') });
  for (const beat of [0, 8, 16, 24, 40]) {
    const top = Math.floor(topAt(sc, beat)); console.log(`--- beat ${beat} top ${top} block ${blockAt(sc, beat)}`); console.log(sc.lines.slice(top, top + BODY_LINES).join('\n'));
  }
}
console.log(bad ? `FAIL: ${bad}` : 'OK');
process.exit(bad ? 1 : 0);
