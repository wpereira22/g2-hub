![A Canvas card arriving on the glasses while another is being read, captured in Even's simulator with demo data](docs/canvas/gifs/new-push.gif)

# g2-hub

Software for a pair of Even Realities G2 smart glasses. One Node process on a Mac draws every screen, listens when you hold to talk, and lets AI agents put cards, charts and lists on the lens.

I built it because I wanted my agents, my guitar tabs and my run in front of my eyes instead of on my phone. This repository is the part of that system that makes sense for someone else to read. The picture above is Even's simulator with made-up cards, not a photo through the lens.

**If you have two minutes, look at:**

- [`bridge/dashboard/tabs-follow.mjs`](bridge/dashboard/tabs-follow.mjs): 122 lines that work out where you are in a song from a bad transcript of your singing.
- [`bridge/vitals.mjs`](bridge/vitals.mjs): a phone asks to connect, the glasses ask you, and an old heart rate never looks like a live one.
- [`watchdog/`](watchdog): restarting things without interrupting the person who is using them.

## The constraint

The display is 576 by 288 pixels and one colour. Lit pixels glow over the real world and black is see-through. Text is drawn by the glasses' own firmware in a proportional font. A picture goes over Bluetooth in tiles, and each tile takes a noticeable fraction of a second. Input is a tap, a double tap, a swipe up or down, and a hold.

So: text wherever possible, pictures only when they earn their cost, whole lines instead of smooth scrolling, and nothing that jumps in front of you while you are reading. The measurements are in [docs/G2-DISPLAY.md](docs/G2-DISPLAY.md).

## How it works

```mermaid
flowchart TB
  subgraph Glasses
    G["G2 display, mic, touch"]
  end
  subgraph Phone
    D["Dashboard and Canvas packages<br/>draw what they are sent"]
    T["Guitar Tabs package<br/>lays out tabs itself"]
    R["A running app<br/>heart rate from the watch"]
  end
  subgraph Mac["Mac, loopback only"]
    S["Router<br/>public gate, five kinds of token"]
    DM["Dashboard<br/>one method per screen"]
    CM["Canvas<br/>feed, renderers, MCP"]
    V["Vitals<br/>pairing, latest run"]
    W["whisper.cpp"]
    WD["Watchdog<br/>once a minute"]
  end
  A["AI agents"] -- "MCP, secret path" --> S
  G <-- Bluetooth --> D
  G <-- Bluetooth --> T
  D <-- WebSocket --> S
  T -- "HTTPS, song search" --> S
  R -- "HTTPS, every 10 s" --> S
  S --> CM
  S --> DM
  S --> V
  V --> DM
  DM -- "a few seconds of sound" --> W
  WD -. "checks, restarts" .-> S
  WD -. "checks, restarts" .-> W
```

- **The phone does almost nothing.** Dashboard and Canvas open a WebSocket, draw the frames they receive, and send back gestures and microphone audio. A new screen is a new method on the hub, with nothing to install.
- **Nothing is sent twice.** The hub compares each frame with the last one and stays quiet when nothing changed.
- **The public internet reaches two things:** the Canvas connector and the Dashboard socket. Everything else answers 404 from outside. [docs/EXPOSING.md](docs/EXPOSING.md) has the rules.

## The Run screen

![Four Run screens: allowing a phone, a live heart rate, a reading two minutes old, and no watch](docs/run-screen.png)

*Drawn from the hub's real frames with the measured letter widths. The typeface is a stand-in.*

A running app on the phone posts the run every ten seconds. The first time, the glasses show a code and ask; a tap allows that phone and nothing else. Five lines stay in the same place for the whole run. When the heart rate is missing the line says why: no watch, no permission, or no reading. A reading older than 30 seconds shows its age, and after five minutes it is gone. It is off until you add it to the menu. The contract is in [docs/VITALS.md](docs/VITALS.md).

## Guitar Tabs that follow your singing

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
7. A swipe moves the sheet by hand and it keeps listening from there. Tap stops. It closes the microphone after 6 minutes without a match, and says so if the microphone never opened, went quiet, or the speech server is failing.

What is sung stays in memory for a few seconds and is never logged. Tabs without lyrics keep the timed scroll; `"tabs": {"follow": false}` in `menu.json` gives it back to every song.

The five bundled songs are traditional tunes and practice pieces in simple arrangements. Voice search fetches other tabs from Ultimate Guitar at run time (see "Limits").

## Canvas: what an agent can show

Canvas is an MCP connector with 13 tools. A push becomes the newest item of a feed of 20. Text is shown as it is and never executed. If you are reading when something arrives, you get a small notice and your page stays put.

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

## Keeping it running

`watchdog/watchdog.mjs` runs once a minute. An early version restarted a slow hub three times in ten minutes while someone was talking through the glasses, so it is patient now: three misses in a row, and three minutes if glasses are connected.

A speech server can be up and still fail every clip. It happened here after a GPU reset. Some errors also arrive inside a normal reply, which the hub used to show as silence. It now counts clips that fail in a row. With `WD_WHISPER_LABEL` set, the watchdog reacts to three failures by sending one second of silence itself. If that fails too, it restarts the speech server, then waits 2, 4, 8, 16 and 32 minutes between tries, and after five it stops and says so once. This is off by default.

## Tests

```sh
node tests/watchdog.test.mjs           # patience, and the speech check: 22 checks, needs nothing installed
node tests/tabs-follow.test.mjs        # follow-along, then the Tabs screen with a fake phone: 29 checks, about 45 s
node --test tests/vitals.test.mjs      # pairing on the glasses, tokens, every missing-reading case: 7 tests
node --test tests/hub.test.mjs         # the hub as a process, over real HTTP: 5 tests
node --test tests/tabs-pair.test.mjs   # who may pair a phone, with a fake tailscaled: 6 tests
node bridge/canvas/test/run.mjs        # Canvas feed, navigation, MCP endpoint, every renderer: 128 checks
```

All six pass, on Linux with Node 22. That run had no access to Even's packages: letter widths came from `widths.json` in place of `@evenrealities/pretext`, and `ws` was the copy bundled with Playwright. The three phone packages were not built. One more part of the follow-along test speaks a song with the Mac's `say` voice into a real whisper.cpp server; it needs a Mac and was not run on this copy.

To run it yourself: [docs/RUNNING.md](docs/RUNNING.md).

## Limits

- **This is a cut-down copy of a personal system.** The original Dashboard has about fifteen screens tied to one person's calendar, house and messages. They are not here. What is here has been exercised by the tests above, not on glasses.
- **Follow-along has not been proven with a person singing.** It was tested with a synthetic voice over a synthetic guitar. Whether the glasses' microphone stays open for a whole song is not known either.
- **The Run screen has never had a real phone or watch behind it.** The hub half is written and tested. The phone half is a contract in a document.
- **The speech check catches errors, not nonsense.** A server that answers with wrong words looks healthy to it.
- **The voice agent is a lot of trust to give a transcript.** With `CLAUDE_BIN` set, the hub starts Claude Code with `--permission-mode bypassPermissions`, and a misheard sentence can run tools. Left empty, it is off.
- **It assumes a Mac and Tailscale.** The watchdog uses `launchctl`, the renderer loads a macOS font, and pairing trusts `tailscale whois`.
- **Song search reads Ultimate Guitar's pages at run time,** and `show_youtube_stills` downloads video with `yt-dlp`. Both can break any day and are subject to those sites' terms. Nothing from them is stored here.
- **One hub, one wearer, no accounts.**
- `bridge/package-lock.json` is missing because a dependency moved between packages when this copy was made.

## Credits and third-party notices

- **Even Realities** makes the G2 and the SDK. The apps depend on `@evenrealities/even_hub_sdk`, `@evenrealities/evenhub-cli` and `@evenrealities/evenhub-simulator` from npm. They are Even Realities' software under their terms and are not included here. This project is not affiliated with or endorsed by Even Realities.
- `@evenrealities/pretext` (MIT) provides the firmware's font metrics used by `bridge/textfit.mjs`.
- `wrapG2()` in `bridge/textfit.mjs` is ported from [b-d](https://github.com/b-d-io/b-d) (Apache-2.0) and changed. Details in [third_party/README.md](third_party/README.md).
- `@modelcontextprotocol/sdk`, `ws`, `zod` and `@napi-rs/canvas` are used under their own licences.
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) does the speech-to-text, as a separate server you run.
- Display and SDK notes credit community sources inline, notably [even-g2-notes](https://github.com/nickustinov/even-g2-notes).

## Licence

Not chosen yet. Until there is a licence file, you may read this code but nobody has been given the right to reuse it.
