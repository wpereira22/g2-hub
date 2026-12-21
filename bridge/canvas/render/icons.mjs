// Simple 2 px stroke icons, about 20 x 20 px, centred on (x, y). Drawn in the design lab's style:
// round caps, a few strokes, no fills except tiny accents.
const TAU = Math.PI * 2;
const gray = (l) => { const v = Math.round(l / 8 * 255); return `rgb(${v},${v},${v})`; };

export const ICONS = {
  info: (s, x, y, l) => { s.dot(x, y, 9, l, false); s.line([[x, y - 1], [x, y + 5]], l); s.dot(x, y - 5, 1.4, l); },
  check: (s, x, y, l) => { s.dot(x, y, 9, l, false); s.line([[x - 4, y], [x - 1, y + 3], [x + 4, y - 3]], l); },
  warn: (s, x, y, l) => { s.line([[x, y - 9], [x + 10, y + 8], [x - 10, y + 8], [x, y - 9]], l); s.line([[x, y - 3], [x, y + 2]], l); s.dot(x, y + 5, 1.3, l); },
  alert: (s, x, y, l) => { s.line([[x - 4, y - 9], [x + 4, y - 9], [x + 9, y - 4], [x + 9, y + 4], [x + 4, y + 9], [x - 4, y + 9], [x - 9, y + 4], [x - 9, y - 4], [x - 4, y - 9]], l); s.line([[x, y - 4], [x, y + 1]], l); s.dot(x, y + 4.5, 1.3, l); },
  clock: (s, x, y, l) => { s.dot(x, y, 9, l, false); s.line([[x, y - 5], [x, y], [x + 4, y + 2]], l); },
  calendar: (s, x, y, l) => { s.rr(x - 9, y - 7, 18, 16, 3, l); s.line([[x - 9, y - 2], [x + 9, y - 2]], l); s.line([[x - 4, y - 10], [x - 4, y - 5]], l); s.line([[x + 4, y - 10], [x + 4, y - 5]], l); },
  mail: (s, x, y, l) => { s.rr(x - 10, y - 7, 20, 14, 3, l); s.line([[x - 8, y - 4], [x, y + 2], [x + 8, y - 4]], l); },
  chat: (s, x, y, l) => { s.rr(x - 9, y - 8, 18, 14, 4, l); s.line([[x - 3, y + 6], [x - 5, y + 10], [x + 1, y + 6]], l); },
  home: (s, x, y, l) => { s.line([[x - 9, y], [x, y - 9], [x + 9, y]], l); s.line([[x - 6, y - 2], [x - 6, y + 8], [x + 6, y + 8], [x + 6, y - 2]], l); },
  bulb: (s, x, y, l) => { s.arc(x, y - 3, 6.5, Math.PI * 0.8, Math.PI * 2.2, l); s.line([[x - 4, y + 2], [x - 3, y + 5], [x + 3, y + 5], [x + 4, y + 2]], l); s.line([[x - 2, y + 9], [x + 2, y + 9]], l); },
  music: (s, x, y, l) => { s.line([[x - 3, y + 6], [x - 3, y - 8], [x + 7, y - 10], [x + 7, y + 4]], l); s.dot(x - 6, y + 6, 3, l); s.dot(x + 4, y + 4, 3, l); },
  chart: (s, x, y, l) => { s.line([[x - 9, y - 9], [x - 9, y + 9], [x + 9, y + 9]], l); s.line([[x - 5, y + 4], [x - 1, y - 1], [x + 2, y + 2], [x + 8, y - 6]], l); },
  list: (s, x, y, l) => { for (const d of [-6, 0, 6]) { s.dot(x - 7, y + d, 1.6, l); s.line([[x - 2, y + d], [x + 9, y + d]], l); } },
  star: (s, x, y, l) => { const p = []; for (let i = 0; i < 11; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 4.2 : 10; p.push([x + Math.cos(a) * r, y + 1 + Math.sin(a) * r]); } s.line(p, l); },
  heart: (s, x, y, l) => { const g = s.g; g.beginPath(); g.moveTo(x, y + 8); g.bezierCurveTo(x - 12, y, x - 9, y - 10, x, y - 4); g.bezierCurveTo(x + 9, y - 10, x + 12, y, x, y + 8); g.strokeStyle = gray(l); g.lineWidth = 2; g.lineJoin = 'round'; g.stroke(); },
  pin: (s, x, y, l) => { s.arc(x, y - 3, 6.5, Math.PI * 0.85, Math.PI * 2.15, l); s.line([[x - 5.6, y], [x, y + 9], [x + 5.6, y]], l); s.dot(x, y - 3, 1.8, l); },
  cloud: (s, x, y, l) => { s.arc(x - 4, y + 1, 5, Math.PI * 0.5, Math.PI * 1.5, l); s.arc(x + 1, y - 2, 6, Math.PI * 1.1, Math.PI * 1.9, l); s.arc(x + 6, y + 2, 4, Math.PI * 1.5, Math.PI * 2.5, l); s.line([[x - 4, y + 6], [x + 6, y + 6]], l); },
  sun: (s, x, y, l) => { s.dot(x, y, 4.5, l, false); for (let i = 0; i < 8; i++) { const a = i * TAU / 8; s.line([[x + Math.cos(a) * 7.5, y + Math.sin(a) * 7.5], [x + Math.cos(a) * 10, y + Math.sin(a) * 10]], l); } },
  moon: (s, x, y, l) => { const g = s.g; g.beginPath(); g.arc(x, y, 9, Math.PI * 0.35, Math.PI * 1.65); g.arc(x + 5, y - 2, 7, Math.PI * 1.45, Math.PI * 0.62, true); g.closePath(); g.strokeStyle = gray(l); g.lineWidth = 2; g.lineJoin = 'round'; g.stroke(); },
  bolt: (s, x, y, l) => { s.line([[x + 2, y - 10], [x - 6, y + 1], [x, y + 1], [x - 2, y + 10], [x + 6, y - 1], [x, y - 1], [x + 2, y - 10]], l); },
  gear: (s, x, y, l) => { s.dot(x, y, 3, l, false); s.dot(x, y, 7, l, false); for (let i = 0; i < 8; i++) { const a = i * TAU / 8; s.line([[x + Math.cos(a) * 7.5, y + Math.sin(a) * 7.5], [x + Math.cos(a) * 10, y + Math.sin(a) * 10]], l, 3, 'butt'); } },
  user: (s, x, y, l) => { s.dot(x, y - 4, 4.5, l, false); s.arc(x, y + 11, 9, Math.PI * 1.15, Math.PI * 1.85, l); },
  phone: (s, x, y, l) => { s.rr(x - 6, y - 10, 12, 20, 3, l); s.line([[x - 1.5, y + 6], [x + 1.5, y + 6]], l); },
  car: (s, x, y, l) => { s.line([[x - 10, y + 4], [x - 10, y - 1], [x - 6, y - 7], [x + 6, y - 7], [x + 10, y - 1], [x + 10, y + 4], [x - 10, y + 4]], l); s.dot(x - 5.5, y + 6, 2.5, l); s.dot(x + 5.5, y + 6, 2.5, l); },
  cart: (s, x, y, l) => { s.line([[x - 10, y - 8], [x - 6, y - 8], [x - 3, y + 4], [x + 7, y + 4], [x + 9, y - 4], [x - 5, y - 4]], l); s.dot(x - 2, y + 8, 1.8, l); s.dot(x + 6, y + 8, 1.8, l); },
  book: (s, x, y, l) => { s.line([[x, y - 6], [x - 4, y - 8], [x - 10, y - 8], [x - 10, y + 7], [x - 4, y + 7], [x, y + 9], [x + 4, y + 7], [x + 10, y + 7], [x + 10, y - 8], [x + 4, y - 8], [x, y - 6], [x, y + 9]], l); },
  code: (s, x, y, l) => { s.line([[x - 5, y - 6], [x - 10, y], [x - 5, y + 6]], l); s.line([[x + 5, y - 6], [x + 10, y], [x + 5, y + 6]], l); s.line([[x + 2, y - 8], [x - 2, y + 8]], l); },
  flag: (s, x, y, l) => { s.line([[x - 7, y + 10], [x - 7, y - 9]], l); s.line([[x - 7, y - 9], [x + 8, y - 9], [x + 4, y - 4], [x + 8, y + 1], [x - 7, y + 1]], l); },
};

