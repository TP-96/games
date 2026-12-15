import { Card, SUIT_SYMBOL, cardLabel, isRed, rankLabel } from '../engine/cards.js';

/**
 * Card faces drawn like a printed deck: corner indices, the traditional pip arrangement for
 * number cards, and framed court cards. Positions are percentages of the card.
 */
const PIPS: Record<number, [number, number][]> = {
  6: [[30, 22], [70, 22], [30, 50], [70, 50], [30, 78], [70, 78]],
  7: [[30, 22], [70, 22], [50, 36], [30, 50], [70, 50], [30, 78], [70, 78]],
  8: [[30, 22], [70, 22], [50, 36], [30, 50], [70, 50], [50, 64], [30, 78], [70, 78]],
  9: [[30, 20], [70, 20], [30, 40], [70, 40], [50, 50], [30, 60], [70, 60], [30, 80], [70, 80]],
  10: [[30, 20], [70, 20], [50, 30], [30, 40], [70, 40], [30, 60], [70, 60], [50, 70], [30, 80], [70, 80]],
};

const COURT: Record<number, string> = { 11: 'Jack', 12: 'Queen', 13: 'King' };

export function cardFaceHtml(c: Card): string {
  const r = rankLabel(c.rank);
  const s = SUIT_SYMBOL[c.suit];
  const idx = `<span class="r">${r}</span><span class="s">${s}</span>`;
  let middle: string;
  if (c.rank === 14) {
    middle = `<div class="ace">${s}</div>`;
  } else if (c.rank >= 11) {
    middle = `<div class="court" aria-hidden="true"><div class="court-frame"><span class="cs">${s}</span><span class="cl">${r}</span><span class="cs flip">${s}</span></div></div>`;
  } else {
    middle = `<div class="pips" aria-hidden="true">${PIPS[c.rank]
      .map(([x, y]) => `<i style="left:${x}%;top:${y}%"${y > 52 ? ' class="flip"' : ''}>${s}</i>`)
      .join('')}</div>`;
  }
  return `<div class="idx tl">${idx}</div>${middle}<div class="idx br">${idx}</div>`;
}

export function cardTitle(c: Card): string {
  return c.rank >= 11 && c.rank <= 13 ? `${COURT[c.rank]} of ${suitWord(c)}` : cardLabel(c);
}

function suitWord(c: Card) {
  return { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' }[c.suit];
}

export { isRed };
