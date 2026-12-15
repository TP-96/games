import { Card, SUIT_SYMBOL, cardLabel, rankLabel } from '../engine/cards.js';

/**
 * Modern card faces: a large corner rank you can read when cards are fanned, and one oversized
 * suit mark that bleeds off the lower right. Aces get a single centred suit; court cards get a
 * tinted panel with an outlined letter. Colours come from CSS (see .cf rules in table.css).
 */
const COURT: Record<number, string> = { 11: 'Jack', 12: 'Queen', 13: 'King' };

export function cardFaceHtml(c: Card): string {
  const r = rankLabel(c.rank);
  const s = SUIT_SYMBOL[c.suit];
  const idx = `<div class="cf-idx"><span class="cf-r">${r}</span><span class="cf-s">${s}</span></div>`;
  if (c.rank === 14) return `${idx}<div class="cf-ace" aria-hidden="true">${s}</div>`;
  if (c.rank >= 11) {
    return `${idx}<div class="cf-court" aria-hidden="true"><span class="cf-letter">${r}</span><span class="cf-mark">${s}</span></div>`;
  }
  return `${idx}<div class="cf-big" aria-hidden="true">${s}</div>`;
}

/** Class that colours a card by suit. */
export function suitClass(c: Card): string {
  return `suit-${c.suit}`;
}

export function cardTitle(c: Card): string {
  return c.rank >= 11 && c.rank <= 13 ? `${COURT[c.rank]} of ${suitWord(c)}` : cardLabel(c);
}

function suitWord(c: Card) {
  return { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' }[c.suit];
}
