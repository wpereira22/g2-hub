
# Designing for the G2 display

## What the screen is

- **576 × 288 pixels, green only, additive.** Lit pixels glow green over the real world; black is
  *transparent*, not dark. Bright = visible, dark = see-through.
- **16 levels (4-bit), but only about 9 look different** (and low levels look brighter than linear: see the Canvas section, ~sqrt(level/8)). Measured with a gradient in Even's official
  simulator (which mirrors the glasses' conversion): brightness saturates around level 8 of 15. The
  image pipeline therefore tone-maps photos into the lower ~55% of the range
  (`G2_TONE_CEIL`, default 0.55). Do not assume more than ~9 usable shades.
- **One image container is at most 288 × 144.** Full-screen pictures are sent as a 2×2 grid of
  tiles; the bridge does this for you. With a caption, the picture area is 576 × 240.
- **Sent over Bluetooth.** Each image page costs a few KB per tile (PNG, dithered). Simple images
  arrive faster. Text updates are cheap; image pages are not. Avoid animating images.
- **Text:** proportional green font, about **62 characters × 9 lines** per page, plus a page marker.
  ASCII only (the bridge strips other characters and markdown).

## Interaction model (paged cards, not scrolling)

- Everything is a **deck of cards**: swipe forward/back on the temple (or ring) to page, **tap to
  dismiss**, **hold to talk** (works on every screen). Double tap = system exit dialog.
- The Watch remote does the same: crown = page, Clear = dismiss, Talk = hold-to-talk.
- Keep one idea per card. 3–7 cards is a good deck; 12 is the maximum.

## Rules

1. **Lead with the answer.** The first card must be useful alone; the rest is detail.
2. **Big, bold, few.** Think road sign, not web page. Large shapes, thick lines, 1–3 focal points.
3. **Black is see-through.** Prefer bright content on black. A photo with a big bright sky floods
   the wearer's view; crop (`fit: "cover"`), invert, or pick a darker frame.
4. **Pick the right image mode:**
   - `photo` (default): 16-level Floyd–Steinberg dither. Photos, video stills.
   - `bitmap`: 1-bit dither. Graphic, high-contrast, "newspaper" look; reads best at a glance.
   - `flat`: 16 levels, no dither. Charts, diagrams, UI, line art, text in images.
5. **Contrast is automatic** (1st–99th percentile stretch) but the source still matters: flat, low
   contrast images (fog, night) become noise.
6. **Text in images must be big:** at least ~16 px tall to survive dithering. Otherwise put the text
   on a text card or in the caption.
7. **Captions are short** (under ~60 characters): timestamp, label, the one fact that matters.
8. **No tiny detail, no thin lines under 2 px, no color-coded meaning** (there is one color).
9. **Motion: at most a few frames per second, and only for text.** Images take ~1 s to arrive.

## Good fits for a 1-bit/green display

- Stills from a video at the moments that matter (show_youtube_stills picks scene changes/chapters).
- Maps reduced to a few strokes, floor plans, a single route line.
- Big-number dashboards: one number per card, a sparkline drawn with 2–3 px strokes.
- Dithered portraits / album art in `bitmap` mode.
- Diagrams with 3–5 labeled boxes; step-by-step instructions, one step per card.
- Retro visualizations that suit 1-bit: Game of Life, plasma/dither gradients, radar sweeps,
  waveform/spectrum bars, ASCII-style art, starfields, clock faces.

## Tools (glasses MCP server on the hub)

| Tool | Use |
| --- | --- |
| `show_on_glasses(text)` | Text card(s); long text is paginated automatically. |
| `show_image(source, caption?, mode?, fit?, invert?, seek?)` | One picture: file path on the hub machine, http(s) URL, data: URL, or a video file + `seek`. |
| `show_cards(cards[])` | A deck mixing text cards and image cards (each with caption/mode/fit). |
| `show_youtube_stills(target, count?, start?, end?)` | Key moments of a YouTube video (URL or search phrase) as a deck of stills. |
| `clear_glasses()` | Dismiss the deck; back to the conversation. |

Bridge HTTP equivalents (Bearer BRIDGE_TOKEN, 127.0.0.1:8799): `POST /show`,
`/image`, `/cards`, `/youtube`, `/clear`.

## Building G2 apps: rules learned (community sources credited)

- **Fit text by pixels, not characters.** Use Even's `@evenrealities/pretext` (`getTextWidth`, `pxTruncate`,
  `measureTextWrap`; runs in Node) and b-d's `wrapG2` for line breaks. 27 px per line: 10 lines in 288 px.
  Align columns by padding with spaces to a pixel position (the font is proportional).
