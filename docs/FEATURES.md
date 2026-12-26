# How the parts work

## The Run screen

![Four Run screens: allowing a phone, a live heart rate, a reading two minutes old, and no watch](run-screen.png)

*Drawn from the hub's real frames with the measured letter widths. The typeface is a stand-in.*

A running app on the phone posts the run every ten seconds. The first time, the glasses show a code and ask; a tap allows that phone and nothing else. Five lines stay in the same place for the whole run. When the heart rate is missing the line says why: no watch, no permission, or no reading. A reading older than 30 seconds shows its age, and after five minutes it is gone. It is off until you add it to the menu. The contract is in [docs/VITALS.md](VITALS.md).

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

The five bundled songs are traditional tunes and practice pieces in simple arrangements. Voice search fetches other tabs from Ultimate Guitar at run time (see the [limits](../README.md#limits)).

## Canvas: what an agent can show

Canvas is an MCP connector with 13 tools. A push becomes the newest item of a feed of 20. Text is shown as it is and never executed. If you are reading when something arrives, you get a small notice and your page stays put.

![Eighteen Canvas card types rendered with sample data](canvas/card-types.png)

All sample data, defined in `bridge/canvas/render/samples.mjs` and captured in Even's simulator.

| Tool | Shows | Sample |
|---|---|---|
| `canvas_card` | Title, body, optional icon and footer. Long text pages by whole lines | [text](canvas/type-card_text.png), [long](canvas/type-card_long.png) |
| `canvas_chart` | Bar, two-series bar, line, sparkline, small table | [bar](canvas/type-chart_bar.png), [two series](canvas/type-chart_bar2.png), [line](canvas/type-chart_line.png), [sparkline](canvas/type-chart_spark.png), [table](canvas/type-chart_table.png) |
| `canvas_list` | Plain list, checklist, values, or a grid of tiles | [checklist](canvas/type-list_checks.png), [values](canvas/type-list_values.png), [grid](canvas/type-list_grid.png) |
| `canvas_number` | One big number with unit, change and sparkline | [number](canvas/type-number_delta.png) |
| `canvas_status` | ok, warn, busy (with steps), error, info | [ok](canvas/type-status_ok.png), [warn](canvas/type-status_warn.png), [busy](canvas/type-status_busy.png), [error](canvas/type-status_error.png), [info](canvas/type-status_info.png) |
| `canvas_image` | A picture from an http(s) or `data:` URL, toned down so the view stays see-through | [line art](canvas/type-image_data.png) |
| `canvas_deck` | Several of the above as pages of one item | [page 1](canvas/type-deck_page1.png) |
| `canvas_clear`, `canvas_state` | Clear the feed; read whether the last push was seen (never the content) | |
| `canvas_message`, `canvas_artifact`, `canvas_app`, `canvas_app_result` | Richer deliveries with choices the wearer can tap. In this repository they show as plain cards: the screen that drew them fully is not published | |

Navigation (pages, then older and newer cards, hide and resume) is shown in [paging](canvas/gifs/paging-long-card.gif), [between cards](canvas/gifs/between-cards.gif), [hide and resume](canvas/gifs/hide-and-resume.gif) and a [contact sheet](canvas/gifs/navigation-contact.png). The reasoning is in [docs/canvas/navigation-research.md](canvas/navigation-research.md).

## Keeping it running

`watchdog/watchdog.mjs` runs once a minute. An early version restarted a slow hub three times in ten minutes while someone was talking through the glasses, so it is patient now: three misses in a row, and three minutes if glasses are connected.

A speech server can be up and still fail every clip. It happened here after a GPU reset. Some errors also arrive inside a normal reply, which the hub used to show as silence. It now counts clips that fail in a row. With `WD_WHISPER_LABEL` set, the watchdog reacts to three failures by sending one second of silence itself. If that fails too, it restarts the speech server, then waits 2, 4, 8, 16 and 32 minutes between tries, and after five it stops and says so once. This is off by default.
