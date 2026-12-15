import {
  Action,
  GameState,
  IllegalActionError,
  applyAction,
  boutLimit,
  firstAttacker,
  legalActions,
  newGame,
  nextToAct,
  stepAction,
} from '../../games/durak/engine/game.js';
import { cardId } from '../../games/durak/engine/cards.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { c, checkInvariants, hand, makeState } from './helpers.js';

const opts = { playerCount: 2, variant: 'podkidnoy' as const, firstBoutLimitFive: true };
const attack = (player: number, id: string): Action => ({ type: 'attack', player, card: c(id) });
const defend = (player: number, id: string, target: number): Action => ({ type: 'defend', player, card: c(id), target });
const pass = (player: number): Action => ({ type: 'pass', player });
const take = (player: number): Action => ({ type: 'take', player });
const transfer = (player: number, id: string): Action => ({ type: 'transfer', player, card: c(id) });
/** Let every attacker who still could throw in say "done" until the bout resolves. */
function finishBout(s: GameState): GameState {
  let guard = 0;
  while (s.table.length > 0 && s.status === 'playing') {
    const who = nextToAct(s);
    if (who === null || who === s.defender) throw new Error('bout is waiting on the defender');
    s = applyAction(s, pass(who));
    if (++guard > 10) throw new Error('bout did not resolve');
  }
  return s;
}

describe('new game setup', () => {
  it.each([2, 3, 4, 5, 6])('deals 6 cards to each of %i players', (n) => {
    const s = newGame({ ...opts, playerCount: n }, 7);
    for (const p of s.players) expect(p.hand).toHaveLength(6);
    expect(s.deck).toHaveLength(36 - 6 * n);
    checkInvariants(s);
  });
  it('turns up the bottom card of the stock as trump', () => {
    const s = newGame(opts, 1);
    expect(s.deck[0]).toEqual(s.trumpCard);
    expect(s.trumpSuit).toBe(s.trumpCard.suit);
  });
  it('with 6 players the trump is the last card dealt', () => {
    const s = newGame({ ...opts, playerCount: 6 }, 3);
    expect(s.deck).toHaveLength(0);
    expect(s.players[5].hand[5]).toEqual(s.trumpCard);
  });
  it('the holder of the lowest trump attacks first, at the player to their left', () => {
    for (let seed = 0; seed < 200; seed++) {
      const s = newGame({ ...opts, playerCount: 4 }, seed);
      const trumps = s.players.flatMap((p) => p.hand.filter((x) => x.suit === s.trumpSuit).map((x) => ({ p: p.id, r: x.rank })));
      if (trumps.length) {
        const low = trumps.reduce((a, b) => (b.r < a.r ? b : a));
        expect(s.attacker).toBe(low.p);
      }
      expect(s.defender).toBe((s.attacker + 1) % 4);
    }
  });
  it('picks a random first attacker when nobody holds a trump', () => {
    const players = [
      { id: 0, name: 'a', hand: [c('6S')], out: false },
      { id: 1, name: 'b', hand: [c('7S')], out: false },
    ];
    const seen = new Set<number>();
    const rng = createRng(5);
    for (let i = 0; i < 50; i++) seen.add(firstAttacker(players, 'H', rng));
    expect(seen).toEqual(new Set([0, 1]));
  });
  it('is reproducible from a seed', () => {
    expect(newGame(opts, 99)).toEqual(newGame(opts, 99));
  });
  it('rejects bad player counts', () => {
    expect(() => newGame({ ...opts, playerCount: 1 }, 1)).toThrow();
    expect(() => newGame({ ...opts, playerCount: 7 }, 1)).toThrow();
  });
});

