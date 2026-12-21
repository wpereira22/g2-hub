# G2 gray depth and text over image (Canvas round 3)

Measured 2026-12-06 in evenhub-simulator 0.9.5 (SDK 0.0.16) on the MacBook, combined with community findings from real hardware.
**Simulator vs hardware:** every number in the tables comes from the simulator framebuffer (`/api/screenshot/glasses`). The only real-glasses evidence is by eye, from g2-kit and the isometric-SF fitting lab. Nobody has published a photometric measurement through the lens.

## Answer in one paragraph

Design to **0 plus 8 distinct lit levels plus "full"**: gray4 1, 2, 3, 4, 5, 6, 7, 8, and 15. Levels 9 to 15 all display the same (simulator: identical; glasses: "levels off around 8-10" by eye), so never rely on 9 vs 15. The safest ladder, confirmed distinct on real glasses by eye, is **0 / 2 / 4 / 6 / 8 / 15**. Use 1, 3, 5, and 7 as in-between steps for falloffs. Brightness is roughly linear in light up to level 9 and then clips. Perceived lightness rises fast at the bottom: level 1 already looks about 40 % as bright as full, and level 4 about 72 %. Glass frost belongs at levels 1 to 3. Always send gray8 as `level*17` (or packed gray4). **Never send raw gray8 values 1 to 15**: the host reads them as gray4 levels 1 to 15, so a value of 10 is drawn at full brightness.

## Q1: native text container over a lit image (simulator)

The test page has four 288x144 image tiles (z 1-4) with text containers in front (z 21+). Screenshot: `gray-depth/text-over-image-simulator.png`; textColor sweep: `gray-depth/textcolor-sweep-simulator.png`.

- **The empty area of a text container is transparent.** The image shows through around the glyphs. Nothing in the rect is blacked out, and text containers have no background property.
- **Glyphs are 1-bit (no anti-aliasing) and replace the image pixel** with the text level. They do not add to it.
- `textColor` 0..4 maps to gray4 **2, 4, 5, 7, 15** (alpha 131/179/197/230/255). textColor 0 is *not* invisible: it draws at level 2.
- Over dim frost (levels 1-3), tc4 (level 15) reads well. tc3 (level 7) is fine. tc1/tc2 (4/5) are only one or two steps above level-3 frost, which gives low contrast.
- Over bright image areas (level >= 8), text all but disappears: level 8 is alpha 244 and 9+ is 255, so tc4 is invisible on level 9+. Lower textColors draw darker glyphs that look like a dim cut-out.
- **`borderWidth` / `borderRadius` / `borderColor` draw a clean rounded outline** (pills work). `borderColor` uses the 0..15 gray4 scale directly (3 -> level 3, 8 -> level 8, 15 -> full). The inside stays transparent. Widths 1-4 and radii 4-20 were tried.
- Limits seen: `containerTotalNum` max **12** per page (4 images + 8 text worked). A text container and an image container must not share an ID.

## Q2: gray depth and transfer curve

### Input -> level (host conversion; exact, 0 mismatches over 165,888 pixels)

| gray8 input | gray4 level |
|---|---|
| 0 | 0 |
| **1 .. 15** | **taken literally as level 1 .. 15** (bug: 10 is drawn brighter than 16) |
| 16 .. 25 | 1 |
| 26 .. 42 | 2 |
| 43 .. 59 | 3 |
| 60 .. 76 | 4 |
| 77 .. 93 | 5 |
| 94 .. 110 | 6 |
| 111 .. 127 | 7 |
| 128 .. 144 | 8 |
| 145 .. 255 | 9-15 (`round(v/17)`; all display the same) |

The host applies no dithering, filtering, or scaling. Each screenshot pixel equals LUT[level(input)], so 1-px checkers and dither dots stay as dots in the screenshot. The simulator does not average them.

### Level -> displayed brightness

| level | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9-15 |
|---|---|---|---|---|---|---|---|---|---|---|
| simulator alpha (0-255) | 0 | 96 | 131 | 157 | 179 | 197 | 214 | 230 | 244 | 255 |
| simulator alpha % | 0 | 38 | 51 | 62 | 70 | 77 | 84 | 90 | 96 | 100 |
| implied linear light (L/9) | 0 | 11 | 22 | 33 | 44 | 56 | 67 | 78 | 89 | 100 |
| perceived lightness L* | 0 | 40 | 54 | 64 | 72 | 79 | 85 | 91 | 96 | 100 |

The alpha follows `255*min(1, L/9)^0.45`, which is the sRGB encoding of linear light `min(1, L/9)`. In other words, the simulator models a panel whose light output is linear in level and **saturates at level 9**. That gives **10 distinct outputs: off + 9 lit**. On real glasses, g2-kit checked by eye (hub-calibrate, 2026-09-29) and found "the same shape: brightness levels off around 8-10, level 1 still visible", with 0/2/4/6/8/15 all distinct. Round 1's "51/62/70/77 %" for levels 2-5 matches this table.

The earlier "perceived ~ sqrt(level/8)" was close. The better fit is L* of linear L/9 (see the last row).

## Q3: recommendation

**Levels (confidence: high in the simulator; medium on glasses, by-eye evidence only):**

