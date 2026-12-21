// One rendered page (round 3, glass): a drawing surface (content: big type, glyphs, chart marks),
// a glass level buffer (rims, glow, frost, bloom, ghosts: see glass.mjs), native text containers,
// and the canonical image layout: the four 288x144 quadrants, always (ids 10-13, TL TR BL BR).
// build() adds the shared chrome (capture, corner, strip, title, header pill) and turns it into the
// View contract (ids, capture, cue, anim, hashes, base64 raw).
const V = new URL(import.meta.url).search;
const G = await import('./gfx.mjs' + V);
const T = await import('./text.mjs' + V);
const C = await import('./chrome.mjs' + V);
const GL = await import('./glass.mjs' + V);

// level 0..8 -> gray8 (gray4 level * 17; level 8 is sent as 15*17 = full), same mapping as gfx.mjs
const OUTL = Uint8Array.from({ length: 9 }, (_, l) => (l >= 8 ? 255 : l * 17));

/** The memoized backdrop: front panel, ghosts (from page COUNT only) and the strip pill. */
export function backdrop(style, count) {
  const lite = style === 'lite';
  const ghosts = lite ? 0 : Math.min(2, Math.max(0, count - 1));
  const pillOn = count > 1;
  // lite: no front panel (it would force all four quadrants); only the elements keep rim + specular
  if (lite) return GL.levels();
  return GL.memo(`bd|${style}|${ghosts}|${pillOn ? 1 : 0}`, (L) => {
    GL.stack(L, GL.FRONT, ghosts, { lite });
    if (pillOn) GL.pill(L, C.STRIP_PILL, { lite, fadeLeft: 0.7, rim: 3, hi: 6, low: 2, streak: 0, catch: 6, catchLen: 40, glow: 0, fill: 0.09, lip: 0.1, bloom: 0, rimW: 1.8 });
  });
}

export class Frame {
  /**
   * key: view key. ctx: hub ctx. opts: { word (header word), title, icon, page:{index,count}, cont (bool), style }
   */
  constructor(key, ctx, opts = {}) {
    this.key = key; this.ctx = ctx || {}; this.o = opts;
    this.style = opts.style === 'lite' ? 'lite' : 'glass';
    this.lite = this.style === 'lite';
    this.s = new G.Surface();
    const count = opts.page?.count || 1;
    this.L = opts.bare ? GL.levels() : backdrop(this.style, count);
    this.texts = [];
    this.titleText = null;  // override for text 4 (e.g. ' ' when the hero carries the title)
    this.noHead = !!opts.bare;
  }
  /** Native text container. lines: string[] (already wrapped to rect width) or a string. */
  text(rect, content, { bright } = {}) {
    const ls = Array.isArray(content) ? content : [content];
    const maxLines = Math.max(1, Math.floor((rect.h + 2) / T.LINE_H));
    const t = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h), text: T.join(ls.slice(0, maxLines)), pad: 0 };
    if (bright != null && bright < 4) t.bright = bright;
    this.texts.push(t);
    return t;
  }
  static th(n) { return n * T.LINE_H; }

  build() {
    const s = this.s, o = this.o, ctx = this.ctx;
    let titleX = C.M;
    if (!this.noHead) titleX = C.drawHead(s, this.L, o.word, { icon: o.icon, lite: this.lite }).titleX;

    const images = [], stats = { tiles: 0, lit: 0, raw: 0, sec: 0 };
    C.QUADS.forEach((q, i) => {
      const px = s.cut(q);
      for (let y = 0; y < q.h; y++) {
        const row = (q.y + y) * GL.W + q.x;
        for (let x = 0; x < q.w; x++) { const g = OUTL[this.L[row + x]]; if (g > px[y * q.w + x]) px[y * q.w + x] = g; }
      }
      // glass: always all four quadrants (one image layout for every page). lite: only lit quadrants
      // (fewer tiles over Bluetooth); the header pill keeps TL.
      if (this.lite && i > 0 && !px.some((v) => v)) return;
      const st = G.tileStats(px, q.w, q.h);
      stats.tiles++;
      stats.lit += st.lit; stats.raw += px.length; stats.sec += st.sec;
      const buf = Buffer.from(px.buffer, px.byteOffset, px.length);
      images.push({ id: 10 + i, ...q, hash: G.fnv1a(buf), raw: buf.toString('base64') });
    });

    // Title (text 4): bright title; on page 2+ `title · cont.` (same brightness: brightness is part of
    // the client's layout key, so a dimmer title would force a rebuild on every page turn).
    const page = o.page || ctx.page || { index: 0, count: 1 };
    const tW = C.CORNER.x - 8 - titleX;
    const rawTitle = T.clean1(o.title || '');
    let title = this.titleText, titleBright;
    if (title == null) {
      if (o.cont && rawTitle) title = T.fit(rawTitle, tW - T.width(' · cont.') - 4) + ' · cont.';
      else title = T.fit(rawTitle, tW - 4);
    }
    const titleBox = { id: 4, x: titleX, y: C.TITLE_Y, w: Math.max(40, tW), h: C.TITLE_H, text: title || ' ', pad: 0 };
    if (titleBright != null) titleBox.bright = titleBright;

    const cornerTxt = C.right(C.cornerText(ctx), C.CORNER.w);
    const stripTxt = C.right(C.stripText(ctx, page), C.STRIP.w);
    const texts = [
      { id: 1, ...C.CAPTURE, text: ' ', capture: true, pad: 0 },
      { id: 2, ...C.CORNER, text: cornerTxt || ' ', pad: 0, bright: C.CORNER_BRIGHT },
      { id: 3, ...C.STRIP, text: stripTxt || ' ', pad: 0, bright: C.STRIP_BRIGHT },
      titleBox,
      ...this.texts.slice(0, 4).map((t, i) => ({ id: i + 5, ...t })),
    ];
    if (this.texts.length > 4 && process.env.CANVAS_DEBUG) console.warn('[canvas-render] dropped texts', this.key, this.texts.length);
    for (const t of texts) { t.text = String(t.text).replace(/\n+$/, '') || ' '; }
    const view = { key: this.key, texts, images };
    // Staged reveal: while tiles land, the strip counts them in (client restores the strip text after).
    const n = images.length;
    if (n >= 2) view.cue = { id: 3, steps: Array.from({ length: n }, (_, i) => C.right('•'.repeat(i) + '·'.repeat(n - i), C.STRIP.w)) };
    const anim = C.pulseAnim(ctx, cornerTxt);
    if (anim) view.anim = anim;
    stats.sec = Math.round(stats.sec * 100) / 100;
    Object.defineProperty(view, 'stats', { value: stats, enumerable: false });
    return view;
  }
}
