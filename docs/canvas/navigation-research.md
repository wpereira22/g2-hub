# Canvas navigation research (G2)

Date: 2026-12-06. Scope: gestures, paging, history, hide/show, exit, menu, event-handling gotchas.
Only pattern ideas were taken. No code was copied from any repo.

## Sources

| Source | Licence | What we took |
|---|---|---|
| hub.evenrealities.com/docs: display, device-apis, page-lifecycle, contextual-menu, design-guidelines | Official docs | Event enum and routing, the one-capture-container rule, menu API, rules for `shutDownPageContainer(1)` |
| even-realities/evenhub-templates (text-heavy, minimal) | MIT | Pre-paginate with `@evenrealities/pretext`, 27 px line height, `3 / 12` counter, serialised bridge writes, how to resolve a missing eventType |
| nickustinov/even-g2-notes | none (read-only) | Event quirks, exit-dialog event inversion, image-channel defect after the dialog, `createStartUpPageContainer` works only once |
| fabioglimb/even-toolkit | MIT | Debounce figures: same-direction swipe 350 ms, direction change 50 ms, ignore scrolls for 110 ms after a tap and 80 ms after a text update, tap duplicates 90/140 ms |
| fabioglimb/even-browser | none | Lines-per-page setting, page numbers, double tap pops history |
| gabrielevierti/glyph | MIT | Repaint all tiles on foreground-enter; tile borders sit between regions that change at different rates |
| RAZKOM/g2-kit | MIT | Normalised events (hold, release, menu, foreground, exit), `nextIs: 'down'` default, `eventSource` mapping |
| tntpsu/Pulse | none | Card carousel: swipe changes card, double tap = back except on the root, tap-and-hold menu (Jump to card, Refresh) |
| tntpsu/even-card-platform | MIT | Skimmed only. It is a gesture model for card games and adds nothing new here |
| lettucegoblin/omnieven | none | Server-rendered dashboard, the closest analogue to Canvas. Drops a repeated gesture while the previous render is still drawing; double tap = home, and on the home screen it opens the exit dialog; toasts for notifications |
| maurricemccann/even-hub-teleprompter | all rights reserved (read-only) | 300 ms swipe gap ("an unthrottled flick queued more turns than intended"), `n / total`, holds at both ends with no wrap, ignores menu events 4/5 |
| jarekbird/g2-tap-guard (found via awesome list) | MIT | Hardware sometimes reports a swipe as a tap; ignore taps within a window after a scroll, and extend the window on each stray tap |
| wetty-serial/even-g2-design-system | none | Swipe gate 350 ms, tap guard 200 ms after a non-tap gesture, hold-to-repeat (first step at 400 ms, then every 400 ms, stops after 60 steps or 30 s), 1.5 s toast, auto-retry every 30 s or on tap |
| mjtomei/pageborne | no repo licence (LICENSING.md lists third-party notices only) | Double tap cancels; "Hold to retry" |
| jcpsimmons/g2-pace-reader | MIT | Double tap opens the system exit flow |
| marcometz/daily-app-even-g2 | none | Confirms SCROLL_TOP = up and SCROLL_BOTTOM = down |
| pangoleen/awesome-even-realities-g2 | NOASSERTION | Index, which led to g2-tap-guard |
| watchOS HIG (vertical page TabView with page indicator, Digital Crown, Smart Stack), Wear OS (position and scroll indicators that fade out, tiles), teleprompter practice | from background knowledge; these pages were not fetched | One axis moves through a stack; a position indicator appears only while moving; whole-line pages with a continuation cue |

All listed repos exist.

## Adopt

