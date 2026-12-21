import { buildDeck, textW, MAX_W, BODY_LINES } from '../src/layout.ts';
const text = `Title: Paste Test
Tempo: 120
Capo: 2

Intro
    Am              C               G               D
e|-----0-------0---|-----0-------0---|-----3-------3---|-----2-------2---|
B|---1---1---1---1-|---1---1---1---1-|---0---0---0---0-|---3---3---3---3-|
G|-2-------2-------|-0-------0-------|-0-------0-------|-2-------2-------|
D|-----------------|-----------------|-----------------|-0---------------|
A|-0---------------|-3---------------|-----------------|-----------------|
E|-----------------|-----------------|-3---------------|-----------------|

e|-----0-------0---|-12h14p12--10/12-|
B|---1---1---1---1-|-----------------|
G|-2-------2-------|-----------------|
D|-----------------|-----------------|
A|-0---------------|-----------------|
E|-----------------|-----------------|

Verse 1:
Am                 C                      G
This is a made-up line that keeps going and going so it has to wrap somewhere near here
        D               Am
And a second line with two chords
Just words, no chords on this one

Chorus
[Am]Inline [C]chords in [G]ChordPro [D]style
C  G  Am  F

E ||--3--5--7--||
B ||--3--5--7--||
G ||--4--5--7--||
D ||--5--7--9--||
`;
const d = buildDeck({ id: 't', title: 'x', text });
console.log(d.meta);
let bad = 0;
d.pages.forEach((p, i) => {
  const w = Math.max(...p.lines.map(textW));
  if (w > MAX_W + 1 || p.lines.length > BODY_LINES) bad++;
  console.log(`--- ${i + 1}/${d.pages.length} [${p.section}] ${p.kind} beats=${p.beats.toFixed(1)} maxW=${w.toFixed(0)} lines=${p.lines.length}`);
  console.log(p.lines.join('\n'));
});
console.log(bad ? `FAIL: ${bad} pages overflow` : 'OK: every page fits');