- **Never let the event-capture text container overflow, and never end text with `\n`**: overflow makes the
  firmware scroll it (swipes stop reaching the app) and a trailing newline shows a scrollbar.
- **Limits:** 1–12 containers per page, at most 8 text and 4 image containers, exactly one text container with
  `isEventCapture: 1` (it can be a side panel; it need not be full screen). Images 20–288 × 20–144. Keep text
  under ~1000 bytes per container. `createStartUpPageContainer` works once per launch: after that use rebuild.
- **Update cheaply:** rebuild only when the layout or menu changes; otherwise `textContainerUpgrade` the text and
  re-send only image tiles whose pixels changed (hash each tile). A floor plan as two 272×136 tiles means a light
  change usually re-sends one tile. One SDK call in flight at a time; the newest view wins.
- **Contextual menu:** `menuObject` (≤10 items, `itemID` non-zero, names ≤32 bytes) on create/rebuild, opened by
  the OS with tap-then-hold; picks arrive as `menuItemClickEvent.itemID`. A rebuild without `menuObject` clears it,
  so send it on every rebuild and keep item names stable (changing names forces a rebuild). Opening/closing it
  fires FOREGROUND_ENTER/EXIT: do not redraw on those.
- **Gestures:** tap = the card's main action, tap+hold = menu, hold = talk, double tap = `shutDownPageContainer(1)`.
  Drop duplicate sys events within ~400 ms. Make destructive actions menu items, not taps.
- **Glyphs:** also ◆ (U+25C6) works; ♦, ⌂, ☀, emoji, ░▓▀ and quadrant blocks do not.
- **Simulator caveats:** fonts and brightness differ from the glasses (it renders wider); BLE timing is not
  emulated; the network whitelist is not enforced. A `long_press` makes the simulator open the Mac microphone,
  which triggers a macOS permission prompt for claude.app and freezes the automation API until answered.
- **Two apps, one hub:** a second glasses app can share the hub's `/glasses` socket by announcing itself
  (`?app=...` or a `hello` message) and getting its own views; keep it out of the first app's client set.

## SDK limits (researched for Canvas, Dec 2026)

[V] = verified from the SDK (`node_modules/@evenrealities/even_hub_sdk`
0.0.16: README.md, dist/index.d.ts, and by running its validator). [C] = community-reported, not checked here.
Nothing above was contradicted; this section adds detail.

- **Limits** [V]: `containerTotalNum` 1–12, ≤ 8 text, ≤ 4 image (d.ts ~l.797–848, README "Rules" l.419–429).
  Image container 20–288 × 20–144 (d.ts l.447–450). Menu ≤ 10 items, names ≤ 32 UTF-8 bytes; key is
  `menuObject.menuItems`. `containerName` ≤ 16 chars [C]. Text content ≤ 999 UTF-8 bytes on create/rebuild,
  ≤ 2000 chars via `textContainerUpgrade` [C: even-g2-notes docs/display.md, RAZKOM/g2-kit].
- **Overlap / z-order** [V]: every container (text, image, list) has `zOrderIndex`; "larger values are rendered
  closer to the front". All-or-none per page: if one container sets it, all must (`MISSING_Z_ORDER_INDEX`), and
  values must be unique (`DUPLICATE_Z_ORDER_INDEX`). create then returns `invalid`, rebuild returns `false`.
  Omitted everywhere = legacy behaviour, which is "later containers draw on top" [C]. The validator accepts 0,
  negative and fractional values; use unique positive integers. Whether a text container's empty area is
  transparent over an image is not documented: check on glasses before relying on text over pictures.
- **Text options** [V]: `textColor` = **brightness 0–4** (`MIN/MAX_TEXT_BRIGHTNESS`, d.ts l.1123–1142,
  README l.316). The default is 4 on create/rebuild; if omitted in `textContainerUpgrade` the current value is
  kept. Out-of-range values are rejected (`INVALID_TEXT_BRIGHTNESS`). Needs Even App ≥ 2.2.9 (SDK minAppVersion
  2.2.10). Also `borderWidth` (0–5), `borderColor` (0–15 list, 0–16 text), `borderRadius` (0–10),
  `paddingLength` (0–32) [ranges C]. There is **no font size, font choice, alignment, bold or background fill**:
  text is always left/top aligned in one proportional firmware font [V for missing fields; C for rendering].
