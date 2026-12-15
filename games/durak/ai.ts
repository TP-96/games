import { Card, Suit, beats, cardId, createDeck, sameCard } from './engine/cards.js';
import { Action, GameState, legalActions, uncoveredCount } from './engine/game.js';
import { Rng } from './engine/rng.js';

export type Difficulty = 'easy' | 'normal' | 'hard';

/** Rough card strength: trumps are worth more than any plain card. */
export function cardValue(c: Card, trump: Suit): number {
  return c.rank + (c.suit === trump ? 20 : 0);
}

function cheapest(cards: Card[], trump: Suit): Card {
  return cards.reduce((a, b) => (cardValue(b, trump) < cardValue(a, trump) ? b : a));
}

/**
 * Cards this player has not seen: everything not in their hand, the discard pile, on the table,
 * or the face-up trump still in the stock. In the endgame this is exactly what the opponents hold.
 */
export function unseenCards(state: GameState, player: number): Card[] {
  const seen = new Set<string>([
    ...state.players[player].hand.map(cardId),
    ...state.discard.map(cardId),
    ...state.table.flatMap((t) => (t.defense ? [t.attack, t.defense] : [t.attack])).map(cardId),
  ]);
  if (state.deck.length > 0) seen.add(cardId(state.trumpCard));
  return createDeck().filter((c) => !seen.has(cardId(c)));
}

/** Can no unseen card beat `c`? (In the endgame this means the defender certainly can't.) */
function unbeatable(c: Card, unseen: Card[], trump: Suit): boolean {
  return !unseen.some((u) => beats(u, c, trump));
}

/**
 * Greedy plan for beating every uncovered card: handle the strongest attacks first, each with
 * the cheapest card that still beats it. Returns null if the hand cannot cover everything.
 */
export function planDefense(state: GameState, hand: Card[]): { target: number; card: Card }[] | null {
  const trump = state.trumpSuit;
  const targets = state.table
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !p.defense)
    .sort((a, b) => cardValue(b.p.attack, trump) - cardValue(a.p.attack, trump));
  const pool = [...hand];
  const plan: { target: number; card: Card }[] = [];
  for (const { p, i } of targets) {
    const options = pool.filter((c) => beats(c, p.attack, trump));
    if (options.length === 0) return null;
    const pick = cheapest(options, trump);
    pool.splice(pool.findIndex((c) => sameCard(c, pick)), 1);
    plan.push({ target: i, card: pick });
  }
  return plan;
}

/**
 * Choose an action for `player`. Always returns one of legalActions(state, player),
 * or null if the player has nothing legal to do.
 */
export function chooseAction(state: GameState, player: number, difficulty: Difficulty, rng: Rng): Action | null {
  const legal = legalActions(state, player);
  if (legal.length === 0) return null;
  if (difficulty === 'easy' && rng() < 0.5) return randomSensible(legal, rng);
  return player === state.defender ? chooseDefense(state, player, legal, difficulty) : chooseAttack(state, player, legal, difficulty);
}

function randomSensible(legal: Action[], rng: Rng): Action {
  // Prefer not to give up cards for no reason: take/pass are slightly less likely.
  const plays = legal.filter((a) => a.type !== 'take' && a.type !== 'pass');
  const pool = plays.length > 0 && rng() < 0.8 ? plays : legal;
  return pool[Math.floor(rng() * pool.length)];
}

function chooseDefense(state: GameState, player: number, legal: Action[], difficulty: Difficulty): Action {
  const trump = state.trumpSuit;
  const hand = state.players[player].hand;
  const take = legal.find((a) => a.type === 'take');

  // Perevodnoy: pass the attack on with a cheap card if possible.
  const transfers = legal.filter((a): a is Extract<Action, { type: 'transfer' }> => a.type === 'transfer');
  if (transfers.length > 0) {
    const t = transfers.reduce((a, b) => (cardValue(b.card, trump) < cardValue(a.card, trump) ? b : a));
    const trumpTransfer = t.card.suit === trump;
    if (!trumpTransfer || state.deck.length === 0) return t;
  }

  const plan = planDefense(state, hand);
  if (!plan) return take!;

  const cost = plan.reduce((n, s) => n + (s.card.suit === trump ? cardValue(s.card, trump) : 0), 0);
  const attackCards = state.table.filter((p) => !p.defense).map((p) => cardValue(p.attack, trump));
  const lowAttack = attackCards.every((v) => v < 10);
  // Early in the game, don't burn high trumps on a couple of low cards: picking up is cheaper.
  if (difficulty === 'normal' && take && state.deck.length > 12 && lowAttack && cost >= 32 && state.table.length <= 2) {
    return take;
  }
  const step = plan[0];
  return { type: 'defend', player, card: step.card, target: step.target };
}

function chooseAttack(state: GameState, player: number, legal: Action[], difficulty: Difficulty): Action {
  const trump = state.trumpSuit;
  const hand = state.players[player].hand;
  const attacks = legal.filter((a): a is Extract<Action, { type: 'attack' }> => a.type === 'attack');
  const pass = legal.find((a) => a.type === 'pass');
  if (attacks.length === 0) return pass!;

  const endgame = state.deck.length === 0;
  const defender = state.players[state.defender];

  const unseen = difficulty === 'hard' ? unseenCards(state, player) : [];
  const certain = difficulty === 'hard' && endgame && state.players.filter((p) => !p.out).length === 2;

  if (state.table.length === 0) {
    // Lead: lowest card, preferring ranks we hold several of so we can follow up.
    const counts = new Map<number, number>();
    for (const c of hand) counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
    const score = (c: Card) =>
      cardValue(c, trump) -
      (difficulty === 'hard' ? (counts.get(c.rank)! - 1) * 2.5 : 0) -
      // Endgame card counting: lead with something the defender provably cannot beat.
      (certain && unbeatable(c, unseen, trump) && c.suit !== trump ? 15 : 0);
    const best = attacks.reduce((a, b) => (score(b.card) < score(a.card) ? b : a));
    return best;
  }

  // Throw-in. A hard bot in a heads-up endgame prefers cards the defender cannot beat.
  const throwScore = (c: Card) => cardValue(c, trump) - (certain && unbeatable(c, unseen, trump) ? 40 : 0);
  const best = attacks.reduce((a, b) => (throwScore(b.card) < throwScore(a.card) ? b : a));
  const v = cardValue(best.card, trump);
  const defenderTaking = state.taking;
  // When the defender is picking up, only give away cheap cards (unless the stock is gone).
  if (defenderTaking) {
    if (endgame || v <= (difficulty === 'hard' ? 13 : 11)) return best;
    return pass ?? best;
  }
  // Defender almost out of cards in the endgame: pile on to stop them escaping.
  if (endgame && defender.hand.length - uncoveredCount(state) <= 2) return best;
  if (endgame) return best;
  if (best.card.suit === trump) return pass ?? best;
  if (v <= 12 || state.deck.length < 8) return best;
  return pass ?? best;
}
