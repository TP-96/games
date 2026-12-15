import { Card, Suit, cardLabel, rankLabel } from '../engine/cards.js';

/**
 * Card faces drawn with SVG icons (never font glyphs, which some phones turn into emoji).
 * Number cards use pip layouts, aces one large suit, and jacks, queens and kings an illustrated
 * emblem. Every face carries both the classic and the hockey artwork; CSS shows the one that
 * matches the player's deck choice (:root[data-deck]). Icons use currentColor, so suit colours,
 * dark faces and four-colour suits all come from CSS.
 */

/** Suit shapes on a 24 x 24 grid. */
const SUIT_PATHS: Record<Suit, string> = {
  H: '<path d="M12 21.3C9.2 19.2 2.4 14.3 2.4 8.7 2.4 5.6 4.8 3.2 7.8 3.2c1.8 0 3.3.9 4.2 2.3.9-1.4 2.4-2.3 4.2-2.3 3 0 5.4 2.4 5.4 5.5 0 5.6-6.8 10.5-9.6 12.6Z"/>',
  D: '<path d="M12 1.6c2.3 3.6 5 7 8.4 10.4-3.4 3.4-6.1 6.8-8.4 10.4-2.3-3.6-5-7-8.4-10.4C7 8.6 9.7 5.2 12 1.6Z"/>',
  S: '<path d="M12 2.2c2.9 2.6 9.5 7.3 9.5 12.1 0 2.8-2.2 4.9-4.9 4.9-1.5 0-2.8-.6-3.7-1.7.3 1.8 1.1 3.3 2.5 4.4H8.6c1.4-1.1 2.2-2.6 2.5-4.4-.9 1.1-2.2 1.7-3.7 1.7-2.7 0-4.9-2.1-4.9-4.9 0-4.8 6.6-9.5 9.5-12.1Z"/>',
  C: '<circle cx="12" cy="7.1" r="4.4"/><circle cx="6.8" cy="13.7" r="4.4"/><circle cx="17.2" cy="13.7" r="4.4"/><path d="M10.9 11.5h2.2c.1 4.4 1 7.9 2.9 10.3H8c1.9-2.4 2.8-5.9 2.9-10.3Z"/>',
};

/** An original, generic maple leaf (symmetric, 11 points) on a 24 x 24 grid. */
export const MAPLE_LEAF =
  'M12 .8l1.7 4.1 2.3-1-.9 5.3 3.4-3.1.8 2.2 3.6-.7-1.3 3.7 1.9 1-4.8 3.9.6 2.3-6-1 .2 5.7h-3l.2-5.7-6 1 .6-2.3L.4 12.3l1.9-1L1 7.6l3.6.7.8-2.2 3.4 3.1L7.9 3.9l2.3 1Z';

/** Classic court emblems on a 48 x 48 grid: suit colour plus light accents. */
const CLASSIC_COURT: Record<11 | 12 | 13, string> = {
  13: `<path class="t" d="M9 36h30v5H9z"/>
       <path d="M8 34 5 15l10 8 9-14 9 14 10-8-3 19Z"/>
       <path d="M22.6 2h2.8v3.4h3.4v2.8h-3.4V12h-2.8V8.2h-3.4V5.4h3.4z"/>
       <circle class="t" cx="15" cy="27.5" r="2.4"/><circle class="t" cx="24" cy="26" r="3"/><circle class="t" cx="33" cy="27.5" r="2.4"/>`,
  12: `<path class="t" d="M9 36h30v5H9z"/>
       <path d="M8 34c-.6-5.8-1.9-10.8-3.6-15.5 4.1 2.4 6.7 5.1 8.4 8.4L16.8 16l4.4 9.2L24 13l2.8 12.2 4.4-9.2 4 10.9c1.7-3.3 4.3-6 8.4-8.4C41.9 23.2 40.6 28.2 40 34Z"/>
       <circle cx="4.4" cy="17" r="2.2"/><circle cx="16.8" cy="13.8" r="2.2"/><circle cx="24" cy="10.6" r="2.4"/><circle cx="31.2" cy="13.8" r="2.2"/><circle cx="43.6" cy="17" r="2.2"/>
       <path class="t" d="M24 24.5l2.6 3.5-2.6 3.5-2.6-3.5z"/>`,
  11: `<path d="M6 33.5c0-2.5 8-4.5 18-4.5s18 2 18 4.5S34 38 24 38 6 36 6 33.5Z"/>
       <path d="M11.5 30.5c.6-8.4 5.6-13.5 12.5-13.5s11.9 5.1 12.5 13.5c-3.6-1-7.8-1.5-12.5-1.5s-8.9.5-12.5 1.5Z"/>
       <path class="t" d="M12.6 26.5c3.3-.9 7.2-1.4 11.4-1.4s8.1.5 11.4 1.4l.4 2.6c-3.6-.9-7.6-1.3-11.8-1.3s-8.2.4-11.8 1.3Z"/>
       <path d="M30 18.5C31.5 11 36.5 5.5 44 4c-2 3.5-3.5 6.3-4.4 9.4 1.5-.6 3-.9 4.4-.9-3 2.4-6.7 4.6-11 6.6Z"/>`,
};

/**
 * Hockey silhouettes, drawn from simple strokes on a 48 x 48 grid (original artwork, no team
 * marks): a skater driving with the puck (jack), a goalie in the butterfly (queen), and a player
 * celebrating with the stick raised (king).
 */
