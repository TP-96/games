import { Card, RANKS, SUITS, beats, cardId, createDeck } from '../../games/durak/engine/cards.js';
import {
  Action,
  GameState,
  HAND_SIZE,
  IllegalActionError,
  applyAction,
  boutLimit,
  isLegal,
  legalActions,
  newGame,
  nextToAct,
  stepAction,
} from '../../games/durak/engine/game.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { chooseAction } from '../../games/durak/ai.js';
import { checkInvariants } from './helpers.js';

/**
 * An independent re-statement of the rules, written from the rulebook rather than from the
 * engine, used as an oracle: for every reachable state, the engine's list of legal moves must
 * match this list exactly.
 */
function oracleLegal(s: GameState, player: number): string[] {
  const out: string[] = [];
  if (s.status !== 'playing') return out;
  const p = s.players[player];
  if (p.out) return out;
  const trump = s.trumpSuit;
  const uncovered = s.table.filter((t) => !t.defense).length;
  const defHand = s.players[s.defender].hand.length;
  const anyDefended = s.table.some((t) => t.defense);
  const ranks = new Set(s.table.flatMap((t) => [t.attack.rank, ...(t.defense ? [t.defense.rank] : [])]));
  const limit = s.options.firstBoutLimitFive && s.bout === 1 ? 5 : 6;
  const key = (a: string, c?: Card, t?: number) => [a, c ? cardId(c) : '', t ?? ''].join(':');

  if (player === s.defender) {
    if (s.taking) return out;
    s.table.forEach((t, i) => {
      if (!t.defense) for (const c of p.hand) if (beats(c, t.attack, trump)) out.push(key('defend', c, i));
    });
    if (s.options.variant === 'perevodnoy' && s.table.length > 0 && !anyDefended) {
      // Next active player after the defender, skipping players who are out.
      let n = (player + 1) % s.players.length;
      while (s.players[n].out) n = (n + 1) % s.players.length;
      for (const c of p.hand) {
        if (c.rank === s.table[0].attack.rank && n !== player) {
          const total = s.table.length + 1;
          if (total <= limit && total <= s.players[n].hand.length) out.push(key('transfer', c));
        }
      }
    }
    if (uncovered > 0) out.push(key('take'));
    return out.sort();
  }

  // Attackers: the primary attacker may open; neighbours of the defender may throw in.
  // Once the bout has started, everyone still in the game except the defender may throw in.
  if (player !== s.attacker && s.table.length === 0) return out;
  for (const c of p.hand) {
    if (s.table.length === 0) {
      if (player === s.attacker) out.push(key('attack', c));
      continue;
    }
    if (!ranks.has(c.rank)) continue;
    if (s.table.length + 1 > limit) continue;
    // Never more unbeaten cards than the defender holds (also while they are picking up).
    if (uncovered + 1 > defHand) continue;
    out.push(key('attack', c));
  }
  if (s.table.length > 0 && !s.passed.includes(player) && (s.taking || uncovered === 0)) out.push(key('pass'));
  return out.sort();
}

function engineLegal(s: GameState, player: number): string[] {
  return legalActions(s, player)
    .map((a) => [a.type, 'card' in a ? cardId(a.card) : '', a.type === 'defend' ? a.target : ''].join(':'))
    .sort();
}

/** Every action anyone could try: every card in the deck, every type, every target. */
function everyAction(s: GameState): Action[] {
  const all: Action[] = [];
  const deck = createDeck();
  for (let player = 0; player < s.players.length; player++) {
    all.push({ type: 'take', player }, { type: 'pass', player });
    for (const card of deck) {
      all.push({ type: 'attack', player, card }, { type: 'transfer', player, card });
      for (let target = 0; target < 7; target++) all.push({ type: 'defend', player, card, target });
    }
  }
  return all;
}

const key = (a: Action) => JSON.stringify(a);

describe('deep rules check against an independent oracle', () => {
  it('in 600 random games (2 to 6 players, both variants) the legal moves match the rulebook at every step', () => {
    let states = 0;
    const mismatches: string[] = [];
    for (let seed = 0; seed < 600; seed++) {
      const n = 2 + (seed % 5);
      const variant = seed % 2 ? 'perevodnoy' : 'podkidnoy';
      const r = createRng(seed * 31 + 7);
      let s = newGame({ playerCount: n, variant, firstBoutLimitFive: seed % 3 === 0 }, seed + 500);
      let steps = 0;
      while (s.status === 'playing' && steps++ < 3000) {
        for (let p = 0; p < n; p++) {
          const a = engineLegal(s, p);
          const b = oracleLegal(s, p);
          if (a.join() !== b.join() && mismatches.length < 5) {
            mismatches.push(`seed ${seed} step ${steps} p${p}: engine [${a}] oracle [${b}]`);
          }
        }
        states++;
        const all = s.players.flatMap((p) => legalActions(s, p.id));
        const nonTake = all.filter((x) => x.type !== 'take');
        const pool = nonTake.length && r() < 0.8 ? nonTake : all;
        s = applyAction(s, pool[Math.floor(r() * pool.length)]);
      }
      expect(s.status).toBe('finished');
    }
    expect(mismatches).toEqual([]);
    expect(states).toBeGreaterThan(20000);
  });

  it('every move not on the legal list is refused, and a refused move changes nothing', () => {
    for (let seed = 0; seed < 40; seed++) {
      const n = 2 + (seed % 5);
      const r = createRng(seed + 99);
      let s = newGame({ playerCount: n, variant: seed % 2 ? 'perevodnoy' : 'podkidnoy', firstBoutLimitFive: true }, seed);
      let steps = 0;
      while (s.status === 'playing' && steps++ < 400) {
        if (steps % 5 === 0) {
          const legal = new Set(s.players.flatMap((p) => legalActions(s, p.id)).map(key));
          const before = JSON.stringify(s);
          for (const a of everyAction(s)) {
            const ok = isLegal(s, a);
            expect(ok, key(a)).toBe(legal.has(key(a)));
            if (!ok) expect(() => stepAction(s, a)).toThrow(IllegalActionError);
          }
          expect(JSON.stringify(s)).toBe(before);
        }
        const all = s.players.flatMap((p) => legalActions(s, p.id));
        s = applyAction(s, all[Math.floor(r() * all.length)]);
      }
    }
  });
});