- **List container** [V fields, C limits]: `itemContainer {itemCount, itemWidth (0 = auto), isItemSelectBorderEn,
  itemName[]}` plus border/padding. ≤ 20 items, ≤ 63 UTF-8 bytes each, single line, plain text. The firmware
  scrolls the highlight itself; events give `currentSelectItemIndex/Name`, and scroll events fire only at the
  top/bottom boundary. Items cannot be updated in place (rebuild needed).
- **Images** [V]: `updateImageRawData` takes number[] / Uint8Array / ArrayBuffer / base64. The SDK masks bytes to
  0–255 and stamps `compressMode: 2` (LZ4). The bytes leave the SDK uncompressed; the Even App host compresses
  them and converts to 4-bit (`imageToGray4Failed` shares result code 2 with `imageSizeInvalid`). PNG bytes and
  raw gray8 (w×h bytes) are both accepted [C]. Image data smaller than the container is tiled [C].
  Never send concurrently [V README / C].
- **Raw gray8 pitfalls** [C: RaymonDev/narrowband, simulator 0.9.5 + SDK 0.0.16, not yet seen on glasses]:
  raw values 1–15 are read as gray4 levels 1–15 (far too bright), and a buffer whose first bytes match an image
  magic number (`BM`, `FF D8 FF`, `P1`–`P7`, ICO `00 00 01 00`, TIFF) fails with `sendFailed`. Quantizing every
  pixel to level×17 (0, 17, … 255) avoids both and loses nothing.
- **Cost** [C]: from even-g2-notes docs/performance.md (promise timing): `updateImageRawData` ≈ 104 ms fixed
  + 3.9 ms per KB of gray4 (w×h/2); `rebuildPageContainer` ≈ 165 ms flat (brief flicker on hardware);
  `textContainerUpgrade` ≈ 83 ms. RAZKOM/g2-kit measured on real G2: about 300–370 ms per image tile (about 450 ms
  dense) and about 60 ms per text update. Call count matters more than bytes: merge images into fewer, bigger
  tiles. The ceiling is about 5–9 fps for one image; the SDK warns against frequent image sends (glasses memory).
  Our own end-to-end hub→glasses measurements (2 sparse tiles 0.25–1 s, 4 photo tiles 4.5–5.6 s) include
  WebSocket and phone time, and remain the planning numbers.
- **Lifecycle quirks** [C]: after the system exit dialog is cancelled, image sends can wedge (`sendFailed` in
  1–3 ms) and a rebuild does not clear it. FOREGROUND_ENTER is the cue to rebuild. SDK 0.0.12+ images break on
  Even App < 2.2.7. There are no transitions or partial-image (sub-rect) updates: only whole containers.
- **Glyphs** [C]: characters outside the firmware font are silently skipped. Latin-1 is nearly complete, plus
  box drawing (most double-line characters missing), blocks, 12 arrows, and a few shapes. Fullwidth CJK
  characters and U+3000 have equal widths (a monospace trick).
