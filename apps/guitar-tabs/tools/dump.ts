import { buildDeck, pageSeconds, textW } from '../src/layout.ts';
import { BUILTIN } from '../src/songs.ts';
const only = process.argv[2];
for (const s of BUILTIN) {
  if (only && s.id !== only) continue;
  const d = buildDeck(s);
  console.log(`\n===== ${d.meta.title} bpm=${d.meta.bpm} ${d.meta.beatsPerBar}/x pages=${d.pages.length}`);
  d.pages.forEach((p, i) => {
    console.log(`--- ${i + 1}/${d.pages.length} [${p.section}] ${p.kind} beats=${p.beats.toFixed(1)} ${pageSeconds(d, i, 1).toFixed(1)}s maxW=${Math.max(...p.lines.map(textW))} lines=${p.lines.length}`);
    console.log(p.lines.join('\n'));
  });
}
