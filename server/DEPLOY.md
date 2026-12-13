# Sea Snake LIVE — Deploy Guide

The multiplayer stack is **built and locally verified but NOT deployed**.
Everything below is the exact remaining work. Nothing here has been run
against a real Cloudflare account yet.

## What exists

| Piece | File |
|---|---|
| Worker + Durable Object shell | `server/src/index.js` |
| Arena room logic (transport-agnostic) | `server/src/arena.js` |
| Wrangler config (DO binding + SQLite migration) | `server/wrangler.toml` |
| Server logic tests (37 assertions) | `server/test/harness.mjs` |
| Client↔server end-to-end tests (29 assertions) | `server/test/client-smoke.mjs` |
| Game client with LIVE/SOLO modes | `../index.html` (repo root) |

Run the tests any time with plain Node (no wrangler needed):

```bash
cd server
node test/harness.mjs        # room logic: joins, relay, eats, bots, abuse guards
node test/client-smoke.mjs   # real client vs real Arena through a fake socket
```

## What the deploy needs (account info)

1. **A Cloudflare account** — the same one that hosts the studio's
   existing stats Worker (`sensicode99-stats`). Free plan is fine:
   the room is one SQLite-backed Durable Object.
2. **The account's `workers.dev` subdomain** — after deploy, the Worker
   URL will be `https://sea-snake-live.<subdomain>.workers.dev`.
   Find the subdomain in the Cloudflare dashboard → Workers & Pages →
   right-hand column ("Your subdomain").
3. **Wrangler authenticated as that account** — either `wrangler login`
   (browser OAuth on Rich's PC) or a `CLOUDFLARE_API_TOKEN` +
   `CLOUDFLARE_ACCOUNT_ID` pair. Do not paste tokens into chat or
   commit them anywhere.

## Deploy steps

```bash
# 1. Install wrangler (one time, on the machine doing the deploy)
npm install -g wrangler        # or: npx wrangler@latest ...

# 2. Authenticate
wrangler login                 # opens the Cloudflare OAuth page

# 3. Deploy the room
cd sea-snake/server
wrangler deploy
# → outputs https://sea-snake-live.<subdomain>.workers.dev

# 4. Smoke-test the deployment
curl https://sea-snake-live.<subdomain>.workers.dev/health
# → {"ok":true,"room":"reef-1","players":8,"humans":0,"orbs":320}
#   (players: 8 = the bot-filled arena, awake on first touch;
#    orbs count varies as bots snack.)
```

## Point the game at the room

In `sea-snake/index.html`, near the top of the multiplayer section:

```js
var MP_SERVER = 'wss://sea-snake-live.YOUR-ACCOUNT.workers.dev/ws';
```

Replace `YOUR-ACCOUNT` with the real workers.dev subdomain so it reads
`wss://sea-snake-live.<subdomain>.workers.dev/ws`, then publish the
game the usual studio way (hub + its own repo). Until this line points
at a real deployment, the client detects the placeholder and simply
stays in SOLO mode — the game is fully playable either way.

**Testing before publishing:** any copy of the game can be pointed at
any room with a URL parameter, no file edit needed:

```
index.html?server=wss://sea-snake-live.<subdomain>.workers.dev/ws
```

(or `localStorage.sea_snake_server` — the `?server=` parameter wins.)

## Verify it's really live

1. Open the game URL with the `?server=` parameter (or after the
   `MP_SERVER` edit). The menu status line should read
   **🟢 Live reef ready** and, once you dive in, the HUD pill reads
   **🟢 LIVE — 8 snakes in the reef**.
2. Open the game in a second browser/tab. Each tab should see the
   other as a named snake (name = your claimed `sensicode99_username`,
   or `Guest-####`).
3. Kill a snake in one tab — the burst orbs appear in both.

## Notes / limits of v1

- **One room.** Everyone shares `reef-1`. That's by design for launch;
  sharding is `idFromName('reef-' + n)` when traffic ever demands it.
- **Clients are authoritative** over their own snakes, with server-side
  sanity clamps (max swim speed, max growth rate, eat proximity,
  60 msgs/sec/client, 64 KB max message). Fine for a friendly arena;
  it is not an anti-cheat fortress.
- **The room forgets.** Arena state is in-memory in the Durable
  Object; a room restart just re-seeds bots and plankton. Scores and
  leaderboards still live in the existing stats tracker, untouched.
- **Costs:** a 10 Hz tick runs only while at least one socket is
  connected. On the free plan this is comfortably inside the included
  Durable Object allowances at studio scale.
- **Rollback:** `wrangler rollback` (or delete the Worker in the
  dashboard). The game instantly falls back to SOLO mode for everyone —
  no player-facing breakage.
