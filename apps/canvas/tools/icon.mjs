// 24x24 store icon: an empty picture frame with a small mountain and sun inside (a blank canvas
// that shows whatever is pushed). Lit pixels are #F4F4F4 in 2x2 blocks, per the Even Hub icon
// rules (each character below is one 2x2 block).
import { writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
const grid = [
  '............',
  '.##########.',
  '.#........#.',
  '.#......#.#.',
  '.#........#.',
  '.#........#.',
  '.#...#....#.',
  '.#..###...#.',
  '.#.#####..#.',
  '.#........#.',
  '.##########.',
  '............',
];
const png = new PNG({ width: 24, height: 24 });
grid.forEach((row, gy) => [...row].forEach((ch, gx) => {
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const i = ((gy * 2 + dy) * 24 + gx * 2 + dx) * 4;
    const on = ch === '#';
    png.data[i] = png.data[i + 1] = png.data[i + 2] = on ? 0xf4 : 0; png.data[i + 3] = on ? 255 : 0;
  }
}));
writeFileSync(new URL('../icon.png', import.meta.url), PNG.sync.write(png));
console.log('wrote icon.png');
