# Guitar Tabs for Even Realities G2

A standalone glasses app (Even Hub SDK 0.0.16): a song library and a tab player that turns its own
pages in time with the tempo. It runs entirely inside the Even app; the library and the player need no network. Voice search (hold and say a song name) goes through the hub's `bridge/tabs` module.

## On the glasses

| Screen | Swipe | Tap | Double tap | Hold |
| --- | --- | --- | --- | --- |
| Song list | pick a song | open it | exit | |
| Player | turn the page | play / pause | back to the list | speed mode (swipe +/- 5%, tap when done) |

Line 1 is the status line, line 2 carries a playhead (`v`) that steps across the tab on half beats,
and the remaining 8 lines show one tab system or four chord-and-lyric pairs. Play starts with a
one-bar count-in.

## Adding tabs

Open the app on the phone, tap **Add a tab**, paste plain text. Six-line tabs, chords over lyrics
and `[G]inline` chords are all understood. Optional first lines: `BPM: 96`, `Time: 3/4`, `Capo: 2`,
`LineBeats: 8`. Section names: `[Chorus]` or a plain `Chorus` line. Tabs are saved in the Even app.

## How pages are made (src/layout.ts)

The glasses font is proportional, so a tab cannot simply be printed. `src/widths.json` holds glyph
widths measured in Even's simulator (`tools/measure`). Tab columns are placed on a pixel grid and
strings that fall behind get an extra dash, which keeps every column within about 5 px. Long
systems are joined and re-cut at barlines to fit 556 px, spread evenly over the pages. Each bar
lasts `Time` beats at `BPM`; that sets how long a page stays up.

## Develop

```bash
npm run dev      # serve on 127.0.0.1:5199
npm run sim      # Even Hub simulator pointed at it
npm test         # parser check on a pasted-style tab
npm run pack     # type-check, build, write guitar-tabs.ehpk
```

## Install as a Beta build

```bash
npx evenhub login
npx evenhub create guitar-tabs.ehpk --name "Guitar Tabs" --tagline "Auto-scrolling guitar tabs" --icon icon.png
npx evenhub promote 0.1.0 --to beta
npx evenhub testers add <your Even account email>
```

Accept the invitation email, then install Guitar Tabs from the Even app. For a later version, bump
`version` in `app.json`, `npm run pack`, `npx evenhub upload guitar-tabs.ehpk -m "what changed"`,
and promote that version.

Not yet checked on real glasses: page turns with the phone locked (if they stall, turn on
**Keep-alive** in the phone page), and how smooth the playhead is over Bluetooth (it can be turned
off there too).
