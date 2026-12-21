![A Canvas card being pushed to the glasses while another is being read, captured in Even's simulator with demo data](docs/canvas/gifs/new-push.gif)

# g2-hub

One Node process on a Mac that draws every screen for a pair of Even Realities G2 smart glasses, and lets AI agents put cards, charts and lists on the lens over MCP.

The capture above is Even's simulator showing demo cards. There is no through-the-lens footage in this repository yet; the shot list for one is in [docs/CLIP.md](docs/CLIP.md).

## What the G2 is, and the constraint

The Even Realities G2 are glasses with a small display in the lens. Apps are web pages that run inside Even's phone app and talk to the glasses through Even's SDK.

The display is 576 by 288 pixels and one colour (green). Lit pixels glow over the real world and black is see-through. It has 16 brightness levels, of which about 9 look different. Text is drawn by the glasses' own firmware in a proportional font; a picture is sent as PNG tiles of at most 288 by 144 over Bluetooth, and each tile costs a noticeable fraction of a second. Input is a tap, a double tap, a swipe up or down, and a hold. Everything here is shaped by that: text wherever possible, pictures only when they earn their cost, whole pages instead of smooth scrolling. [docs/G2-DISPLAY.md](docs/G2-DISPLAY.md) is the long version, with measurements.

## What it does

- **Canvas.** An MCP connector with 13 tools. An agent calls `canvas_card`, `canvas_chart`, `canvas_list`, `canvas_number`, `canvas_status`, `canvas_image` or `canvas_deck`, and the result appears on the lens as the newest item of a feed of 20. Text is shown verbatim and never executed. If you are reading something when a push arrives, you get a small notice and the page you are on stays put.
- **Guitar Tabs.** Tablature and chord sheets laid out for a proportional font, scrolled one line at a time on the song's tempo. For a song with lyrics it can follow your singing instead of a clock.
- **Dashboard.** The one app on the glasses. The phone package only draws what it is sent; each screen is a method of one class on the hub. Two screens ship here: Tabs and Notes.
- **A voice loop.** Hold to talk: microphone audio goes to a local whisper.cpp server, the transcript goes to a headless Claude Code session, and the answer comes back as captions. Read "Limits" before using it.
- **A watchdog** that restarts the hub when it stops answering, without killing a hub that is only slow.

## How it works

```mermaid
flowchart LR
  subgraph Glasses
    G[G2 display, mic, touch]
  end
  subgraph Phone["Phone (Even app)"]
    D[Dashboard package<br/>thin client]
    C[Canvas package]
    T[Guitar Tabs package]
  end
  subgraph Mac["Mac: hub (bridge/server.mjs, 127.0.0.1:8799)"]
    S[HTTP + WebSocket router<br/>public gate, tokens]
    DM["dashboard/index.mjs<br/>class Session: viewTabs(), viewNotes(), ..."]
    CM[canvas/: feed, renderers, MCP endpoint]
    TM[tabs/: song search]
    W[whisper.cpp server]
  end
  A[AI agents<br/>claude.ai, Claude Code] -- "MCP: /c/&lt;secret&gt;/mcp" --> CM
  G <-- Bluetooth --> Phone
  D <-- "WebSocket /glasses?app=dashboard" --> S
  C <-- "WebSocket /glasses?app=canvas" --> S
  T -- "HTTPS /tabs/*" --> S
  S --> DM
  S --> CM
  S --> TM
  DM -- audio --> W
```

- **Phone packages** (`apps/`) are thin. Dashboard and Canvas open a WebSocket to the hub and draw the frames they receive: text containers, a firmware list, image tiles. They send back gestures and microphone audio. Guitar Tabs is the exception: it lays out and scrolls tabs itself and uses the hub only for voice search.
- **The hub** (`bridge/server.mjs`) listens on loopback only. It routes each socket to a module, checks that module's own token, and refuses anything from the public internet except the Canvas MCP path and the Dashboard socket ([docs/EXPOSING.md](docs/EXPOSING.md)).
- **Screens are methods.** In `bridge/dashboard/index.mjs`, `Session.view()` picks a `viewX()` method by the current menu key; it returns text, raw text containers or a list; `render()` sends a frame only when something changed. Adding a screen is adding a method, a gesture handler and a name in `NAMES`. Nothing is installed on the phone.
- **Agents push to Canvas** through `bridge/canvas/mcp-http.mjs` (Streamable HTTP at a secret path, for cloud agents) or `bridge/canvas/stdio.mjs` (stdio, for a local Claude Code). `bridge/canvas/render/` turns each item into text containers plus as few image tiles as possible.

## Canvas card types

![Eighteen Canvas card types rendered with sample data](docs/canvas/card-types.png)

All sample data, defined in `bridge/canvas/render/samples.mjs` and captured in Even's simulator.

| Tool | Shows | Sample |
|---|---|---|
| `canvas_card` | Title, body, optional icon and footer. Long text pages by whole lines | [text](docs/canvas/type-card_text.png), [long](docs/canvas/type-card_long.png) |
| `canvas_chart` | Bar, two-series bar, line, sparkline, small table | [bar](docs/canvas/type-chart_bar.png), [two series](docs/canvas/type-chart_bar2.png), [line](docs/canvas/type-chart_line.png), [sparkline](docs/canvas/type-chart_spark.png), [table](docs/canvas/type-chart_table.png) |
| `canvas_list` | Plain list, checklist, values, or a grid of tiles | [checklist](docs/canvas/type-list_checks.png), [values](docs/canvas/type-list_values.png), [grid](docs/canvas/type-list_grid.png) |
| `canvas_number` | One big number with unit, change and sparkline | [number](docs/canvas/type-number_delta.png) |
| `canvas_status` | ok, warn, busy (with steps), error, info | [ok](docs/canvas/type-status_ok.png), [warn](docs/canvas/type-status_warn.png), [busy](docs/canvas/type-status_busy.png), [error](docs/canvas/type-status_error.png), [info](docs/canvas/type-status_info.png) |
| `canvas_image` | A picture from an http(s) or `data:` URL, toned down so the view stays see-through | [line art](docs/canvas/type-image_data.png) |
| `canvas_deck` | Several of the above as pages of one item | [page 1](docs/canvas/type-deck_page1.png) |
| `canvas_clear`, `canvas_state` | Clear the feed; read whether the last push was seen (never the content) | |
| `canvas_message`, `canvas_artifact`, `canvas_app`, `canvas_app_result` | Richer deliveries with choices the wearer can tap. In this repository they show as plain cards: the screen that drew them fully is not published | |

Navigation (pages, then older and newer cards, hide and resume) is shown in [paging](docs/canvas/gifs/paging-long-card.gif), [between cards](docs/canvas/gifs/between-cards.gif), [hide and resume](docs/canvas/gifs/hide-and-resume.gif) and a [contact sheet](docs/canvas/gifs/navigation-contact.png). The reasoning is in [docs/canvas/navigation-research.md](docs/canvas/navigation-research.md).

## Guitar Tabs, and how follow-along works

The Tabs screen as the hub sends it (text captured from the test run, not a photo):

```
● Verse 1  -  Amazing Grace                                    listening   17%
That saved a wretch like me
  G                             C            G
I once was lost, but now am found
        Em            D       G
Was blind, but now I see

[Verse 2]
           G                                  C            G
Sing: it finds your line  ·  Swipe = move  ·  Tap = stop
```

**Layout** (`apps/guitar-tabs/src/layout.ts`; `bridge/dashboard/tabs-layout.mjs` is the same file with the types stripped). The font is proportional, so a tab cannot just be printed. Glyph widths were measured in Even's simulator (`widths.json`), tab columns are placed on a pixel grid, and long systems are re-cut at barlines to fit 556 px.

**Timed scroll.** The sheet is one long column. A clock set by the tab's tempo and your speed for that song moves it up one line at a time, after a one-bar count-in. The glasses cannot slide text by pixels on their own, so a line is the smallest step.

**Follow-along** (`bridge/dashboard/tabs-follow.mjs` and the `tabsFollow`, `tabsHear`, `tabsTrim` methods). A song with at least 12 lyric words has no clock:

1. Tap. The hub asks the phone to open the glasses' microphone and the sheet waits.
2. Every 0.7 s the hub sends the last stretch of audio (10 s at most) to whisper.cpp and gets words back.
3. The words are aligned against the lyrics, from the current line to four lines ahead, with a local-alignment score: exact words count fully, near misses (edit distance 1 or 2) count 0.7, common small words count 0.4. A match needs two words, one of them a real one. That is why an intro, a solo, talking, and whisper's invented "Thank you." leave the sheet where it is.
4. On a match the place moves to that line, and to the next block once the line is finished. The last word of a line is the one most often lost, so a line of four or more words counts as done one word early.
5. A jump elsewhere in the song (a skipped verse, back to the chorus) needs most of a line and must be heard on two transcripts in a row.
6. After a match the audio buffer is cut there, so a line that repeats is not counted twice.
7. A swipe moves the sheet by hand and it keeps listening from there. Tap stops. It closes the microphone after 6 minutes without a match, and says so if the microphone never opened or went quiet.

What is sung stays in memory for a few seconds and is never logged. Tabs without lyrics keep the timed scroll; `"tabs": {"follow": false}` in `menu.json` gives it back to every song.

The five bundled songs are traditional tunes and practice pieces in simple arrangements. Voice search fetches other tabs from Ultimate Guitar at run time (see "Limits").

## Running it

Tested only on macOS (Apple silicon), Node 25, with Even's SDK 0.0.16. Nothing here was run on Linux or Windows.

### 1. Guitar Tabs in Even's simulator (no hub, sample data)

```sh
cd apps/guitar-tabs
npm install
npm run dev        # serves on 127.0.0.1:5199
npm run sim        # Even's simulator, in another terminal
```

The five bundled songs open and scroll with no hub and no network. Voice search needs the hub.

### 2. The hub

Needs Node 20 or later and `ffmpeg`. Voice features need a running whisper.cpp server. `canvas_image` and charts need `@napi-rs/canvas`, which `npm install` brings in.

```sh
cd bridge && npm install
cd canvas && npm install && cd ..
cp ../config/hub.env.example ~/.config/g2-hub.env    # then edit it: BRIDGE_TOKEN is required
set -a; . ~/.config/g2-hub.env; set +a
node server.mjs                                       # listens on 127.0.0.1:8799
```

### 3. Canvas in the simulator, with sample data

```sh
node bridge/canvas/token.mjs        # makes an app token; writes it to apps/canvas/.env, keeps only its hash
cd apps/canvas && npm install && npm run dev          # 127.0.0.1:5213
npx evenhub-simulator 'http://127.0.0.1:5213/?hub=ws://127.0.0.1:8799'
```

Then push something. The Canvas MCP endpoint needs a connector secret (`~/.config/g2-canvas/connector.json`, written by `node bridge/canvas/rotate.mjs`, which also sets up a Tailscale Funnel route). With that in place, add the stdio server to Claude Code and ask it to show a card:

```sh
claude mcp add canvas -- node /path/to/g2-hub/bridge/canvas/stdio.mjs
```

To see every card type without a hub or simulator, `node bridge/canvas/render/preview.mjs` renders the samples to PNG files in `bridge/canvas/render/_preview/` (it downloads two sample photos).

### 4. On your own glasses

1. Put the hub behind a reverse proxy the phone can reach. [docs/EXPOSING.md](docs/EXPOSING.md) describes the Tailscale setup this was run with and what must not be public.
2. In each app you want, copy `.env.example` to `.env`, set your hub address, and put the same hosts in `app.json` under `permissions > network > whitelist`.
3. `npm run pack`, then upload the `.ehpk` with Even's CLI (`npx evenhub login`, `npx evenhub create ...`, promote it to beta, add yourself as a tester). `apps/guitar-tabs/README.md` has the commands.
4. Pair: open a pairing window on the hub (one command, in docs/EXPOSING.md) and open the app with Tailscale on. Canvas uses the token baked in by `token.mjs` instead.

The bundle IDs in `app.json` are `com.example.*` placeholders; the originals were replaced. Use your own.

## Configuration

| What | Where |
|---|---|
| Hub tokens, port, whisper address, paths to tools | Environment: [config/hub.env.example](config/hub.env.example) |
| Hub address in each phone app | `apps/*/.env` (see each `.env.example`) and `app.json` |
| Dashboard menu and follow-along switch | `~/.config/g2-dashboard/menu.json`: [config/menu.example.json](config/menu.example.json). Read again within 5 seconds, no restart |
| Dashboard and Tabs app tokens | `~/.config/g2-dashboard/app-tokens.json`, `~/.config/g2-tabs/app-tokens.json` (hashes only, written by pairing) |
| Canvas connector secret and app tokens | `~/.config/g2-canvas/` (written by `rotate.mjs` and `token.mjs`) |
| Watchdog | `WD_HUB_LABEL` (your launchd label), `WD_HUB_URL`, `WD_FAILS`, `WD_BUSY_GRACE_MS`; run `node watchdog/watchdog.mjs` once a minute |

There are four kinds of token and they do not cross: `BRIDGE_TOKEN` (push to the built-in app, talk to the voice agent), `REMOTE_TOKEN` (only [POST /remote](docs/REMOTE.md)), per-app tokens (one socket each), and the Canvas connector secret (push cards only).

## Tests

```sh
node tests/tabs-follow.test.mjs        # follow-along matcher, then the Tabs screen with a fake phone: 28 checks, ~40 s
node --test tests/tabs-pair.test.mjs   # tailnet pairing rules with a fake tailscaled: 5 tests
node tests/watchdog.test.mjs           # watchdog patience against a made-up hub, dry run: 10 checks
node bridge/canvas/test/run.mjs        # Canvas feed, navigation, MCP endpoint, every renderer: 128 checks
```

All four passed on the machine this copy was prepared on. `tests/tabs-follow.test.mjs` has a further part that speaks a song with the Mac's `say` voice over a synthetic guitar into a real whisper.cpp server (`WHISPER_URL=... node tests/tabs-follow.test.mjs`); that part was not run on this copy.

The three phone packages pass `tsc --noEmit`. None was built, packed or run from this copy.

## Limits

- **This is a cut-down copy of a personal system.** The original Dashboard has about fifteen screens tied to one person's calendar, house, messages and accounts. They are not here. `bridge/dashboard/index.mjs` keeps the shell and the Tabs screen as they run, plus a small Notes screen written for this copy. `apps/dashboard` had its phone-drawn screens removed. The reduced Dashboard has been exercised by the tests above, not on glasses.
- **Never run on real glasses from this repository.** The original ran daily on one pair of G2 with one iPhone. Follow-along was tested with a synthetic voice; a person singing, and the glasses' microphone staying open for a whole song, were not proven.
- **The voice loop gives a speech transcript a lot of power.** `bridge/server.mjs` starts Claude Code with `--permission-mode bypassPermissions` in `G2_AGENT_CWD`. A misheard sentence can run tools. Leave `CLAUDE_BIN` unset, or point the folder at something disposable, unless you accept that. The phone package for this built-in voice app is not in this repository.
- **macOS assumptions.** Default paths point at Homebrew (`/opt/homebrew/bin/ffmpeg`), the watchdog uses `launchctl`, and the Canvas renderer loads a macOS system font. All are overridable or would need porting.
- **Tailscale assumptions.** Pairing trusts `tailscale whois`, and `rotate.mjs` edits Tailscale Funnel routes. Another proxy needs its own pairing check.
- **Song search scrapes Ultimate Guitar.** `bridge/tabs/index.mjs` reads their pages at run time. That can break at any time and is subject to their terms; nothing from them is stored in this repository.
- **`show_youtube_stills`** downloads video with `yt-dlp` to pick frames. Same caveat.
- **Single user.** One hub, one wearer, no accounts.
- `bridge/package-lock.json` is absent because a dependency moved between packages when this copy was made; `npm install` resolves current versions.

## Credits and third-party notices

- **Even Realities** makes the G2 and the SDK. The apps depend on `@evenrealities/even_hub_sdk`, `@evenrealities/evenhub-cli` and `@evenrealities/evenhub-simulator` from npm. They are Even Realities' software under their terms and are not included here. This project is not affiliated with or endorsed by Even Realities.
- `@evenrealities/pretext` (MIT) provides the firmware's font metrics used by `bridge/textfit.mjs`.
- `wrapG2()` in `bridge/textfit.mjs` is ported from [b-d](https://github.com/b-d-io/b-d) (Apache-2.0); the licence text is in [third_party/b-d-LICENSE](third_party/b-d-LICENSE).
- `@modelcontextprotocol/sdk`, `ws`, `zod` and `@napi-rs/canvas` are used under their own licences.
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) does the speech-to-text, as a separate server you run.
- Display and SDK notes credit community sources inline, notably [even-g2-notes](https://github.com/nickustinov/even-g2-notes).

Licence: to be decided before release.
