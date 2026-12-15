import { Card, Suit, cardId, createDeck, parseCard } from '../../games/durak/engine/cards.js';
import { GameState, TablePair, Variant, allCardIds, boutLimit, uncoveredCount } from '../../games/durak/engine/game.js';

export const c = (id: string): Card => parseCard(id);
export const cs = (ids: string): Card[] => (ids.trim() ? ids.trim().split(/\s+/).map(parseCard) : []);

export interface Setup {
  hands: string[];
  /** Stock, listed bottom (trump card) first; drawn from the end. */
  deck?: string;
  trump?: Suit;
  attacker?: number;
  defender?: number;
  table?: { a: string; d?: string; by?: number }[];
  variant?: Variant;
  bout?: number;
  firstBoutLimitFive?: boolean;
  taking?: boolean;
  out?: number[];
}

/** Build a hand-crafted mid-game position. Unused cards go to the discard pile so 36 are always accounted for. */
export function makeState(s: Setup): GameState {
  const deck = cs(s.deck ?? '');
  const players = s.hands.map((h, id) => ({ id, name: `P${id}`, hand: cs(h), out: s.out?.includes(id) ?? false }));
  const table: TablePair[] = (s.table ?? []).map((t) => ({ attack: c(t.a), defense: t.d ? c(t.d) : null, by: t.by ?? s.attacker ?? 0 }));
  const used = new Set([
    ...deck.map(cardId),
    ...players.flatMap((p) => p.hand.map(cardId)),
    ...table.flatMap((t) => [t.attack, ...(t.defense ? [t.defense] : [])].map(cardId)),
  ]);
  const discard = createDeck().filter((x) => !used.has(cardId(x)));
  const trumpSuit = s.trump ?? (deck[0]?.suit ?? 'S');
  const attacker = s.attacker ?? 0;
  return {
    options: { playerCount: players.length, variant: s.variant ?? 'podkidnoy', firstBoutLimitFive: s.firstBoutLimitFive ?? true },
    players,
    deck,
    trumpCard: deck[0] ?? { rank: 6, suit: trumpSuit },
    trumpSuit,
    discard,
    table,
    attacker,
    defender: s.defender ?? (attacker + 1) % players.length,
    taking: s.taking ?? false,
    passed: [],
    bout: s.bout ?? 2,
    finishOrder: [],
    status: 'playing',
    loser: null,
    events: [],
  };
}

export function hand(state: GameState, p: number): string[] {
  return state.players[p].hand.map(cardId);
}

/** Structural invariants that must hold after every action. */
export function checkInvariants(s: GameState): void {
  const ids = allCardIds(s);
  if (ids.length !== 36) throw new Error(`card count ${ids.length}`);
  if (new Set(ids).size !== 36) throw new Error('duplicate card');
  if (s.status === 'playing') {
    if (s.table.length > boutLimit(s)) throw new Error('bout limit exceeded');
    if (!s.taking && uncoveredCount(s) > s.players[s.defender].hand.length) throw new Error('more uncovered than defender cards');
    if (s.attacker === s.defender) throw new Error('attacker is defender');
    if (s.players[s.defender].out) throw new Error('defender is out');
    if (s.players[s.attacker].out) throw new Error('attacker is out');
    for (const p of s.players) {
      if (p.out && p.hand.length > 0) throw new Error('out player holds cards');
    }
    if (s.table.length === 0) {
      for (const p of s.players) if (!p.out && s.deck.length > 0 && p.hand.length < 6) throw new Error('hand not refilled');
    }
  }
}
