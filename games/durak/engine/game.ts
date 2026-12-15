import { Card, Suit, beats, cardId, cardLabel, createDeck, sameCard } from './cards.js';
import { Rng, createRng, shuffle } from './rng.js';

export type Variant = 'podkidnoy' | 'perevodnoy';

export interface GameOptions {
  /** Number of players including the human, 2-6. */
  playerCount: number;
  variant: Variant;
  /** Common house rule: the very first bout may contain at most 5 attack cards. */
  firstBoutLimitFive: boolean;
  /** Names for players, index 0 is the human seat in the UI. */
  names?: string[];
}

export const HAND_SIZE = 6;
export const MAX_BOUT_CARDS = 6;

export interface Player {
  id: number;
  name: string;
  hand: Card[];
  /** True once the player has no cards left and the stock is empty. */
  out: boolean;
}

export interface TablePair {
  attack: Card;
  defense: Card | null;
  /** Player who put down the attack card. */
  by: number;
}

export type Action =
  | { type: 'attack'; player: number; card: Card }
  | { type: 'defend'; player: number; card: Card; target: number }
  | { type: 'transfer'; player: number; card: Card }
  | { type: 'take'; player: number }
  | { type: 'pass'; player: number };

export type GameEvent =
  | { kind: 'start'; trump: Card; attacker: number }
  | { kind: 'action'; action: Action }
  | { kind: 'boutEnd'; result: 'beaten' | 'taken'; defender: number; cards: Card[] }
  | { kind: 'draw'; player: number; count: number }
  | { kind: 'out'; player: number }
  | { kind: 'gameOver'; loser: number | null };

export interface GameState {
  options: GameOptions;
  players: Player[];
  /** Stock. Cards are drawn from the END of the array; index 0 is the face-up trump card. */
  deck: Card[];
  trumpCard: Card;
  trumpSuit: Suit;
  discard: Card[];
  table: TablePair[];
  /** Primary attacker of the current bout. */
  attacker: number;
  defender: number;
  /** Defender has announced they will pick up; attackers may still throw in. */
  taking: boolean;
  /** Attackers who have said "done" since the table last changed. */
  passed: number[];
  /** 1-based bout counter. */
  bout: number;
  /** Players in the order they got rid of all their cards. */
  finishOrder: number[];
  status: 'playing' | 'finished';
  /** The durak (loser). null with status finished means a draw. */
  loser: number | null;
  /** Events produced by the most recent applyAction / newGame call. */
  events: GameEvent[];
}

export class IllegalActionError extends Error {}

// ---------------------------------------------------------------- setup

export function newGame(options: GameOptions, seedOrRng: number | Rng = Date.now()): GameState {
  const n = options.playerCount;
  if (!Number.isInteger(n) || n < 2 || n > 6) throw new Error('playerCount must be 2-6');
  const rng = typeof seedOrRng === 'number' ? createRng(seedOrRng) : seedOrRng;
  const deck = shuffle(createDeck(), rng);
  const players: Player[] = [];
  for (let i = 0; i < n; i++) {
    players.push({ id: i, name: options.names?.[i] ?? `Player ${i + 1}`, hand: [], out: false });
  }
  // Deal one at a time, round-robin, drawing from the end of the deck.
  for (let r = 0; r < HAND_SIZE; r++) for (const p of players) p.hand.push(deck.pop()!);
  // The trump is the bottom card. With 6 players the stock is empty and the trump
  // is the last card dealt (it still determines the trump suit).
  const trumpCard = deck.length > 0 ? deck[0] : players[n - 1].hand[HAND_SIZE - 1];
  const trumpSuit = trumpCard.suit;

  const attacker = firstAttacker(players, trumpSuit, rng);
  const state: GameState = {
    options: { ...options },
    players,
    deck,
    trumpCard,
    trumpSuit,
    discard: [],
    table: [],
    attacker,
    defender: (attacker + 1) % n,
    taking: false,
    passed: [],
    bout: 1,
    finishOrder: [],
    status: 'playing',
    loser: null,
    events: [{ kind: 'start', trump: trumpCard, attacker }],
  };
  return state;
}

