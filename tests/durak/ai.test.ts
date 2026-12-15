import { chooseAction, planDefense, Difficulty } from '../../games/durak/ai.js';
import { applyAction, isLegal, legalActions, newGame, nextToAct } from '../../games/durak/engine/game.js';
import { cardId } from '../../games/durak/engine/cards.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { c, makeState } from './helpers.js';

const rng = createRng(1);

describe('AI decisions', () => {
  it('defends with the cheapest beating card, saving trumps', () => {
    const s = makeState({ hands: ['6C', '9S QS 6H AH'], deck: '7H JH QH KH AD 6D 7D 8D 9D 10D JD QD', trump: 'H', table: [{ a: '8S' }] });
    const a = chooseAction(s, 1, 'normal', rng)!;
    expect(a.type).toBe('defend');
    expect(cardId((a as any).card)).toBe('9S');
  });
  it('uses a trump when it is the only way to beat', () => {
    const s = makeState({ hands: ['6C', '7S 6H AH'], deck: '7H JH QH KH AD 6D 7D', trump: 'H', table: [{ a: '8S' }] });
    const a = chooseAction(s, 1, 'normal', rng)!;
    expect(a).toMatchObject({ type: 'defend', target: 0 });
    expect(cardId((a as any).card)).toBe('6H');
  });
  it('takes when it cannot beat everything', () => {
    const s = makeState({ hands: ['6C', '7S 6D'], deck: '7H JH', trump: 'H', table: [{ a: '8S' }, { a: '8C' }] });
    expect(chooseAction(s, 1, 'hard', rng)).toEqual({ type: 'take', player: 1 });
  });
  it('leads with its lowest non-trump card', () => {
    const s = makeState({ hands: ['6H 9S 7C AD', 'KS'], deck: '7H JH', trump: 'H' });
    const a = chooseAction(s, 0, 'normal', rng)!;
    expect(cardId((a as any).card)).toBe('7C');
  });
  it('passes rather than throwing in a trump early in the game', () => {
    const s = makeState({ hands: ['8H KC', '9S QS 6D AC', 'JC'], deck: '7H JH QH KH AD 6C 7D 8D 9D 10D JD QD', trump: 'H', table: [{ a: '8S', d: '9S' }] });
    expect(chooseAction(s, 0, 'normal', rng)).toEqual({ type: 'pass', player: 0 });
  });
  it('transfers in perevodnoy with a cheap matching card', () => {
    const s = makeState({ hands: ['7C', '6D AS KS', 'AC AD AH JS'], deck: '7H JH QH', trump: 'H', table: [{ a: '6S' }], variant: 'perevodnoy' });
    expect(chooseAction(s, 1, 'normal', rng)).toMatchObject({ type: 'transfer' });
  });
  it('planDefense finds a full assignment or reports failure', () => {
    const s = makeState({ hands: ['6C', '9S 7D 6H'], deck: '7H', trump: 'H', table: [{ a: '8S' }, { a: '6D' }] });
    const plan = planDefense(s, s.players[1].hand)!;
    expect(plan.map((p) => cardId(p.card)).sort()).toEqual(['7D', '9S']);
    expect(planDefense(s, [c('9S')])).toBeNull();
  });
  it('returns null when it has nothing to do', () => {
    const s = makeState({ hands: ['6C', '9S'], deck: '7H', trump: 'H', table: [{ a: '8S' }] });
    expect(chooseAction(s, 0, 'normal', rng)).toBeNull();
  });
});

describe('AI legality across many games', () => {
  const levels: Difficulty[] = ['easy', 'normal', 'hard'];
  it('every action the AI picks is legal, in every seat and every phase', () => {
    let checked = 0;
    for (let seed = 0; seed < 150; seed++) {
      const r = createRng(seed);
      let s = newGame({ playerCount: 2 + (seed % 5), variant: seed % 2 ? 'perevodnoy' : 'podkidnoy', firstBoutLimitFive: true }, seed);
      for (let i = 0; i < 3000 && s.status === 'playing'; i++) {
        // Ask every player (not just the one on turn) and check legality.
        for (const p of s.players) {
          const a = chooseAction(s, p.id, levels[(p.id + seed) % 3], r);
          if (a) { expect(isLegal(s, a)).toBe(true); checked++; }
          else expect(legalActions(s, p.id)).toEqual([]);
        }
        const actor = nextToAct(s)!;
        s = applyAction(s, chooseAction(s, actor, levels[(actor + seed) % 3], r)!);
      }
      expect(s.status).toBe('finished');
    }
    expect(checked).toBeGreaterThan(10000);
  });
});
