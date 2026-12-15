import type { WireStep } from '../platform/types.js';
import { DurakTable, Speed, TableMeta } from '../games/durak/ui/table.js';
import { cardFaceHtml } from '../games/durak/ui/cardface.js';
import { parseCard } from '../games/durak/engine/cards.js';
import type { DurakView } from '../games/durak/module.js';

/** A setting a host can change in the lobby. Values are stored in room.settings.game. */
export type SettingDesc =
  | { key: string; label: string; kind: 'choice'; options: { value: string; label: string }[] }
  | { key: string; label: string; kind: 'toggle'; hint?: string };

/** What the room page needs from a game's front end. */
export interface TableHandle {
  el: HTMLElement;
  sync(view: unknown, meta: Partial<TableMeta>, fresh: boolean): void;
  steps(steps: WireStep<unknown>[], meta: Partial<TableMeta>): void;
  setMeta(meta: Partial<TableMeta>): void;
  unlock(): void;
  destroy(): void;
  onIdle: (() => void) | null;
  readonly busy: boolean;
}

export interface Outcome {
  over: boolean;
  title: string;
  detail: string;
  won: boolean | null;
}

export interface CatalogGame {
  id: string;
  title: string;
  tagline: string;
  players: string;
  minutes: string;
  maxPlayers: number;
  art(): string;
  settings: SettingDesc[];
  rulesHtml: string;
  createTable(send: (action: unknown) => void, speed: () => Speed): TableHandle;
  outcome(view: unknown): Outcome;
}

function fan(ids: string[]) {
  return `<div class="art-fan">${ids
    .map((id, i) => {
      const c = parseCard(id);
      const red = c.suit === 'H' || c.suit === 'D';
      return `<div class="art-card ${red ? 'red' : ''}" style="--i:${i - (ids.length - 1) / 2}">${cardFaceHtml(c)}</div>`;
    })
    .join('')}</div>`;
}

const durak: CatalogGame = {
  id: 'durak',
  title: 'Durak',
  tagline: 'The Russian classic. Beat off every attack, and don’t be the last one holding cards.',
  players: '2–6 players',
  minutes: '10–20 min',
  maxPlayers: 6,
  art: () => fan(['7H', 'QS', 'AD', '10C']),
  settings: [
    {
      key: 'variant',
      label: 'Rules',
      kind: 'choice',
      options: [
        { value: 'podkidnoy', label: 'Throw-in' },
        { value: 'perevodnoy', label: 'Transfer' },
      ],
    },
    { key: 'firstBoutLimitFive', label: 'First attack limited to 5 cards', kind: 'toggle' },
  ],
  rulesHtml: `
    <p>Durak is played with 36 cards, 6 up to Ace. Everyone gets 6 cards and the bottom card of the stock sets the <b>trump</b> suit. Whoever holds the lowest trump attacks first.</p>
    <p><b>Attack.</b> Play any card at the player on your left. Everyone except the defender may then add cards whose rank is already on the table, up to 6 cards (5 in the first attack, if that rule is on) and never more than the defender holds.</p>
    <p><b>Defend.</b> Beat each card with a higher card of the same suit, or with a trump. A trump can only be beaten by a higher trump. If you can’t or won’t, <b>take</b> everything on the table.</p>
    <p><b>Transfer rules.</b> Before beating anything, the defender may add a card of the same rank to pass the whole attack on to the next player.</p>
    <p>After each attack everyone draws back up to 6, attackers first. Beat everything and you attack next; take and you miss your turn. When the stock is empty, players who run out of cards are safe. The last player holding cards is the <b>durak</b>, the fool.</p>`,
  createTable(send, speed) {
    const t = new DurakTable({ send: (a) => send(a), speed });
    return {
      el: t.el,
      sync: (v, m, f) => t.sync(v as DurakView, m, f),
      steps: (s, m) => t.steps(s as WireStep<DurakView>[], m),
      setMeta: (m) => t.setMeta(m),
      unlock: () => t.unlock(),
      destroy: () => t.destroy(),
      get onIdle() {
        return t.onIdle;
      },
      set onIdle(fn) {
        t.onIdle = fn;
      },
      get busy() {
        return t.busy;
      },
    };
  },
  outcome(raw) {
    const v = raw as DurakView;
    if (v.status !== 'finished') return { over: false, title: '', detail: '', won: null };
    if (v.loser === null) return { over: true, title: 'A draw', detail: 'The last players ran out of cards together.', won: null };
    const name = v.players[v.loser].name;
    if (v.you === null) return { over: true, title: `${name} is the durak`, detail: 'Everyone else got rid of their cards.', won: null };
    if (v.loser === v.you) return { over: true, title: 'You’re the durak', detail: 'You were left holding the cards.', won: false };
    const place = v.finishOrder.indexOf(v.you);
    return { over: true, title: place === 0 ? 'You went out first' : 'You’re safe', detail: `${name} was left holding the cards.`, won: true };
  },
};

/** Add new games here. Each needs a matching server module in platform/registry.ts. */
export const CATALOG: CatalogGame[] = [durak];
export const gameById = (id: string) => CATALOG.find((g) => g.id === id);
