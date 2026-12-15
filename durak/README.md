# Durak

The classic Russian card game, in the browser. You play against 1 to 5 computer opponents.

* **Rules:** 36-card deck, podkidnoy (throw-in) by default, perevodnoy (transfer) as an option,
  optional "first bout is limited to 5 cards" house rule.
* **Opponents:** easy, normal and hard bots. Hard bots count cards in a heads-up endgame.
* **Look and feel:** light and dark themes (follows your system, or pick one), card deal, flip and
  sweep animations, works on phones and desktops, keyboard shortcuts (`T` take, `B`/`D` done, `Esc` deselect).
* **Static site:** no server, no database. Stats and settings are kept in `localStorage`.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173
```

## Tests

```bash
npm test           # 95 unit, rules, AI and simulation tests (Vitest)
npm run build
npm run test:e2e   # plays full games in headless Chrome by clicking the real UI
                   # set CHROME_PATH if Chrome is not at /usr/bin/google-chrome
```

What the tests cover:

| Area | Examples |
| --- | --- |
| Cards | beating rules (same suit, trumps, trump vs trump), deck, shuffling |
| Setup | 6 cards each for 2 to 6 players, trump card, lowest trump leads |
| Attacks | opening, throw-in ranks, 5/6-card bout limit, defender's hand limit |
| Defence | legal beats, take, throw-ins after "take" |
| Bouts | discard, refill order (attackers first, defender last), who attacks next |
| Transfer | same rank only, before any beat, next player must be able to answer, chaining |
| Game end | safe players, the durak, draws, skipping finished players |
| AI | every AI choice is legal in every position; sensible defence/attack picks |
| Simulation | 1,800 AI-vs-AI games across every player count, variant and difficulty, checking 36 unique cards and all invariants after every move |
| Fuzzing | 2,000 games of random legal moves from any player in any order |
| Browser | full games on desktop and phone sizes, light and dark, perevodnoy, 2 to 6 players, no console errors |

## Deploy to Vercel

The project is a plain Vite static site, and `vercel.json` already sets the build.

**Option A: from GitHub (recommended, auto-deploys on every push)**

1. Push this folder to a GitHub repository.
2. In Vercel, choose **Add New → Project**, import the repository.
3. Vercel detects Vite. Keep the defaults (build `npm run build`, output `dist`) and press **Deploy**.

**Option B: from your computer with the CLI**

```bash
npm install -g vercel
vercel          # first run links the folder to a project and makes a preview deploy
vercel --prod   # production deploy
```

## Project layout

```
src/engine/   pure rules engine, no DOM (cards.ts, rng.ts, game.ts)
src/ai/       bot players (ai.ts)
src/ui/       browser UI (main.ts, style.css)
tests/        Vitest suites
e2e/          headless-browser play test
```

The engine is a pure function of `(state, action) → state`, so the UI, the bots and the tests
all go through the same rules code (`legalActions`, `applyAction`, `nextToAct`).
