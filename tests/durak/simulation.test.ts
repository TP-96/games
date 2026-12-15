import { Difficulty, chooseAction } from '../../games/durak/ai.js';
import { GameState, applyAction, legalActions, newGame, nextToAct, stepAction } from '../../games/durak/engine/game.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { checkInvariants } from './helpers.js';

function checkFinished(s: GameState) {
  expect(s.status).toBe('finished');
  const n = s.players.length;
  const holders = s.players.filter((p) => p.hand.length > 0).map((p) => p.id);
  if (s.loser === null) {
    expect(holders).toEqual([]);
    expect(s.finishOrder).toHaveLength(n);
  } else {
    expect(holders).toEqual([s.loser]);
    expect(s.finishOrder).toHaveLength(n - 1);
    expect(s.finishOrder).not.toContain(s.loser);
  }
  expect(new Set(s.finishOrder).size).toBe(s.finishOrder.length);
  expect(s.deck).toHaveLength(0);
  expect(s.table).toHaveLength(0);
  for (const p of s.players) expect(legalActions(s, p.id)).toEqual([]);
}

describe('full simulated games, AI vs AI', () => {
  const configs: [number, 'podkidnoy' | 'perevodnoy', Difficulty][] = [];
  for (const n of [2, 3, 4, 5, 6]) for (const v of ['podkidnoy', 'perevodnoy'] as const) for (const d of ['easy', 'normal', 'hard'] as const) configs.push([n, v, d]);

  it.each(configs)('%i players, %s, %s: 60 games finish with valid state after every action', (n, variant, diff) => {
    const losers = new Map<string, number>();
    for (let seed = 1; seed <= 60; seed++) {
      const r = createRng(seed * 7919);
      let s = newGame({ playerCount: n, variant, firstBoutLimitFive: seed % 2 === 0 }, seed);
      checkInvariants(s);
      let steps = 0;
      while (s.status === 'playing') {
        const actor = nextToAct(s);
        expect(actor).not.toBeNull();
        const a = chooseAction(s, actor!, diff, r)!;
        const { placed, final } = stepAction(s, a);
        expect(placed.table.length).toBeGreaterThan(0);
        s = final;
        checkInvariants(s);
        if (++steps > 5000) throw new Error('game did not terminate');
      }
      checkFinished(s);
      const key = String(s.loser);
      losers.set(key, (losers.get(key) ?? 0) + 1);
    }
    // Nobody should be the durak every single time.
    expect(Math.max(...losers.values())).toBeLessThan(60);
  });
});

describe('fuzzing with random legal actions from any player, in any order', () => {
  it('2000 chaotic games never break an invariant and always end', () => {
    let finished = 0;
    for (let seed = 0; seed < 2000; seed++) {
      const r = createRng(seed + 1_000_000);
      let s = newGame({ playerCount: 2 + (seed % 5), variant: seed % 3 === 0 ? 'perevodnoy' : 'podkidnoy', firstBoutLimitFive: seed % 2 === 0 }, seed);
      let steps = 0;
      while (s.status === 'playing' && steps < 20000) {
        const all = s.players.flatMap((p) => legalActions(s, p.id));
        expect(all.length).toBeGreaterThan(0); // never stuck
        // Bias against "take" so games progress, but still exercise it.
        const nonTake = all.filter((a) => a.type !== 'take');
        const pool = nonTake.length && r() < 0.85 ? nonTake : all;
        s = applyAction(s, pool[Math.floor(r() * pool.length)]);
        checkInvariants(s);
        steps++;
      }
      if (s.status === 'finished') { finished++; checkFinished(s); }
    }
    expect(finished).toBe(2000);
  });
});

describe('fairness sanity check', () => {
  it('hard AI beats easy AI more often than not over 600 heads-up games', () => {
    let hardLost = 0, easyLost = 0;
    for (let seed = 0; seed < 600; seed++) {
      const r = createRng(seed + 42);
      let s = newGame({ playerCount: 2, variant: 'podkidnoy', firstBoutLimitFive: true }, seed);
      const hardSeat = seed % 2;
      while (s.status === 'playing') {
        const a = nextToAct(s)!;
        s = applyAction(s, chooseAction(s, a, a === hardSeat ? 'hard' : 'easy', r)!);
      }
      if (s.loser === hardSeat) hardLost++;
      else if (s.loser !== null) easyLost++;
    }
    expect(easyLost).toBeGreaterThan(hardLost);
  });
});