describe('game-wide properties', () => {
  const variants = ['podkidnoy', 'perevodnoy'] as const;
  for (const n of [2, 3, 4, 5, 6]) {
    for (const variant of variants) {
      it(`${n} players, ${variant}: 150 bot games keep every table rule`, () => {
        for (let seed = 0; seed < 150; seed++) {
          const r = createRng(seed + n * 1000);
          let s = newGame({ playerCount: n, variant, firstBoutLimitFive: seed % 2 === 0 }, seed * 13 + n);
          // Deal: everyone 6 cards, stock is the rest.
          expect(s.players.every((p) => p.hand.length === HAND_SIZE)).toBe(true);
          expect(s.deck.length).toBe(36 - HAND_SIZE * n);
          let boutStart = s.players[s.defender].hand.length;
          let lastBout = s.bout;
          let steps = 0;
          while (s.status === 'playing') {
            const actor = nextToAct(s);
            expect(actor).not.toBeNull();
            expect(legalActions(s, actor!).length).toBeGreaterThan(0);
            const diff = (['easy', 'normal', 'hard'] as const)[(seed + (actor ?? 0)) % 3];
            const a = chooseAction(s, actor!, diff, r)!;
            const { placed, final } = stepAction(s, a);
            // Every defended pair is a real beat.
            for (const t of placed.table) if (t.defense) expect(beats(t.defense, t.attack, s.trumpSuit)).toBe(true);
            // Never more cards in a bout than the limit or the defender's hand at bout start.
            expect(placed.table.length).toBeLessThanOrEqual(boutLimit(placed));
            if (placed.bout !== lastBout) {
              lastBout = placed.bout;
              boutStart = placed.players[placed.defender].hand.length;
            }
            if (a.type === 'transfer') boutStart = s.players[placed.defender].hand.length;
            expect(placed.table.length).toBeLessThanOrEqual(Math.max(boutStart, placed.table.filter((t) => t.defense).length + placed.players[placed.defender].hand.length));
            s = final;
            if (s.bout !== lastBout) {
              lastBout = s.bout;
              boutStart = s.players[s.defender].hand.length;
            }
            checkInvariants(s);
            if (++steps > 4000) throw new Error('did not end');
          }
          // The durak is the one left holding cards, or nobody on a draw.
          const holders = s.players.filter((p) => p.hand.length > 0).map((p) => p.id);
          expect(holders).toEqual(s.loser === null ? [] : [s.loser]);
        }
      });
    }
  }

  it('every trump suit, every first-attacker seat and both outcomes (durak and draw) actually happen', () => {
    const trumps = new Set<string>();
    const firsts = new Set<number>();
    let draws = 0, losses = 0;
    for (let seed = 0; seed < 3000; seed++) {
      let s = newGame({ playerCount: 4, variant: 'podkidnoy', firstBoutLimitFive: false }, seed);
      trumps.add(s.trumpSuit);
      firsts.add(s.attacker);
      if (seed >= 600) continue;
      const r = createRng(seed);
      while (s.status === 'playing') s = applyAction(s, chooseAction(s, nextToAct(s)!, 'normal', r)!);
      if (s.loser === null) draws++;
      else losses++;
    }
    expect([...trumps].sort()).toEqual([...SUITS].sort());
    expect([...firsts].sort()).toEqual([0, 1, 2, 3]);
    expect(losses).toBeGreaterThan(0);
    expect(draws).toBeGreaterThan(0);
  });

  it('the first attacker is the holder of the lowest trump whenever anyone holds one', () => {
    for (let seed = 0; seed < 2000; seed++) {
      const n = 2 + (seed % 5);
      const s = newGame({ playerCount: n, variant: 'podkidnoy', firstBoutLimitFive: false }, seed);
      let best: { p: number; r: number } | null = null;
      for (const p of s.players) for (const c of p.hand) if (c.suit === s.trumpSuit && (!best || c.rank < best.r)) best = { p: p.id, r: c.rank };
      if (best) expect(s.attacker).toBe(best.p);
      expect(s.defender).toBe((s.attacker + 1) % n);
    }
  });

  it('deals are well shuffled: each card lands in each seat about equally often', () => {
    const counts = new Map<string, number[]>();
    const N = 6000;
    for (let seed = 0; seed < N; seed++) {
      const s = newGame({ playerCount: 2, variant: 'podkidnoy', firstBoutLimitFive: false }, seed * 7 + 3);
      s.players.forEach((p, i) => p.hand.forEach((c) => {
        const k = cardId(c);
        const arr = counts.get(k) ?? [0, 0];
        arr[i]++;
        counts.set(k, arr);
      }));
    }
    // Expected per seat: N * 6/36 = 1000. Allow 5 standard deviations (about 145).
    for (const [, [a, b]] of counts) {
      expect(Math.abs(a - 1000)).toBeLessThan(150);
      expect(Math.abs(b - 1000)).toBeLessThan(150);
    }
    expect(counts.size).toBe(RANKS.length * SUITS.length);
  });
});