1. **The capture container is a full-screen text container containing `' '`, placed behind the image tiles, and it never overflows.** Every swipe then arrives at once as a boundary event (`textEvent` 1/2). With overflowing text the firmware scrolls internally and reports only the ends. A list capture container reports no event per swipe.
2. **One axis covers everything: down = further into a single feed.** The feed runs newest item page 1 to its last page, then the next older item, down to item 20. This is the Smart Stack / notification-feed model. Swipe up goes back toward newest.
3. **A boundary bump between items.** On the last page of an item, the first swipe down only shows "▼ older: <title>" in the footer. A second swipe within 2 s crosses to the older item. This prevents accidental 1-5 s image loads while reading a deck. The newest end and the oldest end hold and do not wrap (teleprompter).
4. **Skim with text, settle with images.** On a swipe, update the target index and the native-text header and indicator at once. Send image tiles only after input has been quiet for about 250 ms, and only for the final target. While a render is in flight, replace the pending target rather than queue it (omnieven, teleprompter).
5. **Debounce:** same-direction swipe 300-350 ms, direction change 50 ms. Ignore scrolls for 80 ms after any `textContainerUpgrade` and 110 ms after a tap.
6. **Tap guard:** ignore a tap within about 600 ms of a scroll, and extend the window on each stray tap (g2-tap-guard).
7. **Tap = hide/show.** Hide rebuilds with only the capture container and keeps `menuObject`. Any tap or a new push shows the display again.
8. **Double tap = home or back.** Away from home (an older item, or page > 1), it jumps to newest item page 1. On home it calls `shutDownPageContainer(1)`, which the store requires. Ring and temple behave the same; do not branch on `eventSource`.
9. **Long press (9) = peek** while the press is held: item title, time, source and `3/20` history position in native text. Release (10) restores the view. This is never the only way to reach anything, because the OS takes tap-then-long-press for the menu.
10. **Contextual menu (5 items or fewer, verb labels):** Newest, Hide, Resend, Older, Clear. Re-send `menuObject` on every `rebuildPageContainer`.
11. **Paging:** pre-paginate text with pretext `measureTextWrap`. Use whole lines only, 27 px per line, giving 10 lines full screen; reserve one strip line for the counter, leaving 8 body lines with padding. Prefer a page break at a paragraph or sentence end within the last 2 lines. Show "▼" at bottom right when more follows. Deck pages are authored and are never reflowed.
12. **Indicators:** page counter `2/5` in a corner, only when n > 1. History position appears only when not on newest, as "older 3/20" in dim grey (`textColor`, SDK 0.0.14+). Fade both about 2 s after the last swipe, like the Wear OS position indicator.
13. **New push while the user is browsing an older item or page > 1:** do not yank the view. Show a toast "New: <title> · double-tap" for about 3 s. If on newest page 1, or hidden, show the new item.
14. **Offline:** a one-line status "offline · cached". Keep the history usable. Retry automatically every 30 s, or at once on tap from the status screen. The empty state reads "Nothing yet. Ask Claude to show something." plus the connection state.

## Reject

