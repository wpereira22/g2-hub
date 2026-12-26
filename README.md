# g2-hub

Software for a pair of Even Realities G2 smart glasses. One Node process on a Mac draws every screen, listens when you hold to talk, and lets AI agents put cards, charts and lists on the lens.

![Eighteen kinds of card an agent can show, in green on black, with sample data](docs/canvas/card-types.png)

*Captured in Even's simulator with sample data, not a photo through the lens.*

I built it because I wanted my agents, my guitar tabs and my run in front of my eyes instead of on my phone. This is the part of that system that makes sense for someone else to read.

## What's here

- **Canvas:** 13 MCP tools that let an agent show cards, charts, lists and pictures. A new card never interrupts what you are reading.
- **Guitar Tabs:** tabs laid out for the glasses. The sheet can follow your singing by matching a rough transcript to the lyrics.
- **Run screen:** heart rate and pace from a running app, once you allow it on the glasses. An old reading never looks like a live one.
- **Watchdog:** restarts things without interrupting the person using them.

[docs/FEATURES.md](docs/FEATURES.md) explains each one. Two files worth opening: [`tabs-follow.mjs`](bridge/dashboard/tabs-follow.mjs), which finds your place in a song, and [`vitals.mjs`](bridge/vitals.mjs), which handles the run.

## How it works

The display is 576 by 288 pixels and one colour. Text is quick, pictures are slow, and the only inputs are taps, swipes and a hold. So the hub sends text where it can and moves by whole lines.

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

The phone apps mostly draw what they are sent, so a new screen needs nothing installed. Only the Canvas connector and the Dashboard's connection can be reached from the internet. [docs/EXPOSING.md](docs/EXPOSING.md) has the rules, and [docs/G2-DISPLAY.md](docs/G2-DISPLAY.md) has the display measurements.

## Limits

- **This copy hasn't been used on glasses.** It is cut down from a personal system. Its tests pass, and the three phone apps build.
- **Following your singing isn't proven.** It was tested with a synthetic voice, not a person.
- **The Run screen has never had a real phone or watch behind it.** Only the hub's half exists here.
- **The voice agent is a lot of trust to give a transcript.** It is off by default. If you set `CLAUDE_BIN`, the hub starts Claude Code without permission prompts, and a misheard sentence can run tools.
- **It assumes a Mac and Tailscale,** one hub and one wearer.
- **Song search reads Ultimate Guitar's pages, and one tool downloads YouTube video.** Either can break any day, and those sites' terms apply. Nothing from them is stored here.
- `canvas_message`, `canvas_artifact` and `canvas_app` show as plain cards here. The screen that drew them fully isn't published.

## Run it

You need a Mac, Node 20 or later and `ffmpeg`. The quickest look needs no hub and no glasses:

```sh
cd apps/guitar-tabs
npm install
npm run dev        # leave this running
npm run sim        # Even's simulator, in another terminal
```

[docs/RUNNING.md](docs/RUNNING.md) covers the hub and real glasses.

## Tests

Install once with `cd bridge && npm install && cd canvas && npm install`, then from the top folder:

```sh
node tests/watchdog.test.mjs
node tests/tabs-follow.test.mjs
node --test tests/hub.test.mjs tests/vitals.test.mjs tests/tabs-pair.test.mjs
node bridge/canvas/test/run.mjs
```

All of them pass on a Mac with Node 25. One part, which plays a sung song into a real speech server, was skipped.

## Licence and credits

[MIT](LICENSE), except `wrapG2()` and its helpers in `bridge/textfit.mjs`. Those are ported from [b-d](https://github.com/b-d-io/b-d) and stay under Apache-2.0. See [third_party/README.md](third_party/README.md).

- Even Realities' SDK, command line tool and simulator come from npm under their own terms and aren't included. This project is not affiliated with or endorsed by Even Realities.
- The five bundled songs are traditional tunes and practice pieces.
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) does the speech-to-text, as a separate server you run. The display notes credit community sources inline, notably [even-g2-notes](https://github.com/nickustinov/even-g2-notes).