- **claude.ai remote connectors** (for hub MCP endpoints) [V, Anthropic docs claude.com/docs/connectors/building
  + pinned issue anthropics/claude-ai-mcp#125]: **port 443 only** (a :8443 or :10000 Funnel is never dialed).
  Connectors are IPv4-only and every resolved address must be public. Egress range is 160.79.104.0/21. No 3xx
  to another host. Authless servers (`none`) are supported: never answer 401 and let `/.well-known/oauth-*`
  return 404. A root PRM on the same origin can pull an authless server into the other server's OAuth (#713).
  Claude sends `initialize` with 2025-11-25 (2025-06-18 earlier) and may first try a 2026-07-28 request; a 400
  without a modern error body makes it fall back. Stateless JSON responses work, and no Mcp-Session-Id is needed.
  Tool names must match `^[a-zA-Z0-9_-]{1,128}$`. Results are capped at about 150k chars, with 240 s per call.
  Test with `npx @modelcontextprotocol/inspector --cli <url> --transport http --method tools/list`.

## Canvas renderer (round 2, Dec 2026): layout rule, chrome, photo tone, paging

Code: `bridge/canvas/render/` (hot-reloaded by the hub; preview with
`node render/preview.mjs` -> `_preview/*.png` + `manifest.json`).

- **Measured brightness curve** [V: alpha values in round-1 Even-simulator screenshots]: gray4 levels 2/3/4/5
  show at 51/62/70/77 % green, i.e. perceived ~ `sqrt(level / 8)`, full at 8. Low levels look bright: a
  "level 1 wash" lights the whole area. Make dark tones with sparse dots, not low levels.
- **Layout rule:** container ids, rects and image tiles depend only on (item, page). Navigation state
  (history position, NEW cue, toasts, peek, boundary cues) only changes the text of two fixed containers, so
  the client can apply it as a cheap `textContainerUpgrade`.
- **Chrome (every page):** text 1 = capture, full screen, `' '` (never overflows); text 2 = corner (376,7 196x30,
  dim, right-aligned by space padding): `3 of 7` only when not newest, `● NEW` / `● NEW 1/3`, toast / peek text;
  text 3 = strip (24,261 548x27, dim, right-aligned): `2/5  ▼`, `5/5  end` (only when > 1 page) or the hub's
  boundary/peek/hint text; text 4 = title (bright; page 2+ shows dim `title · cont.`); texts 5-8 = content.
  Content lives in y 42..258. Body text: 8 native lines from y 42.
- **Signature:** one small sparse tile top left: a drawn Claude-style spark (11 tapered rays) + the header word
  in tracked small caps (level 5) with a short level-3 underline. Costs ~0.3 s; skipped when a page needs all
  4 tiles (4-tile photos: native title only; 4-cell value grids draw it inside their own top-left tile).
- **Header words** (item `header` overrides, max 24): status ok Done / warn Heads up / error Problem / busy
  Working on it / info FYI; card Note; list List (checkboxes: To do); number By the numbers; chart Trend
  (table: Table); image Look; deck pages Briefing.
- **Never put real text over lit image pixels**; empty containers over tiles are fine (the capture container
  covers everything already). Native text rects may touch (n*27+3 high) but not overlap other text.
- **▲ ▼** are not in textfit's verified glyph set (pretext measures them at 20 px); the strip uses them as the
  spec asks. If the firmware drops them, the counter still reads `2/5`.
- **Paging long text:** whole lines, 8 per page; a page ends at a paragraph break or sentence end when one falls
  in its last 2 lines (a sentence ending mid-line is cut there and the rest re-wrapped). Footer only on the
  last page. No overlap lines.
- **Photo tone (pass 2, live-verified):** crop contain-letterbox first; sharpen 0.6; stretch 2nd..99.5th pct to t;
  local tone = 0.08*(wide blur t)^1.6 + 0.55*busyness*t^2.2 (busyness 0.15..1, so flat skies/walls stay dark)
  + 5*(t - small blur t) detail; below 0.13 -> 0 (see-through); ceiling gray4 level 4; ordered dither in perceived
  space over {0,2,3,4} (level 1 never used). picsum 1018: perceived 0.255 -> 0.102, lit 40 -> 19 %; overcast sky
  becomes sparse dots, ridges/roads readable. ~25 % more bytes than pass 1 (4-tile photo ~1.85 s). `mode: 'edge'`: contour lines between 5 tone bands
  (only where the picture changes) + strongest 4 % of a difference of Gaussians, levels 4/6, no fills
  (cheapest photo mode, 2-6 KB). `flat` posterizes to {0,2..6}; `bitmap` is 1-bit at level 5.
- **Cost:** card/list/status/chart pages are 1-3 sparse tiles (~0.3-1.0 s); 4-tile photos ~1.4-1.5 s
  estimated; text-only nav updates are near free.
- **New-push pulse:** `view.anim = {id: 2, ms: 180, steps: ['●','○','●','○', <corner text>]}` (<= 6 steps,
  ms >= 120). Staged reveal cue counts tiles in on the strip (`view.cue.id = 3`).
- **Home / hidden / help:** `renderIdle({connected, historyCount, unseenCount, newestTitle, newestAge})` (one
  tile: spark + headline; always "double-tap to close"; quiet offline line), `renderHidden()` (capture only),
  `renderHelp()` (gesture card).

## Canvas round 3 (Dec 2026): gray depth, text over images, glass system

Details: `docs/canvas/gray-depth.md`.

- **Gray depth** [V simulator 0.9.5; C real glasses, by eye only (g2-kit)]: the host maps gray8 -> gray4 as
  `round(v/17)`, no dithering. Simulator output alpha for levels 0-8 = 0, 96, 131, 157, 179, 197, 214, 230, 244;
  **levels 9-15 are all 255** (10 distinct outputs). Perceived lightness for levels 1-8 is about 40/54/64/72/79/85/91/96 %.
  **Design to off + gray4 1-8 + 15**; never rely on 9 vs 15. Safe ladder checked on glasses: 0/2/4/6/8/15. Use 1-3 for
  frost/fills (sparse dots, not washes), 8 or 15 for rims/highlights. Always send level x 17 (raw values 1-15 read as
  gray4 levels: a smooth gray8 glow gets a bright ring at its faint edge).
- **Dithering:** ordered Bayer 4x4 between adjacent levels (LZ4 +29 % vs plain; 8x8 +36 %; blue noise +143 %).
  In the simulator 1-px dots stay dots; optical blending on glasses is unverified.
- **Text over images** [V simulator only]: a text container's empty area is transparent; its glyphs are 1-bit and
  REPLACE the image pixels under them. `textColor` 0-4 draws gray4 2/4/5/7/15. Over level 1-3 frost, textColor 4 reads
  well; textColor 1-2 is weak; over level >= 8 text nearly vanishes. Rule now: keep image level <= 1 (sparse) under
  native glyph bands (the Canvas preview validator checks level >= 6 under glyphs). `borderWidth`/`borderRadius`
  draw clean rounded outlines with transparent interiors (possible native pill/rim, not used yet).
- **Glass system** (`bridge/canvas/render/glass.mjs`): per-pixel rounded-rect lighting from the top left:
  graded rim (bright top/left, dim bottom/right), specular arc top-left + caught light bottom-right, inner bevel,
  inner glow, dim frosted body/sheen kept out of text bands, outer bloom + see-through gap ring as the "shadow",
  1-2 receding ghost panels for multi-page items (from page count only). Tokens: radii 20/11/pill h/2; text
  brightness title 4, body 3, secondary 2. Header word + spark in a glass pill; page counter in a pill.
- **Latency layout:** every glass page uses the same 4 tiles (288x144 quadrants) and text rects fixed per kind, so
  paging within an item sends 0 tiles and no rebuild (long card 2 turns: 0.54-1.0 s -> ~0.35 s). Cold views cost ~1
  more tile than 0.2.0 (text card 1 -> 4 tiles, ~0.43-1.34 s est.; charts/status 3 -> 4). Backdrops are cached
  in-process. `style: "lite"` (MCP field on every push tool and deck page): rims/highlights only, only lit quadrants
  sent (text card 1 tile, same cost as 0.2.0).
- **Limit of the medium:** additive green means glass is made of light; a filled "frosted" body floods the view and
  fights text, so interiors stay mostly see-through and the glass reads through rims, glow and stacking.

## Canvas 0.3.1 (Dec 2026): hiding, resuming and gestures (supersedes hold-to-peek above)

Research with sources: `docs/canvas/navigation-research.md` (Round 3 section).

- **System/Even AI own these; never bind them in an app:** press-and-hold on the touchpad or ring = Even AI
  push-to-talk (Even app 2.4.0+, may be set system-wide); tap-then-long-press (1 s, firmware 2.2.9+) = OS contextual
  menu; "Hey Even" = Even AI; both temples held 1 s = Silent Mode; 5 quick taps both sides = restart; double tap
  outside apps / look-up = Dashboard; tap or double tap while the display is off = wake. Inside a plugin a double tap
  reaches the app (root page must call `shutDownPageContainer(1)`).
- **Display sleep sends FOREGROUND_EXIT (5); waking sends nothing** [community, cpave3/legato, real glasses]. 4/5 also
  fire when the contextual menu opens/closes and for the exit dialog (4 = shown, 5 = No, 7 = Yes): pair/dedupe them,
  never rebuild on 4 alone. The WebView keeps running while the display is off; iOS may suspend it on phone lock and
  newer hosts may reload the plugin headless, so persist navigation state outside the page.
- **Canvas behaviour:** long press is inert (not forwarded). Peek moved to the menu as "Where am I" (id 6; position ·
  age · source for 4 s); the first edge swipe also shows `n of N`. Tap = hide/show, returning to the same card+page;
  after a display sleep the first tap only wakes (never hides). FOREGROUND_ENTER or an unpaired EXIT (sleep) un-hides on
  the same card+page. Reconnect/relaunch within 12 h (`RESUME_MS`): NEW unseen push wins (NEW cue), else resume the
  saved card+page (clamped), else round-2 rule. Position is stored by the hub in `position.json` next to
  `history.json` and by the client in SDK local storage (`canvas.pos`, sent as `hello.resume`); the newer wins.
  Double tap = newest, again = close. Menu: Newest · Next new · Hide · Gestures · Mark all seen · Where am I.