describe('attacking and throwing in', () => {
  it('only the primary attacker may open, with any card', () => {
    const s = makeState({ hands: ['6S 9H', '7S 8S', '10D'], deck: '6H', attacker: 0 });
    expect(legalActions(s, 0).map((a) => a.type)).toEqual(['attack', 'attack']);
    expect(legalActions(s, 2)).toEqual([]);
    expect(() => applyAction(s, attack(2, '10D'))).toThrow(IllegalActionError);
    expect(() => applyAction(s, attack(1, '7S'))).toThrow(IllegalActionError);
    expect(nextToAct(s)).toBe(0);
  });
  it('cannot pass before the first card', () => {
    const s = makeState({ hands: ['6S', '7S'], deck: '6H' });
    expect(() => applyAction(s, pass(0))).toThrow(IllegalActionError);
  });
  it('throw-ins must match a rank already on the table (attack or defence)', () => {
    const s = makeState({ hands: ['6C 9D 8C 10H', '7C AS KS'], deck: 'AH', table: [{ a: '6S', d: '9S' }] });
    const cards = legalActions(s, 0).filter((a) => a.type === 'attack').map((a) => cardId((a as any).card));
    expect(cards.sort()).toEqual(['6C', '9D']);
  });
  it('other players may throw in once the bout has started', () => {
    const s = makeState({ hands: ['6S', 'AS KS QS JS', '6C 7C'], deck: '6H', attacker: 0, defender: 1 });
    const s1 = applyAction(s, attack(0, '6S'));
    expect(legalActions(s1, 2).some((a) => a.type === 'attack' && cardId(a.card) === '6C')).toBe(true);
    const s2 = applyAction(s1, attack(2, '6C'));
    expect(s2.table).toHaveLength(2);
    expect(s2.table[1].by).toBe(2);
  });
  it('limits the first bout to 5 cards when the option is on', () => {
    const s = makeState({ hands: ['6C 6D 6H', 'AS KS QS JS 10S 9S 8S'], deck: '7H', table: [{ a: '6S' }, { a: '7S' }, { a: '7C' }, { a: '7D' }], bout: 1 });
    expect(boutLimit(s)).toBe(5);
    const s1 = applyAction(s, attack(0, '6C'));
    expect(legalActions(s1, 0).filter((a) => a.type === 'attack')).toHaveLength(0);
    expect(() => applyAction(s1, attack(0, '6D'))).toThrow(IllegalActionError);
  });
  it('allows 6 cards in the first bout when the option is off, and in later bouts', () => {
    const base = { hands: ['6C 6D', 'AS KS QS JS 10S 9S 8S'], deck: '7H', table: [{ a: '6S' }, { a: '7S' }, { a: '7C' }, { a: '7D' }, { a: '7H' }] };
    expect(boutLimit(makeState({ ...base, bout: 1, firstBoutLimitFive: false }))).toBe(6);
    const s = makeState({ ...base, bout: 3 });
    const s1 = applyAction(s, attack(0, '6C'));
    expect(s1.table).toHaveLength(6);
    expect(() => applyAction(s1, attack(0, '6D'))).toThrow(IllegalActionError);
  });
  it('never puts more uncovered cards down than the defender holds', () => {
    const s = makeState({ hands: ['6C 6D 6H', 'AS 9C'], deck: '7H', table: [{ a: '6S' }] });
    const s1 = applyAction(s, attack(0, '6C'));
    expect(() => applyAction(s1, attack(0, '6D'))).toThrow(IllegalActionError);
  });
  it('counts the defender hand at the start of the bout (beaten cards free up room)', () => {
    // Defender started with 3, beat one, holds 2. Two more attacks are allowed (total 3), not three.
    const s = makeState({ hands: ['6C 6D 6H', 'AS 9C'], deck: '7H', table: [{ a: '6S', d: 'KS' }] });
    const s1 = applyAction(applyAction(s, attack(0, '6C')), attack(0, '6D'));
    expect(s1.table).toHaveLength(3);
    expect(() => applyAction(s1, attack(0, '6H'))).toThrow(IllegalActionError);
  });
  it('the defender can never attack, and nobody can play cards they do not hold', () => {
    const s = makeState({ hands: ['6C', '6D AS'], deck: '7H', table: [{ a: '6S' }] });
    expect(() => applyAction(s, attack(1, '6D'))).toThrow(IllegalActionError);
    expect(() => applyAction(s, attack(0, '6H'))).toThrow(IllegalActionError);
  });
  it('does not mutate the previous state', () => {
    const s = makeState({ hands: ['6C 7D', '6D AS'], deck: '7H' });
    const snapshot = JSON.stringify(s);
    applyAction(s, attack(0, '6C'));
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});

describe('defending', () => {
  it('lists exactly the cards that beat each uncovered attack', () => {
    const s = makeState({ hands: ['8C', '7S 9S 6H 10C'], deck: '7H', trump: 'H', table: [{ a: '8S' }] });
    const defs = legalActions(s, 1).filter((a) => a.type === 'defend').map((a) => cardId((a as any).card));
    expect(defs.sort()).toEqual(['6H', '9S']);
    expect(legalActions(s, 1).some((a) => a.type === 'take')).toBe(true);
  });
  it('rejects a card that does not beat, or a target already covered', () => {
    const s = makeState({ hands: ['8C', '7S 9S 6H'], deck: '7H', trump: 'H', table: [{ a: '8S', d: '10S' }, { a: '10H' }] });
    expect(() => applyAction(s, defend(1, '9S', 1))).toThrow(IllegalActionError);
    expect(() => applyAction(s, defend(1, '6H', 1))).toThrow(IllegalActionError);
    expect(() => applyAction(s, defend(1, '9S', 0))).toThrow(IllegalActionError);
    expect(() => applyAction(s, defend(1, '9S', 5))).toThrow(IllegalActionError);
  });
  it('cannot take when nothing is uncovered', () => {
    const s = makeState({ hands: ['8C', '7S'], deck: '7H', table: [{ a: '8S', d: '10S' }] });
    expect(() => applyAction(s, take(1))).toThrow(IllegalActionError);
  });
  it('after deciding to take, the defender cannot defend and attackers may still throw in', () => {
    const s = makeState({ hands: ['8C 8D KC', '7S 9S AH', '8H'], deck: '7H 6C 6D', trump: 'H', table: [{ a: '8S' }], attacker: 0, defender: 1 });
    const s1 = applyAction(s, take(1));
    expect(s1.taking).toBe(true);
    expect(legalActions(s1, 1)).toEqual([]);
    expect(nextToAct(s1)).toBe(0);
    const s2 = applyAction(s1, attack(0, '8C'));
    expect(s2.table).toHaveLength(2);
    expect(legalActions(s2, 2).some((a) => a.type === 'attack')).toBe(true);
    // Third uncovered card fills the defender's 3-card capacity: nobody can add more (not even 8H),
    // so the bout ends at once and the defender picks everything up.
    const s3 = applyAction(s2, attack(0, '8D'));
    expect(s3.table).toHaveLength(0);
    expect(s3.events.some((e) => e.kind === 'boutEnd' && e.result === 'taken')).toBe(true);
    expect(hand(s3, 1).sort()).toEqual(['7S', '8C', '8D', '8S', '9S', 'AH'].sort());
    expect(hand(s3, 2)).toContain('8H');
  });
});

describe('ending a bout', () => {
  it('discards a fully beaten bout once every attacker is done', () => {
    const s = makeState({ hands: ['6C 6D AC', '7S 9S', 'QD'], deck: '7H JH QH KH', trump: 'H', table: [{ a: '8S' }], attacker: 0, defender: 1 });
    // Give P0 a 9 so they could throw in: the bout must wait for them.
    s.players[0].hand.push(c('9C'));
    s.discard = s.discard.filter((x) => cardId(x) !== '9C');
    const s1 = applyAction(s, defend(1, '9S', 0));
    expect(s1.table).toHaveLength(1);
    expect(nextToAct(s1)).toBe(0);
    const s2 = applyAction(s1, pass(0));
    // Player 2 cannot throw in (no 8 or 9), so the bout is over.
    expect(s2.table).toHaveLength(0);
    expect(s2.discard.map(cardId)).toEqual(expect.arrayContaining(['8S', '9S']));
    expect(s2.events.some((e) => e.kind === 'boutEnd' && e.result === 'beaten')).toBe(true);
  });
  it('waits for every attacker who can still throw in', () => {
    const s = makeState({ hands: ['6C AC', '7S 9S', '8D 2>'.replace(' 2>', '')], deck: '7H JH', trump: 'H', table: [{ a: '8S' }], attacker: 0, defender: 1 });
    const s1 = applyAction(applyAction(s, defend(1, '9S', 0)), pass(0));
    expect(s1.table).toHaveLength(1);
    expect(nextToAct(s1)).toBe(2);
    const s2 = applyAction(s1, pass(2));
    expect(s2.table).toHaveLength(0);
  });
  it('a new defence resets earlier passes so attackers get another chance', () => {
    const s = makeState({ hands: ['7C AC', 'JS 9S JD QC', '8D KD'], deck: '7H JH', trump: 'H', table: [{ a: '8S', d: '10S' }], attacker: 0, defender: 1 });
    // P0 has nothing matching; P2 can throw 8D.
    const s0 = applyAction(s, pass(0));
    expect(s0.passed).toEqual([0]);
    expect(nextToAct(s0)).toBe(2);
    const s1 = applyAction(s0, attack(2, '8D'));
    expect(s1.passed).toEqual([]);
    const s2 = applyAction(s1, defend(1, 'JD', 1));
    // JD put a jack on the table; P0 has nothing new, P2 neither -> resolved.
    expect(s2.table).toHaveLength(0);
    expect(s2.passed).toEqual([]);
  });
  it('an attacker who passed may throw in again once a new rank appears', () => {
    const s = makeState({ hands: ['7C JC AC', 'JS 9S JD QC', '8D KD'], deck: '7H JH', trump: 'H', table: [{ a: '8S', d: '10S' }], attacker: 0, defender: 1 });
    const s1 = applyAction(applyAction(applyAction(s, pass(0)), attack(2, '8D')), defend(1, 'JD', 1));
    expect(s1.table).toHaveLength(2);
    expect(nextToAct(s1)).toBe(0);
    expect(legalActions(s1, 0).some((a) => a.type === 'attack' && cardId(a.card) === 'JC')).toBe(true);
  });
  it('ends at once when the defender has beaten everything with their last card', () => {
    const s = makeState({ hands: ['8C 8D', '9S'], deck: '7H JH QH KH AH 6H 10H 6C', trump: 'H', table: [{ a: '8S' }], attacker: 0, defender: 1 });
    const { placed, final } = stepAction(s, defend(1, '9S', 0));
    expect(placed.table[0].defense).toEqual(c('9S'));
    expect(final.table).toHaveLength(0);
  });
  it('refills attacker first, then other attackers clockwise, defender last', () => {
    // Stock has 3 cards. P0 (attacker) needs 1, P2 needs 1, P1 (defender) needs 6: P1 gets only 1.
    const s = makeState({
      hands: ['6C 7C 8C 9C 10C JC', 'QS', '6D 7D 8D 9D 10D'],
      deck: '6H 7H 8H',
      trump: 'H',
      table: [{ a: 'JS' }],
      attacker: 0,
      defender: 1,
    });
    // P0 played JS so holds 6 cards; make P0 hold 5 to need one.
    s.players[0].hand.pop();
    const s2 = finishBout(applyAction(s, defend(1, 'QS', 0)));
    expect(s2.table).toHaveLength(0);
    expect(hand(s2, 0)).toContain('8H');
    expect(hand(s2, 2)).toContain('7H');
    expect(hand(s2, 1)).toEqual(['6H']);
    expect(s2.deck).toHaveLength(0);
    const draws = s2.events.filter((e) => e.kind === 'draw').map((e) => (e as any).player);
    expect(draws).toEqual([0, 2, 1]);
  });
  it('after a successful defence the defender attacks next', () => {
    const s = makeState({ hands: ['6C 7C', '9S 10D', '6D'], deck: '7H JH QH KH AH 6H 10H 6S 7S 8S 9H 8H', trump: 'H', table: [{ a: '8S' }], attacker: 0, defender: 1 });
    const s1 = finishBout(applyAction(s, defend(1, '9S', 0)));
    expect(s1.attacker).toBe(1);
    expect(s1.defender).toBe(2);
    expect(s1.bout).toBe(3);
  });
  it('after picking up the defender loses their turn', () => {
    const s = makeState({ hands: ['6C 7C', '9S 10D', '6D'], deck: '7H JH QH KH AH 6H 10H 6S 7S 8S 9H 8H', trump: 'H', table: [{ a: 'AS' }], attacker: 0, defender: 1 });
    const s1 = finishBout(applyAction(s, take(1)));
    expect(s1.attacker).toBe(2);
    expect(s1.defender).toBe(0);
  });
  it('in a two-player game, picking up means the same player attacks again', () => {
    const s = makeState({ hands: ['6C 7C', '9S 10D'], deck: '7H JH QH KH AH 6H 10H 6S 7S 8S 9H 8H', trump: 'H', table: [{ a: 'AS' }] });
    const s1 = finishBout(applyAction(s, take(1)));
    expect(s1.attacker).toBe(0);
    expect(s1.defender).toBe(1);
  });
});

describe('transfer (perevodnoy)', () => {
  const base = { hands: ['7C 9D', '6D 6C KS', 'AC AD AH JS'], deck: '7H JH QH KH AH 6H', trump: 'H' as const, table: [{ a: '6S' }], attacker: 0, defender: 1 };
  it('is not allowed in podkidnoy', () => {
    const s = makeState(base);
    expect(legalActions(s, 1).some((a) => a.type === 'transfer')).toBe(false);
    expect(() => applyAction(s, transfer(1, '6D'))).toThrow(IllegalActionError);
  });
  it('passes the attack to the next player with a card of the same rank', () => {
    const s = makeState({ ...base, variant: 'perevodnoy' });
    const s1 = applyAction(s, transfer(1, '6D'));
    expect(s1.attacker).toBe(1);
    expect(s1.defender).toBe(2);
    expect(s1.table.map((t) => cardId(t.attack))).toEqual(['6S', '6D']);
    // The original defender can now throw in as an attacker... after the new defender responds.
    expect(nextToAct(s1)).toBe(2);
  });
  it('can be chained', () => {
    const s = makeState({ ...base, variant: 'perevodnoy', hands: ['7C 9D 10D', '6D KS', '6C AD AH JS'] });
    const s1 = applyAction(s, transfer(1, '6D'));
    const s2 = applyAction(s1, transfer(2, '6C'));
    expect(s2.defender).toBe(0);
    expect(s2.table).toHaveLength(3);
  });
  it('is not allowed once any card has been beaten', () => {
    const s = makeState({ ...base, variant: 'perevodnoy', table: [{ a: '6S', d: '7S' }, { a: '7D' }] });
    expect(legalActions(s, 1).some((a) => a.type === 'transfer')).toBe(false);
  });
  it('requires a matching rank', () => {
    const s = makeState({ ...base, variant: 'perevodnoy' });
    expect(() => applyAction(s, transfer(1, 'KS'))).toThrow(IllegalActionError);
  });
  it('is not allowed if the next player could not answer every card', () => {
    const s = makeState({ ...base, variant: 'perevodnoy', hands: ['7C 9D', '6D 6C KS', 'AC'] });
    expect(() => applyAction(s, transfer(1, '6D'))).toThrow(IllegalActionError);
  });
  it('goes back to the attacker in a two-player game', () => {
    const s = makeState({ hands: ['7C 9D AS', '6D KS'], deck: '7H JH', trump: 'H', table: [{ a: '6S' }], variant: 'perevodnoy' });
    const s1 = applyAction(s, transfer(1, '6D'));
    expect(s1.attacker).toBe(1);
    expect(s1.defender).toBe(0);
  });
});

describe('end of game', () => {
  it('a player with no cards and an empty stock is safe; the last player holding cards is the durak', () => {
    const s = makeState({ hands: ['6C', '9S 10D'], deck: '', trump: 'H', table: [] });
    const s1 = applyAction(s, attack(0, '6C'));
    // 9S/10D cannot beat clubs; P0 has nothing left to throw in, so taking ends the bout and the game.
    expect(legalActions(s1, 1).map((a) => a.type)).toEqual(['take']);
    const final = applyAction(s1, take(1));
    expect(final.status).toBe('finished');
    expect(final.loser).toBe(1);
    expect(final.finishOrder).toEqual([0]);
    expect(final.players[0].out).toBe(true);
    expect(legalActions(final, 0)).toEqual([]);
    expect(nextToAct(final)).toBeNull();
  });
  it('is a draw if the last two players run out together', () => {
    const s = makeState({ hands: ['6C', '9C'], deck: '', trump: 'H' });
    const s1 = applyAction(applyAction(s, attack(0, '6C')), defend(1, '9C', 0));
    expect(s1.status).toBe('finished');
    expect(s1.loser).toBeNull();
    expect(s1.events.some((e) => e.kind === 'gameOver')).toBe(true);
  });
  it('safe players are skipped when choosing the next attacker and defender', () => {
    const s = makeState({ hands: ['6C', '9C KD', 'AS 7D', '8S 8D'], deck: '', trump: 'H', attacker: 0, defender: 1 });
    const s1 = applyAction(applyAction(s, attack(0, '6C')), defend(1, '9C', 0));
    // P0 has no cards: out. P2, P3 have no 6 or 9 -> bout ends.
    const s2 = finishBout(s1);
    expect(s2.players[0].out).toBe(true);
    expect(s2.attacker).toBe(1);
    expect(s2.defender).toBe(2);
    checkInvariants(s2);
  });
  it('rejects every action after the game is over', () => {
    const s = makeState({ hands: ['6C', '9C'], deck: '', trump: 'H' });
    const s1 = applyAction(applyAction(s, attack(0, '6C')), defend(1, '9C', 0));
    expect(() => applyAction(s1, pass(0))).toThrow(IllegalActionError);
  });
});