| role | level | gray8 to send | perceived (L*) |
|---|---|---|---|
| off / transparent | 0 | 0 | 0 |
| faintest frost, hairline glass edge | 1 | 17 | ~40 % |
| frost panel fill | 2 | 34 | ~54 % |
| raised frost / pressed state | 3 | 51 | ~64 % |
| secondary strokes | 4 | 68 | ~72 % |
| (step) | 5 | 85 | ~79 % |
| labels / mid highlight | 6 | 102 | ~85 % |
| (step) | 7 | 119 | ~91 % |
| bright content | 8 | 136 | ~96 % |
| specular highlight / focus | 15 | 255 | 100 % (any of 9-15) |

- Hardware-safe ladder for anything that must read as distinct: **0, 2, 4, 6, 8, 15**.
- Native text over glass: keep the image under the text at 1-3 and use textColor 4 (or 3). For a pill outline, use a native border (borderColor 4-8) instead of drawing it in the image.
- Because perceived brightness is compressed at the top (6, 7, and 8 sit within ~10 L* of one another), put the visual hierarchy in the low levels. In this display, "glass" means levels 1-3 with bright edges at 8/15.

**Dithering (for glows and soft falloffs):**
- Use **ordered Bayer 4x4, dithering only between adjacent levels** (L and L+1), never binary on/off. Restrict it to levels 0-9; above 9 there is nothing to dither toward.
- The isometric-SF fitting lab settled on Ordered 4x4 after fitting on real G2. narrowband found that a short-period ordered pattern costs the least LZ4 among dithers.
- LZ4 cost on a 288x144 glow tile (gray4 packed, LZ4 block, measured locally):

| method | glow peak 8 | glow peak 4 |
|---|---|---|
| plain quantize | 1,623 B | 1,125 B |
| Bayer 4x4 | 2,088 B (+29 %) | 1,776 B |
| Bayer 8x8 | 2,206 B (+36 %) | 1,818 B |
| blue noise 64x64 | 3,952 B (+143 %) | 3,414 B |

  A flat frost panel at "level 1.5" costs 133 B with Bayer and 2,076 B with blue noise.
- **Where to use what:** use plain quantization (no dither) for flat frost fills and UI. Use Bayer 4x4 for large glows, vignettes, and soft shadows on the glass. Use blue noise only on small hero elements where the ordered grid would be visible, if at all. Per even-g2-notes, transfer time is ~104 ms fixed + ~4 ms/KB of gray4, so the dither cost matters less than the number of tiles sent.
- Unverified: whether 1-px dither dots blend optically on the glasses. The simulator shows them as hard dots. At G2 pixel density they probably blend, but no one has reported this.

## Method (reproducible)

- Standalone page with SDK `dist/index.js` copied beside it, served by `python3 -m http.server` on 127.0.0.1, and run as `evenhub-simulator --automation-port 9897 "<url>?m=q1|tc|ramp"`.
- Pages: `createStartUpPageContainer` with 4 image containers (288x144, the 2x2 full screen) + text containers, then `updateImageRawData` with raw gray8 `Uint8Array(w*h)` (as number[]).
- The `ramp` pattern (`pattern-sent.png` / `pattern-simulator.png`) contains:
  - Top-left: 16 steps of k*17, the full 0-255 gradient (1 px per value), and raw values 0-15.
  - Top-right: Bayer 4x4 binary densities 0-8/8, blue-noise binary, and Bayer 8x8 between levels 2 and 4.
  - Bottom-left: 1-px checkers and 1-px lines at levels 1-15.
  - Bottom-right: radial glow as plain gray8 (shows the 1-15 bug as a bright ring at the edge), Bayer 8x8 to 16 levels, and blue noise to 16 levels.
- Readback: the PNG is RGBA (0,255,0,alpha), with alpha = brightness. The opaque versions here are composited on black.
- In `pattern-sent.png`, green = the gray8 value as sent. In `pattern-simulator.png`, green = the simulator alpha.

## Sources
- Simulator README/changelog (0.9.3 "match encoded-image grayscale conversion with the glasses"; caveat: display characteristics may not match hardware): `@evenrealities/evenhub-simulator` 0.9.5.
- SDK README / d.ts (`textColor` 0..4, image container limits, LZ4): `@evenrealities/even_hub_sdk` 0.0.16.
- narrowband (raw gray8 1-15 bug, round(v/17), no host dither, dither vs LZ4 benchmark): https://github.com/RaymonDev/narrowband
- g2-kit DESIGN.md (simulator curve, real-glasses check by eye: levels off around 8-10, 0/2/4/6/8/15 distinct): https://github.com/RAZKOM/g2-kit
- Isometric SF fitting lab (real-G2 fitted profile: Ordered 4x4, Strong Contrast): https://github.com/d3hospitality/isometric-sf-even-g2
- even-g2-notes (display/border ranges, image transfer timing): https://github.com/nickustinov/even-g2-notes
- Even's everything-evenhub design guidelines (4-bit, 16 levels of green, black = transparent): https://github.com/even-realities/everything-evenhub
- Spec coverage (1,200 nits, 4-bit greyscale; no gamma published): https://www.notebookcheck.net/Even-G2-Smart-Glasses-with-1-200-nits-micro-LED-display-now-available.1269318.0.html
