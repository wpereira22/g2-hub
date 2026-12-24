# A phone's run on the glasses: `/vitals`

The hub half is in `bridge/vitals.mjs` and the Run screen in `bridge/dashboard/index.mjs`. The phone half is not in this
repository: this page is what it has to do. Off unless `menu.json` lists `"run"`; without it every address here is a 404.
Tailnet and loopback only. The public gate answers 404 to the internet.

## 1. Connect a phone, once

```mermaid
sequenceDiagram
  participant P as Phone app
  participant H as Hub
  participant G as Glasses
  P->>H: POST /vitals/pair {device}
  H->>G: "Allow this phone?" and a code
  H-->>P: id, secret, the same code
  Note over P: shows the code
  G->>H: tap (yes) or double tap (no)
  loop every 2 s, up to 2 min
    P->>H: POST /vitals/pair/check {id, secret}
  end
  H-->>P: allowed, token (once)
```

- `POST /vitals/pair` with `{"device": "My iPhone"}` answers `{ok, id, secret, code, expires_s, check_every_s}`.
  409 `no_glasses`: ask the person to open Dashboard. 409 `busy`: another phone is being asked about. 429: five tries in ten minutes.
- `POST /vitals/pair/check` with `{id, secret}` answers `{ok, state}`: `waiting`, `allowed` (with `token`), `refused` or
  `expired`. An answer is given once; after that it is a 404.
- Keep the token in the Keychain. It works for `/vitals` and nothing else.
- On the glasses a tap in the first second is ignored, because it was meant for the screen that was there before.
- The hub keeps a hash per phone in `~/.config/g2-dashboard/vitals-phones.json`, five phones at most. Delete an entry and
  that phone is cut off at once.

## 2. Post the run

`POST /vitals`, `Authorization: Bearer <token>`, every 10 seconds while a run is going, at once when the state changes,
and once with `ended` at the end. Everything but `state` may be left out or `null`.

```json
{
  "state": "running",
  "run": "any id that is new for each run",
  "elapsed_s": 950,
  "distance_m": 2930,
  "pace_s_per_km": 324,
  "steps_per_min": 164,
  "hr_bpm": 142,
  "hr_age_s": 2,
  "watch": "ok"
}
```

| Field | Meaning |
|---|---|
| `state` | `running`, `paused`, `ended` or `idle` |
| `hr_bpm`, `hr_age_s` | The last heart rate and how many seconds ago it was measured. An age, not a time, so the two clocks need not agree |
| `watch` | `ok`, `none` (no watch, or not worn), `not_allowed` (no Health permission), `unknown` |

The answer is `{ok, showing, next_s}`. `showing` says whether the Run screen is up; `next_s` is when to post again.
401 means the phone was removed: forget the token and connect again. If a post fails, drop it and send the next one. Do not queue.

`GET /vitals` with the same token returns what the hub has from this phone, heart rate state included. A phone cannot see
another phone's run.

## 3. What the glasses show

| Heart rate | On the line |
|---|---|
| 30 seconds old or less | `142` |
| up to 5 minutes | `142  (2 min ago)` |
| older, or none this run | `--  No Watch`, `--  Allow Health on the Watch`, or `--  No reading` |

- HEART, PACE, MILES, TIME and STEPS keep their places for the whole run. A missing value is a dash.
- One post without a heart rate does not blank the line: the last good reading of the same run stays, with its age.
- No post for 35 seconds: "Phone last heard 40 s ago", and the clock stops. After 10 minutes the run leaves the screen.
- No run: "Start a run on your phone", with the last run's distance and time.

## Privacy

Run state is kept in memory only. It is not written to disk, heart rates are not logged, and a hub restart forgets it.

## Not done

No phone app has used this. Not run on glasses. The screen is not opened by itself when a run starts.