/** The player holding the lowest trump leads. If nobody holds a trump, pick at random. */
export function firstAttacker(players: Player[], trump: Suit, rng: Rng): number {
  let best = -1;
  let bestRank = 99;
  for (const p of players) {
    for (const c of p.hand) {
      if (c.suit === trump && c.rank < bestRank) {
        bestRank = c.rank;
        best = p.id;
      }
    }
  }
  return best >= 0 ? best : Math.floor(rng() * players.length);
}

// ---------------------------------------------------------------- queries

export function nextActive(state: GameState, from: number): number {
  const n = state.players.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k) % n;
    if (!state.players[i].out) return i;
  }
  return from;
}

export function boutLimit(state: GameState): number {
  return state.bout === 1 && state.options.firstBoutLimitFive ? 5 : MAX_BOUT_CARDS;
}

export function uncoveredCount(state: GameState): number {
  return state.table.filter((p) => p.defense === null).length;
}

export function tableRanks(state: GameState): Set<number> {
  const s = new Set<number>();
  for (const p of state.table) {
    s.add(p.attack.rank);
    if (p.defense) s.add(p.defense.rank);
  }
  return s;
}

/** Players allowed to attack/throw in this bout, in priority order (primary first, then clockwise). */
export function attackersInOrder(state: GameState): number[] {
  const n = state.players.length;
  const res: number[] = [];
  for (let k = 0; k < n; k++) {
    const i = (state.attacker + k) % n;
    if (i !== state.defender && !state.players[i].out) res.push(i);
  }
  return res;
}

function hasCard(p: Player, c: Card): boolean {
  return p.hand.some((h) => sameCard(h, c));
}

/** Can another attack card be placed onto the table at all (ignoring rank)? */
function roomForAttack(state: GameState): boolean {
  const def = state.players[state.defender];
  return state.table.length < boutLimit(state) && uncoveredCount(state) < def.hand.length;
}

export function canAttackWith(state: GameState, player: number, card: Card): boolean {
  if (state.status !== 'playing') return false;
  if (player === state.defender) return false;
  const p = state.players[player];
  if (!p || p.out || !hasCard(p, card)) return false;
  if (state.table.length === 0) return player === state.attacker && roomForAttack(state);
  if (!attackersInOrder(state).includes(player)) return false;
  return roomForAttack(state) && tableRanks(state).has(card.rank);
}

export function canTransferWith(state: GameState, player: number, card: Card): boolean {
  if (state.status !== 'playing' || state.options.variant !== 'perevodnoy') return false;
  if (player !== state.defender || state.taking || state.table.length === 0) return false;
  if (state.table.some((p) => p.defense !== null)) return false;
  const p = state.players[player];
  if (!hasCard(p, card)) return false;
  if (card.rank !== state.table[0].attack.rank) return false;
  const newDef = state.players[nextActive(state, player)];
  const total = state.table.length + 1;
  return total <= boutLimit(state) && total <= newDef.hand.length;
}

export function legalActions(state: GameState, player: number): Action[] {
  if (state.status !== 'playing') return [];
  const p = state.players[player];
  if (!p || p.out) return [];
  const actions: Action[] = [];
  if (player === state.defender) {
    if (state.taking) return [];
    state.table.forEach((pair, target) => {
      if (pair.defense) return;
      for (const card of p.hand) {
        if (beats(card, pair.attack, state.trumpSuit)) actions.push({ type: 'defend', player, card, target });
      }
    });
    for (const card of p.hand) if (canTransferWith(state, player, card)) actions.push({ type: 'transfer', player, card });
    if (uncoveredCount(state) > 0) actions.push({ type: 'take', player });
    return actions;
  }
  for (const card of p.hand) if (canAttackWith(state, player, card)) actions.push({ type: 'attack', player, card });
  if (canPass(state, player)) actions.push({ type: 'pass', player });
  return actions;
}