export function drawIcon(s, name, x, y, l = 7) { const f = ICONS[name]; if (f) { f(s, x, y, l); return true; } return false; }

/** Status glyphs (state: ok|warn|busy|error|info) at radius r with stroke lw. */
export function stateGlyph(s, state, x, y, r, l = 8, lw = 2) {
  const k = r / 10;
  if (state === 'busy') { s.arc(x, y, r * 0.9, -Math.PI / 2, Math.PI * 1.05, l, lw + (r > 20 ? 1 : 0)); s.arc(x, y, r * 0.9, Math.PI * 1.25, Math.PI * 1.35, Math.max(2, l - 5), lw); s.dot(x, y, Math.max(2, r * 0.22), l); return; }
  if (state === 'warn') { // the design lab's "waiting on you" diamond
    const d = r * 0.95; s.poly([[x, y - d], [x + d, y], [x, y + d], [x - d, y]], l); return;
  }
  s.dot(x, y, r * 0.9, l, false, lw);
  if (state === 'ok') s.line([[x - 4 * k, y + 0.2 * k], [x - 1.2 * k, y + 3 * k], [x + 4.4 * k, y - 3 * k]], l, lw);
  else if (state === 'error') { s.line([[x - 3.2 * k, y - 3.2 * k], [x + 3.2 * k, y + 3.2 * k]], l, lw); s.line([[x + 3.2 * k, y - 3.2 * k], [x - 3.2 * k, y + 3.2 * k]], l, lw); }
  else { s.line([[x, y - 0.6 * k], [x, y + 4.2 * k]], l, lw); s.dot(x, y - 3.8 * k, Math.max(1.4, lw * 0.7), l); }
}
