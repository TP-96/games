export type Suit = 'S' | 'H' | 'D' | 'C';
export type Rank = 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;

export interface Card {
  readonly rank: Rank;
  readonly suit: Suit;
}

export const SUITS: readonly Suit[] = ['S', 'H', 'D', 'C'];
export const RANKS: readonly Rank[] = [6, 7, 8, 9, 10, 11, 12, 13, 14];

export const SUIT_SYMBOL: Record<Suit, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };
export const SUIT_NAME: Record<Suit, string> = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };

export function rankLabel(rank: Rank): string {
  switch (rank) {
    case 11: return 'J';
    case 12: return 'Q';
    case 13: return 'K';
    case 14: return 'A';
    default: return String(rank);
  }
}

export function isRed(suit: Suit): boolean {
  return suit === 'H' || suit === 'D';
}

/** Stable string id such as "10H" or "AS". */
export function cardId(c: Card): string {
  return rankLabel(c.rank) + c.suit;
}

export function cardLabel(c: Card): string {
  return rankLabel(c.rank) + SUIT_SYMBOL[c.suit];
}

export function parseCard(id: string): Card {
  const suit = id.slice(-1) as Suit;
  const r = id.slice(0, -1);
  const map: Record<string, Rank> = { J: 11, Q: 12, K: 13, A: 14 };
  const rank = (map[r] ?? Number(r)) as Rank;
  if (!SUITS.includes(suit) || !RANKS.includes(rank)) throw new Error(`Bad card id: ${id}`);
  return { rank, suit };
}

export function sameCard(a: Card, b: Card): boolean {
  return a.rank === b.rank && a.suit === b.suit;
}

/** The standard 36-card Durak deck (6 through Ace in four suits). */
export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  return deck;
}

/** True if `defense` beats `attack` given the trump suit. */
export function beats(defense: Card, attack: Card, trump: Suit): boolean {
  if (defense.suit === attack.suit) return defense.rank > attack.rank;
  return defense.suit === trump;
}

/** Sort for display: non-trumps by suit then rank, trumps last. */
export function sortHand(hand: Card[], trump: Suit): Card[] {
  const suitOrder = (s: Suit) => (s === trump ? 10 : SUITS.indexOf(s));
  return [...hand].sort((a, b) => suitOrder(a.suit) - suitOrder(b.suit) || a.rank - b.rank);
}