export function canPass(state: GameState, player: number): boolean {
  if (state.status !== 'playing' || state.table.length === 0) return false;
  if (!attackersInOrder(state).includes(player)) return false;
  if (state.passed.includes(player)) return false;
  return state.taking || uncoveredCount(state) === 0;
}

function attackerIsDone(state: GameState, player: number): boolean {
  if (state.passed.includes(player)) return true;
  const p = state.players[player];
  return !p.hand.some((c) => canAttackWith(state, player, c));
}

/**
 * Who the game is waiting on. Human UIs may still act out of turn (e.g. throw in while the
 * defender thinks) as long as the action is legal; this is the scheduling hint for bots.
 */
export function nextToAct(state: GameState): number | null {
  if (state.status !== 'playing') return null;
  if (state.table.length === 0) return state.attacker;
  if (!state.taking && uncoveredCount(state) > 0) return state.defender;
  for (const a of attackersInOrder(state)) if (!attackerIsDone(state, a)) return a;
  return null;
}

// ---------------------------------------------------------------- transitions

function clone(state: GameState): GameState {
  return {
    ...state,
    options: { ...state.options },
    players: state.players.map((p) => ({ ...p, hand: [...p.hand] })),
    deck: [...state.deck],
    discard: [...state.discard],
    table: state.table.map((t) => ({ ...t })),
    passed: [...state.passed],
    finishOrder: [...state.finishOrder],
    events: [],
  };
}

function removeCard(p: Player, c: Card): void {
  const i = p.hand.findIndex((h) => sameCard(h, c));
  if (i < 0) throw new IllegalActionError(`${p.name} does not hold ${cardLabel(c)}`);
  p.hand.splice(i, 1);
}

export function isLegal(state: GameState, action: Action): boolean {
  switch (action.type) {
    case 'attack':
      return canAttackWith(state, action.player, action.card);
    case 'transfer':
      return canTransferWith(state, action.player, action.card);
    case 'pass':
      return canPass(state, action.player);
    case 'take':
      return (
        state.status === 'playing' && action.player === state.defender && !state.taking && uncoveredCount(state) > 0
      );
    case 'defend': {
      if (state.status !== 'playing' || action.player !== state.defender || state.taking) return false;
      const pair = state.table[action.target];
      if (!pair || pair.defense) return false;
      return hasCard(state.players[action.player], action.card) && beats(action.card, pair.attack, state.trumpSuit);
    }
  }
}

export function applyAction(prev: GameState, action: Action): GameState {
  return stepAction(prev, action).final;
}

/**
 * Apply an action and also return the intermediate state where the card has been placed but the
 * bout has not yet been resolved. UIs use `placed` to show the last card before the table clears.
 */
export function stepAction(prev: GameState, action: Action): { placed: GameState; final: GameState } {
  if (!isLegal(prev, action)) throw new IllegalActionError(`Illegal action: ${describeAction(prev, action)}`);
  const s = place(prev, action);
  const placed = clone(s);
  placed.events = [...s.events];
  resolve(s);
  return { placed, final: s };
}

function place(prev: GameState, action: Action): GameState {
  const s = clone(prev);
  const p = s.players[action.player];
  s.events.push({ kind: 'action', action });
  switch (action.type) {
    case 'attack':
      removeCard(p, action.card);
      s.table.push({ attack: action.card, defense: null, by: action.player });
      s.passed = [];
      break;
    case 'defend':
      removeCard(p, action.card);
      s.table[action.target].defense = action.card;
      s.passed = [];
      break;
    case 'transfer': {
      removeCard(p, action.card);
      s.table.push({ attack: action.card, defense: null, by: action.player });
      s.attacker = action.player;
      s.defender = nextActive(s, action.player);
      s.passed = [];
      break;
    }
    case 'take':
      s.taking = true;
      s.passed = [];
      break;
    case 'pass':
      s.passed.push(action.player);
      break;
  }
  return s;
}

