// GENERATED from apps/guitar-tabs/src/songs.ts (Guitar Tabs 0.2.0) by stripping the TypeScript types. Do not edit here:
// change the source and regenerate (strip the types). The Dashboard "Tabs" screen uses it.
// Built-in library: public-domain tunes in my own simple arrangements, plus practice material.
                                        

const STRINGS = ['e', 'B', 'G', 'D', 'A', 'E'];
/**
 * Build an ASCII tab from bars of "string:fret:cols" notes (string 1 = high e).
 * Generating it keeps every column aligned by construction.
 */
function tab(bars          , perLine = 4)         {
  const systems           = [];
  for (let s = 0; s < bars.length; s += perLine) {
    const rows = STRINGS.map((l) => l + '|');
    for (const bar of bars.slice(s, s + perLine)) {
      for (const note of bar.trim().split(/\s+/)) {
        const [str, fret, cols] = note.split(':');
        const n = Number(cols);
        rows.forEach((_, r) => { rows[r] += r === Number(str) - 1 && fret !== 'r' ? fret.padEnd(n, '-') : '-'.repeat(n); });
      }
      rows.forEach((_, r) => { rows[r] += '|'; });
    }
    systems.push(rows.join('\n'));
  }
  return systems.join('\n\n');
}

// Quarter note = 4 columns.
const E = '1:0:4', F = '1:1:4', G = '1:3:4', D = '2:3:4', C = '2:1:4';
const odeA = [`${E} ${E} ${F} ${G}`, `${G} ${F} ${E} ${D}`, `${C} ${C} ${D} ${E}`, '1:0:6 2:3:2 2:3:8'];
const odeA2 = [`${E} ${E} ${F} ${G}`, `${G} ${F} ${E} ${D}`, `${C} ${C} ${D} ${E}`, '2:3:6 2:1:2 2:1:8'];
const odeB = [`${D} ${D} ${E} ${C}`, `${D} 1:0:2 1:1:2 ${E} ${C}`, `${D} 1:0:2 1:1:2 ${E} ${D}`, `${C} ${D} 3:0:8`];

// Greensleeves in A minor, 3/4, quarter note = 4 columns.
const gA = '3:2:', gB = '2:0:', gC = '2:1:', gD = '2:3:', gE = '1:0:', gFs = '1:2:', gG = '3:0:', gGs = '3:1:', gLowE = '4:2:', gLowFs = '4:4:';
const green1 = [
  `1:r:8 ${gA}4`,
  `${gC}8 ${gD}4`, `${gE}6 ${gFs}2 ${gE}4`, `${gD}8 ${gB}4`, `${gG}6 ${gA}2 ${gB}4`,
  `${gC}8 ${gA}4`, `${gA}6 ${gGs}2 ${gA}4`, `${gB}8 ${gGs}4`, `${gLowE}8 ${gA}4`,
];
const green2 = [
  `${gC}8 ${gD}4`, `${gE}6 ${gFs}2 ${gE}4`, `${gD}8 ${gB}4`, `${gG}6 ${gA}2 ${gB}4`,
  `${gC}6 ${gB}2 ${gA}4`, `${gGs}6 ${gLowFs}2 ${gGs}4`, `${gA}12`, `${gA}12`,
];

export const BUILTIN         = [
  {
    id: 'ode-to-joy', title: 'Ode to Joy', artist: 'Beethoven', builtin: true,
    text: ['BPM: 100', 'Time: 4/4', '', '[A]', tab(odeA), '', tab(odeA2), '', '[B]', tab(odeB), '', '[A]', tab(odeA2)].join('\n'),
  },
  {
    id: 'greensleeves', title: 'Greensleeves', artist: 'Traditional', builtin: true,
    text: ['BPM: 96', 'Time: 3/4', '', '[Verse]', tab(green1.slice(0, 5), 5), '', tab(green1.slice(5)), '', '[Verse end]', tab(green2.slice(0, 4)), '', tab(green2.slice(4))].join('\n'),
  },
  {
    id: 'amazing-grace', title: 'Amazing Grace', artist: 'Traditional', builtin: true,
    text: `BPM: 84
Time: 3/4
LineBeats: 12

[Verse 1]
A[G]mazing grace, how [C]sweet the [G]sound
That [G]saved a wretch like [D]me
I [G]once was lost, but [C]now am [G]found
Was [Em]blind, but [D]now I [G]see

[Verse 2]
'Twas [G]grace that taught my [C]heart to [G]fear
And [G]grace my fears re[D]lieved
How [G]precious did that [C]grace ap[G]pear
The [Em]hour I [D]first be[G]lieved

[Verse 3]
Through [G]many dangers, [C]toils and [G]snares
I [G]have already [D]come
'Tis [G]grace hath brought me [C]safe thus [G]far
And [Em]grace will [D]lead me [G]home
`,
  },
  {
    id: 'blues-in-a', title: '12-Bar Blues in A', artist: 'Practice', builtin: true,
    text: `BPM: 100
Time: 4/4
LineBeats: 16

[Chorus]
| A7  | A7  | A7  | A7  |
| D7  | D7  | A7  | A7  |
| E7  | D7  | A7  | E7  |

[Shuffle riff, one bar of A]
e|-----------------|
B|-----------------|
G|-----------------|
D|-2-2-4-4-2-2-4-4-|
A|-0-0-0-0-0-0-0-0-|
E|-----------------|
`,
  },
  {
    id: 'am-pentatonic', title: 'A Minor Pentatonic', artist: 'Practice', builtin: true,
    text: `BPM: 80
Time: 4/4

[Box 1 up]
e|-------------------------|-------------------5-8-|
B|-------------------------|---------------5-8-----|
G|-------------------------|-----------5-7---------|
D|-----------------5-7-----|-------5-7-------------|
A|---------5-7-------------|-----------------------|
E|-5-8---------------------|-----------------------|

[Box 1 down]
e|-8-5---------------------|-----------------------|
B|-----8-5-----------------|-----------------------|
G|---------7-5-------------|-----------------------|
D|-------------7-5---------|-----------------------|
A|-----------------7-5-----|-----------------------|
E|---------------------8-5-|-----------------------|
`,
  },
];
