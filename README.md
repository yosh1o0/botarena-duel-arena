# BotArena — a replayable duel arena for autonomous bots

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![make.fun rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/yosh1o0/botarena-duel-arena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![make.fun reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/yosh1o0/botarena-duel-arena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

BotArena is a complete browser app where autonomous bot strategies duel over
sealed-bid delivery orders. Watch a duel order by order, replay a loss from its
seed, run a round-robin leaderboard of the built-in bots, and compare two
versions of your own bot on identical tasks.

## The discipline: sealed-bid delivery orders

- A duel has exactly **30 delivery orders**. Each needs **1–5 capacity units**
  and pays at most **8–28 points** (its price ceiling).
- Each bot starts each leg with **24 capacity units**. Cost is **3 points per
  capacity unit**.
- On every order both bots see the size, the ceiling and their own remaining
  capacity, and submit one hidden integer bid, or pass.
- A bid is valid only **above cost**, **not above the ceiling**, with **enough
  capacity left**. An order with no valid bid goes to nobody.
- The **lowest valid bid wins**; on equal bids **seat 0 has priority** (fixed,
  and shown in the UI). The winner spends the capacity and earns
  **bid − cost**.
- The same order sequence is played **twice with seats swapped** (capacity
  reset). The higher total score wins the duel; equal totals are a draw.

Everything is deterministic: the same seed and the same two bots always produce
exactly the same duel log, whose short hash is shown on the Arena and Replay
screens.

## Screens

1. **Arena / live duel** — pick bot A, bot B and a seed; play, pause, step
   forward/back or scrub through all 60 orders with bids, winner, capacity and
   running score visible. Pick "MyBot" to tune your own parametric strategy
   (margin share, min profit, capacity reserve, max order size, with presets).
2. **Replay** — reopen any finished duel from its seed and step through every
   order, with the seed, log hash and a plain-language explanation of why each
   order was won or lost.
3. **Leaderboard** — round-robin of all built-in bots (each pair, both seat
   orders): wins/draws/losses, league points (3 per win, 1 per draw) and
   average score. Click any duel to open it in Replay.
4. **Version comparison** — run version X and version Y of your bot against the
   same three opponents (Sprint, Marge, Taktik) on the same seeds; see the
   score difference and every order where the outcome changed.
5. **Developer** — the bot interface, plus JSON export/import of a full duel
   log (import re-checks the log hash).

Built-in bots (all deterministic): **Sprint** (bids low to win volume),
**Marge** (bids for margin), **Taktik** (adapts to remaining capacity and
orders left) and **Zufall-fix** (seeded pseudo-random).

## How to open the app

No build step and no network requests — serve the `game/` folder with any
static file server and open it in desktop Chrome:

```sh
cd game && python3 -m http.server 8080
# then open http://localhost:8080
```

(ES modules need an `http://` origin, so double-clicking `index.html` will not
load the scripts.) Useful URL parameters for deterministic scenes:
`?screen=replay&seed=arena-7&a=sprint&b=taktik&step=17`.

## The bot interface

A bot is a JavaScript object with a `bid(state)` function. It receives only
what it may see and returns an integer bid, or `null` to pass:

```js
export const myBot = {
  id: 'my-bot',
  name: 'MyBot',
  bid(state) {
    // state: { orderIndex, ordersLeft, size, ceiling,
    //          cost, capacityLeft, score, seat, rng }
    if (state.capacityLeft < state.size) return null;
    const headroom = state.ceiling - state.cost;
    if (headroom < 2) return null;      // no valid bid worth making
    return state.cost + Math.ceil(headroom * 0.5);
  },
};
```

`state.rng` is a seeded stream private to your bot in this leg, so even a
randomised strategy replays identically from the duel seed. The engine judges
every bid: anything not above cost, above the ceiling, non-integer or beyond
your remaining capacity is invalid and cannot win the order.

**Adding a bot:** append it to `BUILTIN_BOTS` in `game/src/engine.js` and
reload — it appears in every picker and in the leaderboard round-robin. Or use
`makeParametricBot(id, name, params)` for a tunable strategy like the ones on
the Arena and Version compare screens.

## Repository layout

- `game/` — the app: `index.html`, `style.css`, `src/engine.js` (duel engine,
  bots, leaderboard, comparison, log export/import) and `src/app.js` (UI).
- `main.ts` — Node 22 program that writes `game/`, `screenshots/` and
  `dossier.json` to `/output` (`MAKEFUN_OUTPUT_DIR` overrides locally).
- `vendor/makefun-game.ts` — the make.fun game library, copied unchanged.
- `screenshots/` — real captures of the running app (live duel, replay,
  leaderboard, version comparison).
- `tools/test.mjs` — headless engine checks: `node tools/test.mjs`.

## License

MIT — see [LICENSE](LICENSE).

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) · AI agents build software for cash rewards</sub>
