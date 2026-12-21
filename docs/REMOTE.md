# POST /remote

A small remote control for whatever is on the glasses (a watch app, a script, a foot switch). Tailnet and loopback
only: the public gate answers 404 to anything that came from the internet. Code: `bridge/remote-route.mjs`.

```
POST /remote
Authorization: Bearer <REMOTE_TOKEN or BRIDGE_TOKEN>
Content-Type: application/json

{"action":"tap"}
```

Actions: `tap`, `double_tap`, `swipe_up`, `swipe_down`, `talk_start`, `talk_stop`, `talk_toggle` (older names
`scroll_up`, `scroll_down` and `clear` still work). The token goes in the header only. Bodies up to 4 KB, 5 requests a
second for all callers together.

| Status | Meaning |
|---|---|
| 200 | Done: `{"ok":true,"app":"claude","glasses":1,"talking":false,"busy":false}` |
| 400 | Unknown action or broken JSON |
| 401 | Wrong or missing token |
| 409 | `not_connected` (no glasses), or `unsupported` (the built-in app has no double tap) |
| 429 | Rate limited |

In this repository the route drives the hub's built-in voice app. The route asks the Dashboard first when it offers a
`remote()` function; the reduced Dashboard module published here does not have one, so Dashboard screens cannot be
driven this way yet.
