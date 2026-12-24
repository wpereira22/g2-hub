# Exposing the hub safely

The hub listens on `127.0.0.1:8799` and nothing else. The phone has to reach it, and cloud agents have to reach the
Canvas connector, so something must sit in front of it. The project was run behind Tailscale: `tailscale serve` for
the private tailnet and Tailscale Funnel for the two things that must be public. Any reverse proxy that sets
`X-Forwarded-For` works the same way; with another proxy, make sure it also strips client-supplied
`Tailscale-*` headers.

## What should be reachable from where

| Path | From | Guarded by |
|---|---|---|
| `/glasses?app=dashboard` (WebSocket) | internet, optional | an app token marked `"public": true`, sent in `Sec-WebSocket-Protocol`; lockouts |
| `/c/<secret>/mcp` (Canvas MCP) | internet | the secret path, rate limits |
| everything else (`/health`, `/show`, `/remote`, `/vitals`, `/tabs/*`, `/dash/pair/*`, other apps' sockets) | tailnet and loopback only | their own tokens |

## How the public gate works (`bridge/public-gate.mjs`, `bridge/server.mjs`)

- A request counts as public when it carries `Tailscale-Funnel-Request`, or its `X-Forwarded-For` address is outside
  the tailnet range and loopback.
- Public HTTP: only the Canvas path gets through. Everything else is a bare 404, so the hub does not reveal what exists.
- Public WebSocket: only the Dashboard. The token must be in the subprotocol header (`dash.v1, t.<token>`); a token
  in the URL is refused, because URLs end up in logs.
- Lockouts: 5 failed tries per address in 10 minutes locks that address for 30 minutes; 30 failed tries overall in
  10 minutes pauses public access for 10 minutes; at most 30 connects per address per minute. They live in memory, so a
  hub restart clears them.
- Log lines start with `public-gate:` and hold the address and the reason. Tokens are never logged.

## Pairing a phone (`POST /dash/pair/tailnet`, `POST /tabs/pair/tailnet`)

No token is built into the phone packages. On first run the app asks the hub for one over the tailnet.

- Never reachable from the internet (the gate answers 404).
- Only while a pairing window is open: a file `pair-window.json` holding `{"until": <epoch ms>}` in
  `~/.config/g2-dashboard/` (or `~/.config/g2-tabs/`). The first success closes it. To open it for ten minutes:
  `node -e 'require("fs").writeFileSync(process.env.HOME+"/.config/g2-dashboard/pair-window.json", JSON.stringify({until: Date.now()+600000}))'`
- The hub asks tailscaled (`tailscale whois`) who owns the calling address and requires the tailnet owner on an untagged
  device, matching `Tailscale-User-Login`. Requests with a web page `Origin` are refused, so a site open in a browser
  on the phone cannot take a token.
- The token goes to the phone once. The hub keeps only its sha256 in `app-tokens.json` (mode 600).
- Revoke a phone: delete its entry from `app-tokens.json`. No restart needed.

Known limit: any process on the hub machine can reach `127.0.0.1:8799` and forge those headers while a window is
open. Keep the window closed except while pairing.

## The Canvas connector URL is a secret

`node bridge/canvas/rotate.mjs` creates or rotates it and prints it. Anyone holding the URL can put text and pictures
in front of your eyes (they cannot read anything back except the choices you tapped on their own pushes). Rotate it
if it leaks.

## Turning it off

Remove the public route in your proxy (with Tailscale: `tailscale funnel --https=<port> --set-path /glasses off`), or
delete the `"public": true` token from `app-tokens.json`.
