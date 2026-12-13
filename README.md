![Sea Snake](assets/banner.svg)

**▶ [Play free](https://games.sensicode99.com/sea-snake/)** · 📱 Mobile ready · [MIT License](LICENSE) · [All SensiCode99 games](https://games.sensicode99.com)

# 🐍 Sea Snake

**Grow long. Rule the reef.**

An original deep-sea arena game in a single HTML file — vanilla JavaScript +
canvas, zero dependencies, zero external assets. Pilot a glowing sea snake
through a reef full of rival snakes: eat plankton, grow enormous, and
coil-trap your rivals into your body. No downloads, no sign-ups: just open
`index.html` in a browser and swim.

Play it live (with its sister games) at
**[games.sensicode99.com](https://games.sensicode99.com)**

## How to play

- 🌀 **Steer** your snake through the arena. The camera follows you; the
  minimap (bottom right) shows the whole reef.
- 🫧 Eat **glowing plankton** to grow longer and raise your score
  (score = length + plankton eaten).
- ⚡ **Boost** for a burst of speed — it slowly burns length, and sheds
  little orbs behind you, so boost with intent.
- 💀 If your **head** touches another snake's body — or the reef wall —
  your run ends and you burst into a feast of orbs.
- 🪤 The trick is the trap: cut rivals off and let *their* heads find
  *your* body, then harvest everything they drop.
- 🤖 Rival snakes are AI — they eat, grow, boost, fight each other, and
  come back for more. The arena leaders board (top right) tracks who's
  biggest right now.
- 🌑 **Three zones, one reef.** Growth drags you deeper — the whole arena
  transforms around you:
  - **Zone 1 · The Shallows** (start) — sunlit water, base speed, 7 rivals.
  - **Zone 2 · The Open Deep** (score 150) — deeper blue, everything swims
    ~15% faster, 9 rivals, and they hunt harder.
  - **Zone 3 · The Abyss** (score 400) — near-black water with ember-red
    reef accents, ~30% faster, 11 rivals at their most aggressive.
  Your current zone rides in the HUD; a banner announces each descent.
  Steering is tuned tight — a sharp, narrow turn radius that still holds
  steady at full boost.

## Multiplayer — the Live Reef 🟢

Sea Snake has a **live multiplayer arena** (the studio's first): one
shared reef where real players and bot snakes swim together.

- **How it works:** a Cloudflare Worker + Durable Object runs the room
  (`server/` in this repo). Your browser streams your snake's state to
  the room ~12 times a second; the room sanity-checks it, relays it to
  everyone else, and owns the shared plankton field — so every player
  sees (and fights over) the same food. Fallen snakes burst into orbs
  for the whole room.
- **Bots fill the room:** the arena targets 8 snakes. Bots hold the
  seats when it's quiet, retire (in a burst of free orbs) as humans
  join, and backfill a few seconds after someone leaves — the reef is
  never empty.
- **LIVE vs SOLO:** if the room is reachable you play **LIVE** (the HUD
  shows 🟢 LIVE and the snake count); if not — offline, server down,
  or not deployed yet — the game quietly runs the original solo bot
  game instead. If the connection drops mid-run, local bots swim in
  and your run continues. No accounts: your leaderboard name is your
  snake's name (or `Guest-####`).
- **Zones stay personal:** your Shallows → Open Deep → Abyss ladder is
  driven by your own score in both modes.
- **Deploying it:** the stack ships deployment-ready but is not
  deployed out of the box — see **[server/DEPLOY.md](server/DEPLOY.md)**
  for the exact steps. Developers can point any copy of the game at a
  test room with `?server=wss://…/ws` in the URL.

## Controls

| Action | Desktop | Mobile |
|---|---|---|
| Steer | Mouse, WASD, or arrow keys | Drag on the screen |
| Boost | Hold SPACE / SHIFT, or hold mouse button | Hold the BOOST button |
| Start / restart | Enter, or click the button | Tap the button |
| Pause | P | Pause button |
| Mute | M | 🔊 button |

## Tech

- One self-contained `index.html` (~58 KB). Canvas rendering with a
  camera that eases out as you grow, seeded reef decor, light rays,
  bubbles, and a live minimap. Zone changes ease the whole color palette
  from one depth to the next — no loading, no separate maps.
- Sound is 100% synthesized WebAudio — a soft underwater pad and gentle
  bubble blips. No audio files, nothing bass-heavy.
- Snakes (player and AI alike) are one class with swappable "brains" —
  human input or AI steering — and simulation/render are separate passes.
  That structure is what the live multiplayer (above) is built on:
  remote players arrive as state streams and render through the exact
  same snake-drawing code as local bots. The server core is
  transport-agnostic and fully testable in plain Node
  (`server/test/` — 66 assertions, no wrangler needed).
- Plays and times are counted anonymously — no accounts, no tracking.
  Leaderboard names are typed in by the players themselves.
- Works on desktop and mobile (touch steer + boost button, responsive
  full-screen canvas), and fully offline from `file://` — the stats
  tracker is fire-and-forget and never blocks the game.

## License

MIT — see [LICENSE](LICENSE). Fork it, remix it, grow a longer snake.
Built something better with your AI? Open a pull request.
