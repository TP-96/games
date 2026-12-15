# Parlour

Card games with friends in the browser. Make a room, share the 5-character code (or link), and play
live. No accounts. Computer players fill empty seats, and anyone who drops out is covered by a bot
until they come back. The first game is **Durak**; the room system is shared, so more games plug in.

* **Multiplayer:** rooms with join codes, any number of rooms at once, 2 to 6 players, spectators,
  turn timer, reconnect after a reload or network drop, rematches, per-room scoreboard.
* **Solo:** play the computer entirely in the browser (no server needed).
* **Fair:** the server is authoritative and only ever sends each player their own cards.
* **Looks:** modern card faces (big corner ranks, light or dark faces, optional four-colour suits),
  six tables and six card backs that each player picks for themselves, light and dark themes, mobile first.

## How it runs on Vercel

```
browser ── static site (Vite build, served by Vercel)
   │
   └─ WebSocket /api/server ── Vercel Function (Node, Fluid compute)
                                  │
                                  └─ Redis: room state (compare-and-set) + pub/sub between instances
```

Vercel Functions accept WebSockets (public beta). A room can have players connected to different
function instances, so rooms are stored in Redis and every change is announced over Redis pub/sub.
Connections are recycled at the function's maximum duration (5 minutes); the client reconnects
by itself and resumes exactly where it was.

## Deploy

1. **Import the repo** in Vercel: *Add New → Project → TP-96/games*. Leave Root Directory empty
   (the site is at the repo root). Vercel reads `vercel.json`.
2. **Add Redis:** in the project, open *Storage* (or the *Marketplace*), add a Redis database
   (Upstash Redis or Redis Cloud both have free plans) and connect it to the project. This sets
   `REDIS_URL` (or `KV_URL`), which the server picks up automatically.
3. **Check Fluid compute is on** (*Settings → Functions*). It is the default for new projects.
4. **Deploy.** Open the site, create a room, and send the link to a friend.

Without Redis the server falls back to memory. That works for a quick try, but players who land on
different function instances won't see each other, so add Redis for real use.

## Develop

```bash
npm install
npm run dev        # site on http://localhost:5173, game server on :8787 (in memory)
REDIS_URL=redis://localhost:6379 npm run dev   # same, with Redis
```

## Tests

```bash
npm test           # 117 tests: rules, AI, rooms, server, real Redis (if redis-server is installed)
npm run build
npm run test:e2e   # real browsers: friends join by code, reload mid-game, spectator, rematch, solo
                   # CHROME_PATH=/path/to/chrome if Chrome isn't at /usr/bin/google-chrome
npm run test:e2e:full  # longer: six friends, lost signal, closed tab, host hand-over, every table style (about 4 min)
                   # E2E_REDIS_URL=redis://... to run the server on Redis
```

## Layout

```
games/durak/engine   Durak rules (pure, deterministic)
games/durak/ai.ts    computer players
games/durak/module.ts   adapter the room server uses (rules, views that hide cards, bots)
games/durak/ui       table renderer and card faces
platform/            shared room system: codes, lobby, seats, turn timer, hub, protocol
server/              Node WebSocket server and Redis store
api/server.ts        the Vercel Function
web/                 site: home, game pages, lobby, room page, catalog of games
tests/, e2e/         unit, integration and browser tests
```

## Adding a game

1. Write the rules as a pure module implementing `GameModule` (`platform/types.ts`): `newGame`,
   `step`, `isLegal`, `nextActor`, `isOver`, `losers`, `botAction` and `view(state, seat)`, which
   must hide anything that seat isn't allowed to see. Replaying `seed + actions` must give the same
   state.
2. Register it in `platform/registry.ts`.
3. Add a front end entry to `web/catalog.ts`: title, art, lobby settings, rules, and a `createTable`
   that renders views and sends actions.

Rooms, codes, invites, bots for empty seats, timers, reconnects and spectators then work for it.
