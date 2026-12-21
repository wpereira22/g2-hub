# Dashboard (phone package)

The one app on the glasses. It is a thin client: it connects to the hub's `/glasses?app=dashboard` WebSocket, draws
the `dash_view` frames it is sent (text containers, a firmware list, image tiles), and sends back gestures, menu picks
and microphone audio. Every screen is drawn by `bridge/dashboard/index.mjs` on the hub.

This is a reduced copy of the app the project runs: the parts that drew screens on the phone itself were removed.
It type-checks (`tsc --noEmit`) but this reduced copy has not been packed or run on glasses or in the simulator.

```sh
cp .env.example .env      # set your hub addresses; list the same hosts in app.json
npm install
npm run dev               # serve on 127.0.0.1:5203
npm run sim               # Even's simulator pointed at it
npm run pack              # type-check, build, write dashboard.ehpk
```

In the dev server only, `?bridge=<hub url>&token=<app token>` skips pairing.
