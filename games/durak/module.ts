import type { GameModule } from '../../platform/types.js';
import { chooseAction } from './ai.js';
import type { Difficulty } from './ai.js';
import { Card, Suit, parseCard } from './engine/cards.js';
import {
  Action,
  GameState,
  TablePair,
  Variant,
  isLegal,
  legalActions,
  newGame,
  nextToAct,
  stepAction,
} from './engine/game.js';

export interface DurakSettings {
  variant: Variant;
  firstBoutLimitFive: boolean;
}

/** What one seat is allowed to know. Opponent hands and the stock order are never included. */
export interface DurakView {
  you: number | null;
  players: { name: string; count: number; out: boolean }[];
  hand: Card[];
  deckCount: number;
  trumpCard: Card;
  trumpSuit: Suit;
  /** Discarded cards were all seen face up on the table, so they are public. */
  discard: Card[];
  table: TablePair[];
  attacker: number;
  defender: number;
  taking: boolean;
  passed: number[];
  bout: number;
  status: 'playing' | 'finished';
  loser: number | null;
  finishOrder: number[];
  options: { variant: Variant; firstBoutLimitFive: boolean };
  legal: Action[];
  nextToAct: number | null;
  /** True if the last change ended a bout ("beaten" or "taken"). */
  boutResult: null | { result: 'beaten' | 'taken'; defender: number; count: number };
}

export function durakView(s: GameState, seat: number | null): DurakView {
  const be = s.events.find((e) => e.kind === 'boutEnd');
  return {
    you: seat,
    players: s.players.map((p) => ({ name: p.name, count: p.hand.length, out: p.out })),
    hand: seat === null ? [] : [...s.players[seat].hand],
    deckCount: s.deck.length,
    trumpCard: s.trumpCard,
    trumpSuit: s.trumpSuit,
    discard: [...s.discard],
    table: s.table.map((t) => ({ ...t })),
    attacker: s.attacker,
    defender: s.defender,
    taking: s.taking,
    passed: [...s.passed],
    bout: s.bout,
    status: s.status,
    loser: s.loser,
    finishOrder: [...s.finishOrder],
    options: { variant: s.options.variant, firstBoutLimitFive: s.options.firstBoutLimitFive },
    legal: seat === null ? [] : legalActions(s, seat),
    nextToAct: nextToAct(s),
    boutResult: be && be.kind === 'boutEnd' ? { result: be.result, defender: be.defender, count: be.cards.length } : null,
  };
}

/** Rebuild a card object from untrusted JSON (keeps the engine's equality checks honest). */
function cleanAction(raw: unknown, seat: number): Action | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const card = (c: unknown): Card | null => {
    if (!c || typeof c !== 'object') return null;
    const { rank, suit } = c as Record<string, unknown>;
    try {
      return parseCard(`${rank === 11 ? 'J' : rank === 12 ? 'Q' : rank === 13 ? 'K' : rank === 14 ? 'A' : rank}${suit}`);
    } catch {
      return null;
    }
  };
  switch (a.type) {
    case 'attack':
    case 'transfer': {
      const c = card(a.card);
      return c ? { type: a.type, player: seat, card: c } : null;
    }
    case 'defend': {
      const c = card(a.card);
      const target = Number(a.target);
      return c && Number.isInteger(target) ? { type: 'defend', player: seat, card: c, target } : null;
    }
    case 'take':
    case 'pass':
      return { type: a.type, player: seat };
    default:
      return null;
  }
}

export const durakModule: GameModule<GameState, Action, DurakView, DurakSettings> = {
  id: 'durak',
  title: 'Durak',
  minPlayers: 2,
  maxPlayers: 6,
  defaultSettings: { variant: 'podkidnoy', firstBoutLimitFive: true },
  sanitizeSettings(raw, base) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
      variant: r.variant === 'perevodnoy' || r.variant === 'podkidnoy' ? r.variant : base.variant,
      firstBoutLimitFive: typeof r.firstBoutLimitFive === 'boolean' ? r.firstBoutLimitFive : base.firstBoutLimitFive,
    };
  },
  newGame(seats, settings, seed) {
    return newGame(
      { playerCount: seats.length, variant: settings.variant, firstBoutLimitFive: settings.firstBoutLimitFive, names: seats.map((s) => s.name) },
      seed,
    );
  },
  isLegal(state, seat, action) {
    const a = cleanAction(action, seat);
    return !!a && isLegal(state, a);
  },
  step(state, seat, action) {
    const a = cleanAction(action, seat);
    if (!a) throw new Error('Malformed action');
    const { placed, final } = stepAction(state, a);
    const ended = final.events.some((e) => e.kind === 'boutEnd' || e.kind === 'gameOver');
    return ended ? { placed, final } : { final };
  },
  nextActor: (s) => nextToAct(s),
  isOver: (s) => s.status === 'finished',
  losers: (s) => (s.loser === null ? [] : [s.loser]),
  botAction: (s, seat, difficulty, rng) => chooseAction(s, seat, difficulty as Difficulty, rng),
  view: durakView,
};