/** End the bout automatically once nobody can or wants to add more cards. */
function resolve(s: GameState): void {
  if (s.table.length === 0) return;
  const defender = s.players[s.defender];
  const allCovered = uncoveredCount(s) === 0;
  if (!allCovered && !s.taking) return;
  if (allCovered && !s.taking && defender.hand.length === 0) return endBout(s);
  const attackers = attackersInOrder(s);
  if (attackers.every((a) => attackerIsDone(s, a))) endBout(s);
}

function endBout(s: GameState): void {
  const cards = s.table.flatMap((t) => (t.defense ? [t.attack, t.defense] : [t.attack]));
  const took = s.taking;
  const defenderId = s.defender;
  if (took) s.players[defenderId].hand.push(...cards);
  else s.discard.push(...cards);
  s.events.push({ kind: 'boutEnd', result: took ? 'taken' : 'beaten', defender: defenderId, cards });
  s.table = [];
  s.taking = false;
  s.passed = [];

  // Refill: primary attacker, then the other attackers clockwise, defender last.
  const order = [...attackersInOrder(s), defenderId];
  for (const id of order) {
    const pl = s.players[id];
    let count = 0;
    while (pl.hand.length < HAND_SIZE && s.deck.length > 0) {
      pl.hand.push(s.deck.pop()!);
      count++;
    }
    if (count > 0) s.events.push({ kind: 'draw', player: id, count });
  }

  if (s.deck.length === 0) {
    // Players leave in refill order, which makes finishOrder deterministic.
    for (const id of order) {
      const pl = s.players[id];
      if (!pl.out && pl.hand.length === 0) {
        pl.out = true;
        s.finishOrder.push(id);
        s.events.push({ kind: 'out', player: id });
      }
    }
  }

  const active = s.players.filter((p) => !p.out);
  if (active.length <= 1) {
    s.status = 'finished';
    s.loser = active.length === 1 ? active[0].id : null;
    s.events.push({ kind: 'gameOver', loser: s.loser });
    return;
  }

  // Next attacker: defender if they beat everything (and are still in), else the player after the defender.
  let nextAttacker: number;
  if (!took && !s.players[defenderId].out) nextAttacker = defenderId;
  else nextAttacker = nextActive(s, defenderId);
  s.attacker = nextAttacker;
  s.defender = nextActive(s, nextAttacker);
  s.bout += 1;
}

// ---------------------------------------------------------------- helpers

export function describeAction(state: GameState, a: Action): string {
  const name = state.players[a.player]?.name ?? `#${a.player}`;
  switch (a.type) {
    case 'attack':
      return `${name} plays ${cardLabel(a.card)}`;
    case 'defend': {
      const t = state.table[a.target];
      return `${name} beats ${t ? cardLabel(t.attack) : '?'} with ${cardLabel(a.card)}`;
    }
    case 'transfer':
      return `${name} transfers with ${cardLabel(a.card)}`;
    case 'take':
      return `${name} picks up`;
    case 'pass':
      return `${name} is done`;
  }
}

export function totalCards(state: GameState): number {
  return (
    state.deck.length +
    state.discard.length +
    state.players.reduce((n, p) => n + p.hand.length, 0) +
    state.table.reduce((n, t) => n + 1 + (t.defense ? 1 : 0), 0)
  );
}

export function allCardIds(state: GameState): string[] {
  return [
    ...state.deck,
    ...state.discard,
    ...state.players.flatMap((p) => p.hand),
    ...state.table.flatMap((t) => (t.defense ? [t.attack, t.defense] : [t.attack])),
  ].map(cardId);
}
