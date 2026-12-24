# Running it

Run only on macOS (Apple silicon), Node 25, with Even's SDK 0.0.16. The automated tests also pass on Linux; nothing was tried on Windows.

## 1. Guitar Tabs in Even's simulator (no hub, sample data)

```sh
cd apps/guitar-tabs
npm install
npm run dev        # serves on 127.0.0.1:5199
npm run sim        # Even's simulator, in another terminal
```

The five bundled songs open and scroll with no hub and no network. Voice search needs the hub.

## 2. The hub

Needs Node 20 or later and `ffmpeg`. Voice features need a running whisper.cpp server. `canvas_image` and charts need `@napi-rs/canvas`, which `npm install` brings in.

```sh
cd bridge && npm install
cd canvas && npm install && cd ..
mkdir -p ~/.config && cp ../config/hub.env.example ~/.config/g2-hub.env && chmod 600 ~/.config/g2-hub.env
# edit it: BRIDGE_TOKEN is required, and the hub will not start with the example value
set -a; . ~/.config/g2-hub.env; set +a
node server.mjs                                       # listens on 127.0.0.1:8799
```

## 3. Canvas in the simulator, with sample data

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

## 4. On your own glasses

1. Put the hub behind a reverse proxy the phone can reach. [EXPOSING.md](EXPOSING.md) describes the Tailscale setup this was run with and what must not be public.
2. In each app you want, copy `.env.example` to `.env`, set your hub address, and put the same hosts in `app.json` under `permissions > network > whitelist`.
3. `npm run pack`, then upload the `.ehpk` with Even's CLI (`npx evenhub login`, `npx evenhub create ...`, promote it to beta, add yourself as a tester). `apps/guitar-tabs/README.md` has the commands.
4. Pair: open a pairing window on the hub (one command, in EXPOSING.md) and open the app with Tailscale on. Canvas uses the token baked in by `token.mjs` instead.

The bundle IDs in `app.json` are `com.example.*` placeholders; the originals were replaced. Use your own.

## Configuration

| What | Where |
|---|---|
| Hub tokens, port, whisper address, paths to tools | Environment: [config/hub.env.example](../config/hub.env.example) |
| Hub address in each phone app | `apps/*/.env` (see each `.env.example`) and `app.json` |
| Dashboard menu and follow-along switch | `~/.config/g2-dashboard/menu.json`: [config/menu.example.json](../config/menu.example.json). Read again within 5 seconds, no restart |
| Dashboard and Tabs app tokens | `~/.config/g2-dashboard/app-tokens.json`, `~/.config/g2-tabs/app-tokens.json` (hashes only, written by pairing) |
| Canvas connector secret and app tokens | `~/.config/g2-canvas/` (written by `rotate.mjs` and `token.mjs`) |
| Run screen and `/vitals` | Add `"run"` to `list` in `menu.json`; `"run": {"units": "km"}` for kilometres. [VITALS.md](VITALS.md) |
| Phones allowed to post a run | `~/.config/g2-dashboard/vitals-phones.json` (hashes only). Delete an entry to cut that phone off |
| Watchdog | `WD_HUB_LABEL` (your launchd label), `WD_HUB_URL`, `WD_FAILS`, `WD_BUSY_GRACE_MS`; run `node watchdog/watchdog.mjs` once a minute |
| Speech check (off by default) | Set `WD_WHISPER_LABEL` to the launchd label of your whisper.cpp server. Also `WD_WHISPER_URL`, `WD_WHISPER_FAILS` (3), `WD_WHISPER_BACKOFF_MS` (120000, doubles), `WD_WHISPER_MAX` (5) |

There are five kinds of token and they do not cross: `BRIDGE_TOKEN` (push to the built-in app, talk to the voice agent), `REMOTE_TOKEN` (only [POST /remote](REMOTE.md)), per-app tokens (one socket each), per-phone run tokens (only `/vitals`), and the Canvas connector secret (push cards only).