const HOCKEY_COURT: Record<11 | 12 | 13, string> = {
  11: `<circle cx="31" cy="8.5" r="4"/>
       <g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
         <path stroke-width="6.5" d="M30 15 22.5 26"/>
         <path stroke-width="4.4" d="M22.5 26 29 33.5 27.5 41.5M22.5 26 14 31.5 8.5 36"/>
         <path stroke-width="3.2" d="M29 17 34 22.5 22 30M27 18.5 20 24"/>
         <path stroke-width="2.2" d="M37 13 15 42.5h-6"/>
         <path stroke-width="2" d="M24.5 43h6.5M5.5 37.5l5-3.5"/>
       </g>
       <circle class="t" cx="17.5" cy="44.2" r="1.8"/>`,
  12: `<circle cx="24" cy="9" r="5.2"/>
       <path class="t" d="M21 8h6v1.6h-6zM21 10.6h6v1.2h-6z"/>
       <path d="M15.5 16h17l1.5 14h-20z"/>
       <path d="M7 28.5h11.5l-1.5 13H6.5zM29.5 28.5H41l.5 13H31z"/>
       <circle cx="38.5" cy="20" r="5"/>
       <path d="M5.5 16.5h7v9h-7z"/>
       <g fill="none" stroke="currentColor" stroke-linecap="round"><path stroke-width="2.4" d="M12.5 21.5 17 22M33.5 20.5 31 21"/><path stroke-width="2.2" d="M9 25.5v17h11"/></g>
       <path d="M7.4 31h3.2v12H7.4z"/>`,
  13: `<circle cx="24" cy="12.5" r="4"/>
       <g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
         <path stroke-width="7" d="M24 19.5v9.5"/>
         <path stroke-width="4.4" d="M22 29 18.5 36.5 19 43M26 29l4 7.5L29.5 43"/>
         <path stroke-width="3.2" d="M21 20.5 15.5 13 14 7M27 20.5 32.5 13 34 7"/>
         <path stroke-width="2.2" d="M8 6.5 40 5l4 3"/>
         <path stroke-width="2" d="M15.5 44h6.5M27 44h6.5"/>
       </g>`,
};

let spriteReady = false;
/** Adds the shared suit and leaf symbols to the page once. */
export function ensureSprite() {
  if (spriteReady || typeof document === 'undefined') return;
  spriteReady = true;
  const div = document.createElement('div');
  div.setAttribute('aria-hidden', 'true');
  div.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  div.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${(Object.keys(SUIT_PATHS) as Suit[])
    .map((s) => `<symbol id="suit-${s}" viewBox="0 0 24 24">${SUIT_PATHS[s]}</symbol>`)
    .join('')}<symbol id="leaf" viewBox="0 0 24 24"><path d="${MAPLE_LEAF}"/></symbol></svg>`;
  document.body.prepend(div);
}

/** A suit icon that takes the current text colour. */
export function suitIcon(s: Suit, cls = ''): string {
  ensureSprite();
  return `<svg class="si ${cls}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="#suit-${s}"/></svg>`;
}

/** Pip positions (percent of the pip area) for 6 to 10, laid out like a printed deck. */
const PIPS: Record<number, [number, number][]> = {
  6: [[25, 12], [75, 12], [25, 50], [75, 50], [25, 88], [75, 88]],
  7: [[25, 12], [75, 12], [50, 31], [25, 50], [75, 50], [25, 88], [75, 88]],
  8: [[25, 12], [75, 12], [50, 31], [25, 50], [75, 50], [50, 69], [25, 88], [75, 88]],
  9: [[25, 10], [75, 10], [25, 37], [75, 37], [50, 50], [25, 63], [75, 63], [25, 90], [75, 90]],
  10: [[25, 10], [75, 10], [50, 23], [25, 37], [75, 37], [25, 63], [75, 63], [50, 77], [25, 90], [75, 90]],
};

export function cardFaceHtml(c: Card): string {
  ensureSprite();
  const r = rankLabel(c.rank);
  const idx = (cls: string) => `<div class="cf-idx ${cls}"><span class="cf-r">${r}</span>${suitIcon(c.suit, 'cf-s')}</div>`;
  const corners = `${idx('')}${idx('cf-flip')}`;
  if (c.rank === 14) {
    return `${corners}<div class="cf-ace classic-only" aria-hidden="true">${suitIcon(c.suit)}</div>
      <div class="cf-ace hockey-only" aria-hidden="true"><svg class="leaf" viewBox="0 0 24 24" fill="currentColor"><use href="#leaf"/></svg>${suitIcon(c.suit, 'leaf-suit')}</div>`;
  }
  if (c.rank >= 11) {
    const k = c.rank as 11 | 12 | 13;
    return `${corners}<div class="cf-court" aria-hidden="true">
      <svg class="cf-emblem classic-only" viewBox="0 0 48 48" fill="currentColor">${CLASSIC_COURT[k]}</svg>
      <svg class="cf-emblem hockey-only" viewBox="3 1 42 46" fill="currentColor">${HOCKEY_COURT[k]}</svg>
      ${suitIcon(c.suit, 'cf-court-suit')}
    </div>`;
  }
  const pips = PIPS[c.rank]
    .map(([x, y]) => `<span class="cf-pip${y > 52 ? ' flip' : ''}" style="left:${x}%;top:${y}%">${suitIcon(c.suit)}</span>`)
    .join('');
  return `${corners}<div class="cf-pips" aria-hidden="true">${pips}</div>`;
}

/** Class that colours a card by suit. */
export function suitClass(c: Card): string {
  return `suit-${c.suit}`;
}

const COURT: Record<number, string> = { 11: 'Jack', 12: 'Queen', 13: 'King' };
export function cardTitle(c: Card): string {
  return c.rank >= 11 && c.rank <= 13 ? `${COURT[c.rank]} of ${suitWord(c)}` : cardLabel(c);
}
function suitWord(c: Card) {
  return { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' }[c.suit];
}