- **Line-overlap paging (carrying the last line onto the next page).** It costs a body line out of 8 and needs a separate dim container. "▼" plus clean breaks does the same job.
- **List containers for navigation.** They give no per-swipe events, allow at most 20 items, and can only be changed by a rebuild. Render lists as text.
- **Firmware internal text scrolling.** It reports only the ends and gives no position for indicators.
- **Page dots.** Twenty items is too many dots; use a counter.
- **Wrap-around at either end.**
- **Ring-specific gestures** (as in Pulse's ring double tap). They are unknown to users and need `eventSource`, which older SDKs or hosts may omit.
- **Rebindable gestures** (omnieven). Not worth building for a single-purpose display.
- **A custom exit UI or `shutDownPageContainer(0)` on root.** The store rejects it.
- **Long press as the only way to reach a feature.**

## SDK gotchas

- `OsEventTypeList`: CLICK 0, SCROLL_TOP 1, SCROLL_BOTTOM 2, DOUBLE_CLICK 3, FOREGROUND_ENTER 4, FOREGROUND_EXIT 5, ABNORMAL_EXIT 6, SYSTEM_EXIT 7, LONG_PRESS 9, LONG_PRESS_RELEASE 10 (9 and 10 need SDK 0.0.14+ and Even App 2.2.9+).
- **Zero values are omitted.** A tap arrives as `{sysEvent:{eventSource:1}}` with no `eventType`. Resolve the default per envelope (`env ? env.eventType ?? 0 : null`), never as `event.sysEvent?.eventType ?? 0`, because the latter turns every other event into a tap. Match 1, 2, 3, 9 and 10 first; treat CLICK as the fallback. A missing `listEvent.currentSelectItemIndex` means item 0.
- **Routing with text capture:** taps, double taps, long press and lifecycle events arrive on `sysEvent`; swipes arrive on `textEvent`. `sysEvent` has no `containerID` or `containerName`. `eventSource`: 1 = right temple, 2 = R1 ring, 3 = left temple (SDK 0.0.15+, may be absent). The simulator sends clicks as `sysEvent`, so handle all three envelopes.
- **Menu:** selections arrive as `event.menuItemClickEvent.itemID` (non-zero uint32, at most 10 items, `itemName` at most 32 bytes), whichever container is capturing. Opening and closing the menu fires 4 and 5, so these are not real background events; keep handlers idempotent. A rebuild without `menuObject` clears the menu.
- **Exit dialog:** 4 = the dialog appeared and the page was cleared host-side. 5 = the user chose No. 7 = the user chose Yes. Set a flag when calling `shutDownPageContainer(1)`. Firmware sends duplicate sys events 50-100 ms apart, so dedupe lifecycle events over about 600 ms. **Image-channel defect** (fw 2.2.7.14 / SDK 0.0.13): after the dialog is cancelled, every `updateImageRawData` returns `sendFailed` until restart. Re-test on current firmware. If it still happens, fall back to text-only and show "restart for images".
- `createStartUpPageContainer` works only once per session. A retry blocks about 2.1 s and input is dropped meanwhile. Latch "called", not "succeeded".
- Serialise `updateImageRawData` calls and await each one. A `textContainerUpgrade` with a mismatched `containerID` or `containerName` fails silently. On a foreground return, repaint all tiles.

## Round 3: hiding, waking, Even AI and gestures (Dec 2026)

Researched 2026-12-06. support.evenrealities.com returns 403 to automated fetches, so its articles are cited from search-result extracts and marked "(via search)". SDK checked: `@evenrealities/even_hub_sdk` 0.0.16.

### How the G2 hides and wakes the display

- **HeadUp dashboard:** tilting the head up past a set angle shows the Dashboard. A slider sets the angle from 0° to 60°. A "Recalibrate 0° position" button resets the reference after the frames move on the face. One user settled on 30°: too shallow triggers during normal movement, too steep needs a deliberate look up. Source: [Placeb0 settings walkthrough, note.com, Feb 2026](https://note.com/long_zinnia995/n/n025b4a1b54b3?hl=en). Even support also has an article on the HUD not appearing when looking up ([support 17143921759759](https://support.evenrealities.com/hc/en-us/articles/17143921759759--Head-Up-Display-of-G2-Glasses-Does-Not-Work-When-Looking-Up-But-Works-When-Looking-Down), via search).
- **Auto display off:** the Dashboard settings include "Auto display off" with 3 s, 5 s, 10 s, 15 s or Never ([note.com](https://note.com/long_zinnia995/n/n025b4a1b54b3?hl=en)). The Dashboard turns off after 10 s of inactivity by default ([support "Dashboard" 14269247458319](https://support.evenrealities.com/hc/en-us/articles/14269247458319-Dashboard), via search). Whether the same timeout applies while a plugin is in front is [unconfirmed]. Legato's report (below) shows that a plugin's screen does go off.
- **Manual off:** double tap on the Dashboard turns it off ([support Dashboard](https://support.evenrealities.com/hc/en-us/articles/14269247458319-Dashboard), via search). Every app's contextual menu has an OS item, **Display off**, at the top, which the SDK cannot reach ([Even Hub contextual-menu doc](https://hub.evenrealities.com/docs/build/contextual-menu)).
- **Wake:** double tap wakes the display and opens the Dashboard ([9to5Google review](https://9to5google.com/2026/02/19/review-even-realities-g2-smart-glasses/); [support Dashboard](https://support.evenrealities.com/hc/en-us/articles/14269247458319-Dashboard), via search). A tap on the stem also wakes it ([TechCrunch](https://techcrunch.com/2026/07/11/smart-glasses-without-a-camera-even-realities-bets-productivity-beats-recording-everyone/), via search). "Hey Even" works with the display off (support 14274515708559, via search).
- **No wake:** with Wear Detection on and the glasses off the face, taps, holds and voice do not wake the display ([support Wear Detection 17451244132879](https://support.evenrealities.com/hc/en-us/articles/17451244132879-Wear-Detection), via search). In Silent Mode, tilting the head up does not turn the screen on ([TechRadar](https://www.techradar.com/computing/virtual-reality-augmented-reality/even-realities-g2-review), via search).
- **Head down:** no source describes a separate head-down action. The display goes off through the timeout [unconfirmed].

### What happens to a running Even Hub app (events, WebView/socket, containers)

| Situation | Events the app gets | WebView, socket, page | Source |
|---|---|---|---|
| Display goes off (timeout) | `FOREGROUND_EXIT` 5 | WebView keeps running. Legato keeps polling every 5 s while the screen is off | [cpave3/legato PR #420](https://github.com/cpave3/legato/pull/420) (merged 2026-11-26, hardware) |
| Display wakes (look up or tap) | **Nothing** | The page left on screen is assumed to come back. Whether draws sent during screen-off show on wake is untested even there [unconfirmed] | [legato PR #420](https://github.com/cpave3/legato/pull/420) |
| Contextual menu (OS overlay) | 4 on open, then `menuItemClickEvent`, then 5 on close | App not torn down: "FOREGROUND_EXIT_EVENT here means the overlay went away" | [contextual-menu doc](https://hub.evenrealities.com/docs/build/contextual-menu); [EvenChess lifecycle.ts](https://github.com/dmyster145/EvenChess/blob/main/src/app/lifecycle.ts) (overlay disambiguation) |
| Exit dialog (`shutDownPageContainer(1)`) | 4 = dialog shown, page cleared host-side; 5 = No; 7 = Yes | Rebuild after No. Image-channel defect seen on fw 2.2.7.14 | [even-g2-notes page-lifecycle.md](https://github.com/nickustinov/even-g2-notes/blob/main/docs/page-lifecycle.md); EvenChess |
| Even AI, notifications, Dashboard, Teleprompt or Navigate opened over the app | Presumably 5, then 4 on return [unconfirmed]. No source tests it | [unconfirmed] | none |
| Phone app backgrounded or locked | Not documented | Official doc: "Do not assume JavaScript, timers, or connections keep running after background or lock" (iOS); Android may reclaim the host; WebSocket "may disconnect during background, lock" | [background-lifecycle doc](https://hub.evenrealities.com/docs/build/background-lifecycle) |
| Same, newer host behaviour | n/a | "Headless WebView migration": the host snapshots `window.__getStateSnapshot()`, loads the **same plugin URL** in a new `HeadlessInAppWebView` that keeps pushing frames, and swaps back on resume. Without exporters the plugin "starts from scratch". `setBackgroundState` / `onBackgroundRestore` are **not in SDK 0.0.16** typings [unconfirmed which host versions do this] | [everything-evenhub background-state skill](https://github.com/even-realities/everything-evenhub/blob/main/plugins/everything-evenhub/skills/background-state/SKILL.md) |
| Unexpected disconnect | `ABNORMAL_EXIT_EVENT` 6 | n/a | [handle-input skill](https://github.com/even-realities/everything-evenhub/blob/main/plugins/everything-evenhub/skills/handle-input/SKILL.md) |

- **Other signals:** `onDeviceStatusChanged` reports `isWearing`, battery and charging ([device-apis doc](https://hub.evenrealities.com/docs/build/device-apis)). `onLaunchSource` fires once after load with `appMenu` or `glassesMenu` (SDK README). `sysEvent.systemExitReasonCode` exists (handle-input skill).
- **Containers:** no source says the host drops them on sleep. `rebuildPageContainer` is a full redraw where "all state is lost" ([page-lifecycle doc](https://hub.evenrealities.com/docs/build/page-lifecycle)). After a cold reload (headless migration or relaunch), `createStartUpPageContainer` runs again in the new WebView [unconfirmed whether the host accepts it].
- **Storage:** `bridge.setLocalStorage` / `getLocalStorage` take strings and survive app restarts. Browser `localStorage` / IndexedDB "do NOT reliably persist" ([device-features skill](https://github.com/even-realities/everything-evenhub/blob/main/plugins/everything-evenhub/skills/device-features/SKILL.md)). Storage writes share the BLE link, so debounce them and flush on exit ([glasses-ui skill](https://github.com/even-realities/everything-evenhub/blob/main/plugins/everything-evenhub/skills/glasses-ui/SKILL.md)).
- **Long press:** the 9/10 pair is not guaranteed. "If the app backgrounds or the page rebuilds between the two, the release never lands", so reset that state on 5 (handle-input skill).

### Gestures owned by the system and Even AI

| Gesture | Owner | What it does | Source |
|---|---|---|---|
| Double tap (outside apps) | OS | Wakes the display and opens the Dashboard. On the Dashboard it turns the display off or collapses an expanded card | [support Dashboard](https://support.evenrealities.com/hc/en-us/articles/14269247458319-Dashboard) (via search); [9to5Google](https://9to5google.com/2026/02/19/review-even-realities-g2-smart-glasses/) |
| Double tap (in a plugin) | App (event 3) | The store requires the root page to call `shutDownPageContainer(1)`, the system "End this feature?" No/Yes dialog | [page-lifecycle doc](https://hub.evenrealities.com/docs/build/page-lifecycle); [g2-launcher PR #10](https://github.com/rjmacalino/g2-launcher/pull/10) |
| Tap then long press, 1 s (fw 2.2.9+) | OS | Opens the menu (in a plugin: the contextual menu with Display off, Brightness, app items, Close). Before 2.2.9 a plain 1 s long press opened it | support (via search); [contextual-menu doc](https://hub.evenrealities.com/docs/build/contextual-menu); [device-apis doc](https://hub.evenrealities.com/docs/build/device-apis) |
| Press and hold, glasses or R1 (app 2.4.0+) | Even AI | Push-to-talk: hold to record and transcribe, release to stop | [support Even AI 14274515708559](https://support.evenrealities.com/hc/en-us/articles/14274515708559) (via search); [9to5Google, 2.4.0](https://9to5google.com/2026/10/26/even-realities-g2-glasses-update-adds-knowledge-based/) |
| Long press in a plugin | App (9 / 10) if the app's layer owns the press | SDK 0.0.14+, App 2.2.9+. The official skill calls 9/10 "tap then long press" and says delivery "depends on which layer owns the press". Whether Even AI's hold overrides it inside plugins is [unconfirmed] | [handle-input skill](https://github.com/even-realities/everything-evenhub/blob/main/plugins/everything-evenhub/skills/handle-input/SKILL.md) |
| "Hey Even" (voice) | Even AI | Starts Even AI, also with the display off. Toggle: Even AI settings > Voice wake up. Continuous listening allows follow-ups | support 14274515708559 (via search); [note.com](https://note.com/long_zinnia995/n/n025b4a1b54b3?hl=en) |
| Hold both temples 1 s | OS | Silent Mode on/off | support (via search); [9to5Google](https://9to5google.com/2026/02/19/review-even-realities-g2-smart-glasses/) |
| Tap 5 times quickly on both sides | OS | Restarts the G2 | support "How to Control" 13772400722063 (via search) |
| Tap or double tap while the display is off | OS | Wakes the display. Whether that tap also reaches the plugin is [unconfirmed] | TechCrunch, 9to5Google |
| Look up past the HeadUp angle | OS | Shows the Dashboard. What it shows when a plugin is open is [unconfirmed]; Legato implies the plugin page | note.com; legato PR #420 |
| R1 ring | Same as the temples | Tap = confirm, double tap = "Back, or dismiss", swipe = navigate, long press = "Open the menu" | [Even blog: The grammar of a ring](https://www.evenrealities.com/en-PL/blogs/even-insider/the-grammar-of-a-ring) |
| Gesture customisation | Even app | General settings list Long press, Knock, Single tap and Double tap as assignable ("More customization features coming soon"). Which device it covers and which actions can be assigned are [unconfirmed] | [note.com](https://note.com/long_zinnia995/n/n025b4a1b54b3?hl=en) |

### What the community recommends

- **Tap and swipe misreads are common.** "Taps identified as swipes and swipes identified as taps", and the menu's long press can be read as a swipe ([Engadget review](https://engadget.com/2288658/even-realities-g2-smart-glasses-review)). Debounce, use tap guards, and never make one misread costly. Round 2's g2-tap-guard numbers stand.
- **The temple strip is the weak point.** Wareable calls menu navigation the weakest part of the native tools and says the R1 ring fixes it "almost entirely" ([Wareable](https://www.wareable.com/wearable-tech/even-realities-g2-r1-review), via search). 9to5Google turned touch activation off after too many accidental activations ([9to5Google](https://9to5google.com/2026/02/19/review-even-realities-g2-smart-glasses/)). So: single-tap actions must be harmless.
- **Even's own grammar:** tap = confirm, double tap = back or dismiss, swipe = navigate, long press = menu "to see where you are" ([Even blog](https://www.evenrealities.com/en-PL/blogs/even-insider/the-grammar-of-a-ring)). This backs "Where am I" in the menu and double tap = back/home.
- **Double tap context:** a non-root page goes back or home, the root page opens the exit dialog. If unsure, "fail toward exit", since No costs nothing ([g2-launcher PR #10](https://github.com/rjmacalino/g2-launcher/pull/10); [even-g2-notes input-events.md](https://github.com/nickustinov/even-g2-notes/blob/main/docs/input-events.md)).
- **Reaching exit:** reach it through a menu to avoid the image-channel defect, as EvenChess does ([even-g2-notes page-lifecycle.md](https://github.com/nickustinov/even-g2-notes/blob/main/docs/page-lifecycle.md)).
- **Keep open pages live across screen-off:** keep reading while the screen is off, update in place with `textContainerUpgrade`, and send only what changed ([legato PR #420](https://github.com/cpave3/legato/pull/420)).
- **Don't build features on long press alone.** It is OS-contested, missing before App 2.2.9, and its release can be lost ([device-apis doc](https://hub.evenrealities.com/docs/build/device-apis); handle-input skill).
- **Persist with bridge storage, not browser storage.** Handle both a resumed WebView and a cold start ([background-lifecycle doc](https://hub.evenrealities.com/docs/build/background-lifecycle); device-features skill).

### What Canvas adopted

1. **Resume on the exact card and page** after tap-hide, display sleep, menu or overlay return, phone background (possible cold reload) and relaunch. Persist the position on the hub. Also write it to `bridge.setLocalStorage` (debounced, awaited) and read both at boot. A NEW unseen push still wins.
2. **Display sleep is not a lifecycle reset.** On 5, keep the socket and state and stop nothing important. Mark the view dirty. Wake sends no event, so do not wait for 4: repaint (in place where possible) on the first input after a 5, on any 4, and with a cheap periodic in-place refresh. Keep pushing updates while the screen is off and accept that they may need a resend.
3. **Treat 4 and 5 as ambiguous** (menu overlay, exit dialog, sleep). Dedupe over 600 ms. Keep the exit-dialog flag. Never rebuild just because a 4 arrived unless the page was cleared (exit dialog) or the view is dirty.
4. **Gestures:**
   - Double tap goes home; double tap on home runs `shutDownPageContainer(1)`.
   - Tap hides or shows the display.
   - Swipe pages through cards.
   - Long press (9/10) is inert in Canvas, and any long-press state is reset on 5.
   - "Where am I" (peek) lives in the contextual menu.
   - Never bind tap-then-long-press.
   - Do not rely on any ring-only gesture.
5. **After a 5, do not treat the first tap as a hide toggle.** It may be the tap that woke the display. Show the current view instead.

### Unconfirmed

- Whether the Auto display off timeout (3-15 s or Never) applies inside plugins, and whether it is the same setting as the Dashboard's.
- Whether head-up or a tap wake while a plugin is open shows the plugin page or the Dashboard, and whether the waking tap is also delivered to the plugin.
- Whether text and image updates sent while the screen is off are shown on wake (Legato did not verify this either).
- Which events fire when Even AI, notifications, Teleprompt, Navigate or the Dashboard open over a plugin.
- Whether Even AI's press-and-hold (2.4.0+) takes the long press away from plugins.
- What "Gesture customization" (Long press, Knock, Single tap, Double tap) covers and allows.
- Which host versions do the headless WebView migration. `setBackgroundState` is not in SDK 0.0.16.
- Whether `createStartUpPageContainer` works again after a host cold-reloads the plugin.
- Whether the image-channel defect after the exit dialog still exists on current firmware.
