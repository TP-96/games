import { beats, cardId, createDeck, parseCard, sortHand, cardLabel } from '../../games/durak/engine/cards.js';
import { createRng, shuffle } from '../../games/durak/engine/rng.js';
import { c, cs } from './helpers.js';

describe('deck', () => {
  it('has 36 unique cards from 6 to Ace in four suits', () => {
    const d = createDeck();
    expect(d).toHaveLength(36);
    expect(new Set(d.map(cardId)).size).toBe(36);
    expect(Math.min(...d.map((x) => x.rank))).toBe(6);
    expect(Math.max(...d.map((x) => x.rank))).toBe(14);
  });
  it('round-trips card ids', () => {
    for (const x of createDeck()) expect(parseCard(cardId(x))).toEqual(x);
    expect(cardLabel(c('10H'))).toBe('10♥');
    expect(() => parseCard('5H')).toThrow();
    expect(() => parseCard('AX')).toThrow();
  });
  it('shuffles deterministically per seed and keeps every card', () => {
    const a = shuffle(createDeck(), createRng(42)).map(cardId);
    const b = shuffle(createDeck(), createRng(42)).map(cardId);
    const d = shuffle(createDeck(), createRng(43)).map(cardId);
    expect(a).toEqual(b);
    expect(a).not.toEqual(d);
    expect([...a].sort()).toEqual(createDeck().map(cardId).sort());
  });
});

describe('beating', () => {
  const T = 'H' as const;
  it('higher card of the same suit beats', () => {
    expect(beats(c('7S'), c('6S'), T)).toBe(true);
    expect(beats(c('AS'), c('KS'), T)).toBe(true);
  });
  it('lower or equal card of the same suit does not beat', () => {
    expect(beats(c('6S'), c('7S'), T)).toBe(false);
    expect(beats(c('QS'), c('QS'), T)).toBe(false);
  });
  it('any trump beats any non-trump', () => {
    expect(beats(c('6H'), c('AS'), T)).toBe(true);
    expect(beats(c('6H'), c('AC'), T)).toBe(true);
  });
  it('a non-trump of another suit never beats', () => {
    expect(beats(c('AS'), c('6C'), T)).toBe(false);
    expect(beats(c('AS'), c('6H'), T)).toBe(false);
  });
  it('trump only beats trump by rank', () => {
    expect(beats(c('7H'), c('6H'), T)).toBe(true);
    expect(beats(c('6H'), c('7H'), T)).toBe(false);
  });
});

describe('sortHand', () => {
  it('groups by suit with trumps last, ascending ranks', () => {
    const sorted = sortHand(cs('AH 6S 7H KS 6D 10C'), 'S').map(cardId);
    expect(sorted.slice(-2)).toEqual(['6S', 'KS']);
    expect(sorted.indexOf('7H')).toBeLessThan(sorted.indexOf('AH'));
  });
});
