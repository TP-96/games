import './style.css';
import {
  Action,
  Card,
  GameEvent,
  GameState,
  RANKS,
  SUIT_NAME,
  SUIT_SYMBOL,
  Variant,
  attackersInOrder,
  cardId,
  cardLabel,
  createDeck,
  createRng,
  describeAction,
  isRed,
  legalActions,
  newGame,
  nextToAct,
  rankLabel,
  sameCard,
  sortHand,
  stepAction,
} from '../engine';
import { Difficulty, chooseAction } from '../ai/ai';

// ------------------------------------------------------------------ settings & stats

type Theme = 'system' | 'light' | 'dark';
type Speed = 'relaxed' | 'normal' | 'fast';
interface Settings {
  opponents: number;
  variant: Variant;
  difficulty: Difficulty;
  firstBoutLimitFive: boolean;
  theme: Theme;
  speed: Speed;
}
interface Stats { played: number; won: number; lost: number; draws: number }

const SETTINGS_KEY = 'durak.settings';
const STATS_KEY = 'durak.stats';
const DEFAULT_SETTINGS: Settings = {
  opponents: 1,
  variant: 'podkidnoy',
  difficulty: 'normal',
  firstBoutLimitFive: true,
  theme: 'system',
  speed: 'normal',
};

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
}

const params = new URLSearchParams(location.search);
let settings: Settings = load(SETTINGS_KEY, DEFAULT_SETTINGS);
let stats: Stats = load(STATS_KEY, { played: 0, won: 0, lost: 0, draws: 0 });

const SPEED = {
  relaxed: { anim: 520, think: 1000, settle: 1000, deal: 85 },
  normal: { anim: 420, think: 650, settle: 750, deal: 65 },
  fast: { anim: 260, think: 320, settle: 450, deal: 40 },
} as const;
function speed() {
  // ?speed=test makes the automated browser test fast.
  if (params.get('speed') === 'test') return { anim: 30, think: 20, settle: 40, deal: 2 };
  return SPEED[settings.speed];
}

// ------------------------------------------------------------------ DOM

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const board = $('board');
const cardsLayer = $('cards');
const seatsLayer = $('seats');
const statusEl = $('status');
const toastEl = $('toast');
const btnTake = $<HTMLButtonElement>('btnTake');
const btnDone = $<HTMLButtonElement>('btnDone');
const btnTransfer = $<HTMLButtonElement>('btnTransfer');
const deckLabel = $('deckLabel');
const discardLabel = $('discardLabel');
const trumpChip = $('trumpChip');

const HUMAN = 0;
const BOT_NAMES = ['Anya', 'Boris', 'Vera', 'Gleb', 'Dasha'];

// ------------------------------------------------------------------ game state

let state: GameState;
let shown: GameState; // what is currently rendered (may be an intermediate "placed" state)
let rng = createRng(Date.now());
let busy = false; // true while the table is settling after a bout
let botTimer: number | undefined;
let selected: Card | null = null;
let gameId = 0;
let resultRecorded = false;

function startGame() {
  gameId++;
  clearTimeout(botTimer);
  busy = false;
  selected = null;
  resultRecorded = false;
  const seedParam = params.get('seed');
  const seed = seedParam ? Number(seedParam) + gameId - 1 : (Date.now() ^ (Math.random() * 1e9)) >>> 0;
  rng = createRng(seed ^ 0x9e3779b9);
  const n = settings.opponents + 1;
  state = newGame(
    {
      playerCount: n,
      variant: settings.variant,
      firstBoutLimitFive: settings.firstBoutLimitFive,
      names: ['You', ...BOT_NAMES.slice(0, n - 1)],
    },
    seed,
  );
  // Put every card on the deck, face down, without animation; then deal.
  resetCardsToDeck();
  shown = state;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      render(state, { deal: true });
      const dealTime = 36 * speed().deal + speed().anim;
      const id = gameId;
      busy = true;
      setTimeout(() => {
        if (id !== gameId) return;
        busy = false;
        const lead = state.players[state.attacker];
        toast(state.attacker === HUMAN ? 'You lead' : `${lead.name} leads`);
        afterChange();
      }, dealTime);
    }),
  );
}

// ------------------------------------------------------------------ layout

interface Slot { x: number; y: number; r: number; s: number; z: number; up: boolean; delay?: number; flat?: boolean }

const cardEls = new Map<string, HTMLButtonElement>();

function cardSize() {
  const W = board.clientWidth;
  const H = board.clientHeight;
  const cw = Math.round(Math.max(44, Math.min(104, W / 8.2, H / 6.2)));
  return { W, H, cw, ch: Math.round(cw * 1.42) };
}

function makeCardEl(c: Card): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'card down' + (isRed(c.suit) ? ' red' : '');
  el.dataset.id = cardId(c);
  el.setAttribute('aria-label', cardLabel(c));
  el.tabIndex = -1;
  const r = rankLabel(c.rank);
  const s = SUIT_SYMBOL[c.suit];
  const face = c.rank >= 11 && c.rank <= 13
    ? `<div class="pip face-card"><span>${r}<small>${s}</small></span></div>`
    : `<div class="pip">${s}</div>`;
  el.innerHTML = `<div class="lift"><div class="inner">
    <div class="face front"><div class="idx tl"><span class="r">${r}</span><span class="s">${s}</span></div>${face}
    <div class="idx br"><span class="r">${r}</span><span class="s">${s}</span></div></div>
    <div class="face back"></div></div></div>`;
  el.addEventListener('click', () => onCardClick(c));
  return el;
}

function resetCardsToDeck() {
  cardsLayer.classList.add('no-anim');
  if (cardEls.size === 0) for (const c of createDeck()) {
    const el = makeCardEl(c);
    cardEls.set(cardId(c), el);
    cardsLayer.appendChild(el);
  }
  const { cw, ch } = cardSize();
  board.style.setProperty('--cw', `${cw}px`);
  board.style.setProperty('--ch', `${ch}px`);
  const deckPos = pilePositions().deck;
  let i = 0;
  for (const el of cardEls.values()) {
    el.classList.add('down');
    el.classList.remove('mine', 'playable', 'selected', 'target', 'dim');
    el.style.transitionDelay = '0ms';
    el.style.transform = `translate(${deckPos.x - i * 0.15}px, ${deckPos.y - i * 0.25}px)`;
    el.style.zIndex = String(10 + i);
    el.style.opacity = '1';
    i++;
  }
  void cardsLayer.offsetWidth;
  cardsLayer.classList.remove('no-anim');
}

function pilePositions() {
  const { W, H, cw, ch } = cardSize();
  const midY = H * 0.47 - ch / 2;
  const pad = Math.max(10, cw * 0.25);
  return {
    deck: { x: pad + ch * 0.12, y: midY },
    trump: { x: pad + ch * 0.12 + cw * 0.55, y: midY },
    discard: { x: W - pad - cw - cw * 0.1, y: midY },
  };
}

function opponentAnchors(n: number) {
  // Opponents sit along the top edge, ordered clockwise (left to right) from the human.
  const { W } = cardSize();
  const opp = n - 1;
  const res: { x: number; y: number }[] = [];
  for (let k = 0; k < opp; k++) res.push({ x: (W * (k + 1)) / (opp + 1), y: 10 });
  return res;
}

function computeLayout(s: GameState, opts: { deal?: boolean; drawDelays?: Map<string, number> }) {
  const { W, H, cw, ch } = cardSize();
  board.style.setProperty('--cw', `${cw}px`);
  board.style.setProperty('--ch', `${ch}px`);
  const slots = new Map<string, Slot>();
  const piles = pilePositions();
  const n = s.players.length;
  const anchors = opponentAnchors(n);
  const sp = speed();

  // Deck (index 0 = trump card, visible under the stock).
  s.deck.forEach((c, i) => {
    if (i === 0) {
      slots.set(cardId(c), { x: piles.trump.x, y: piles.trump.y, r: 90, s: 1, z: 5, up: true });
    } else {
      // Only the top cards of a pile cast a shadow, so tall piles don't turn into a dark blob.
      slots.set(cardId(c), { x: piles.deck.x - i * 0.15, y: piles.deck.y - i * 0.25, r: 0, s: 1, z: 10 + i, up: false, flat: i < s.deck.length - 2 });
    }
  });

  // Discard: face down, softly scattered.
  s.discard.forEach((c, i) => {
    const h = hash(cardId(c));
    slots.set(cardId(c), {
      x: piles.discard.x + ((h % 9) - 4),
      y: piles.discard.y + (((h >> 4) % 9) - 4),
      r: ((h >> 8) % 31) - 15,
      s: 1,
      z: 10 + i,
      up: false,
      flat: i < s.discard.length - 4,
    });
  });

  // Opponent hands: small, face-down fans under the seat label.
  const smallScale = Math.max(0.42, Math.min(0.6, 260 / (W + 1) + 0.25));
  for (let p = 1; p < n; p++) {
    const hand = s.players[p].hand;
    const a = anchors[p - 1];
    const span = Math.min(W / (n - 1) - 20, cw * 2.6);
    const step = hand.length > 1 ? Math.min(cw * smallScale * 0.35, span / (hand.length - 1)) : 0;
    const total = step * (hand.length - 1);
    hand.forEach((c, i) => {
      const t = hand.length > 1 ? i / (hand.length - 1) - 0.5 : 0;
      slots.set(cardId(c), {
        x: a.x - cw / 2 - total / 2 + i * step,
        y: a.y + 30 - (ch * (1 - smallScale)) / 2 + Math.abs(t) * 6,
        r: t * 14,
        s: smallScale,
        z: 100 + i,
        up: false,
      });
    });
  }

  // Human hand: sorted, fanned along the bottom.
  const mine = sortHand(s.players[HUMAN].hand, s.trumpSuit);
  const avail = W - 24;
  const natural = cw * 0.82;
  const step = mine.length > 1 ? Math.min(natural, (avail - cw) / (mine.length - 1)) : 0;
  const total = step * (mine.length - 1);
  mine.forEach((c, i) => {
    const t = mine.length > 1 ? i / (mine.length - 1) - 0.5 : 0;
    const arc = Math.min(1, mine.length / 8);
    slots.set(cardId(c), {
      x: W / 2 - cw / 2 - total / 2 + i * step,
      y: H - ch - 24 + t * t * 22 * arc,
      r: t * 10 * arc,
      s: 1,
      z: 300 + i,
      up: true,
    });
  });

  // Table: up to 6 pairs; one row if there's room, otherwise two rows of three.
  const pairW = cw * 1.32;
  // The trump card lies sideways under the stock, so it reaches ch/2 either side of its centre.
  const tableLeft = piles.trump.x + cw / 2 + ch / 2 + 6;
  const tableRight = piles.discard.x - 10;
  const room = tableRight - tableLeft;
  const fit = Math.max(1, Math.floor(room / pairW));
  const cols = Math.max(1, Math.min(s.table.length, s.table.length > fit ? Math.min(fit, Math.ceil(s.table.length / Math.ceil(s.table.length / fit))) : fit));
  const tableMid = (tableLeft + tableRight) / 2;
  const rows = Math.ceil(s.table.length / cols);
  const topBand = 30 + ch * smallScale + 18;
  const bottomBand = H - ch - 24;
  const areaMid = (topBand + bottomBand) / 2;
  const rowH = ch * 1.12;
  s.table.forEach((pair, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const rowCount = Math.min(cols, s.table.length - row * cols);
    const x = tableMid - (rowCount * pairW) / 2 + col * pairW + (pairW - cw * 1.22) / 2;
    const y = areaMid - (rows * rowH) / 2 + row * rowH - ch * 0.08;
    const h = hash(cardId(pair.attack));
    slots.set(cardId(pair.attack), { x, y, r: ((h % 7) - 3), s: 1, z: 600 + i * 2, up: true });
    if (pair.defense) {
      slots.set(cardId(pair.defense), { x: x + cw * 0.22, y: y + ch * 0.16, r: 6 + ((h >> 3) % 5), s: 1, z: 601 + i * 2, up: true });
    }
  });

  if (opts.deal) {
    // Round-robin deal order for the opening animation.
    for (let r = 0; r < 6; r++) {
      for (let p = 0; p < n; p++) {
        const c = s.players[p].hand[r];
        const slot = c && slots.get(cardId(c));
        if (slot) slot.delay = (r * n + p) * sp.deal;
      }
    }
  }
  if (opts.drawDelays) for (const [id, d] of opts.drawDelays) { const sl = slots.get(id); if (sl) sl.delay = d; }

  return { slots, anchors, piles, cw, ch, W, H, smallScale, topBand };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ------------------------------------------------------------------ rendering

function drawDelaysFrom(prev: GameState, next: GameState, events: GameEvent[]): Map<string, number> {
  const res = new Map<string, number>();
  let k = 0;
  const sp = speed();
  const prevDeck = new Set(prev.deck.map(cardId));
  for (const e of events) {
    if (e.kind !== 'draw') continue;
    const hand = next.players[e.player].hand;
    for (const c of hand.slice(hand.length - e.count)) {
      if (prevDeck.has(cardId(c))) res.set(cardId(c), sp.anim * 0.4 + k++ * sp.deal * 1.6);
    }
  }
  return res;
}

function render(s: GameState, opts: { deal?: boolean; drawDelays?: Map<string, number> } = {}) {
  shown = s;
  board.style.setProperty('--dur', `${speed().anim}ms`);
  document.documentElement.style.setProperty('--dur', `${speed().anim}ms`);
  const L = computeLayout(s, opts);
  const legal = s === state ? legalActions(s, HUMAN) : [];
  const playable = new Set<string>();
  for (const a of legal) if ('card' in a) playable.add(cardId(a.card));
  if (selected && !playable.has(cardId(selected))) selected = null;

  const targets = new Set<number>();
  if (selected) for (const a of legal) if (a.type === 'defend' && sameCard(a.card, selected)) targets.add(a.target);

  for (const [id, el] of cardEls) {
    const slot = L.slots.get(id);
    if (!slot) continue;
    const prevZ = Number(el.style.zIndex || 0);
    el.style.transitionDelay = `${slot.delay ?? 0}ms`;
    el.style.transform = `translate(${slot.x}px, ${slot.y}px) rotate(${slot.r}deg) scale(${slot.s})`;
    // Raise cards while they travel so they never slide under the hand.
    el.style.zIndex = String(slot.z > prevZ ? slot.z : slot.z);
    el.classList.toggle('down', !slot.up);
    el.classList.toggle('flat', !!slot.flat);
    const isMine = s.players[HUMAN].hand.some((c) => cardId(c) === id);
    el.classList.toggle('mine', isMine);
    el.classList.toggle('playable', isMine && playable.has(id) && !busy);
    el.classList.toggle('dim', isMine && legal.length > 0 && !playable.has(id));
    el.classList.toggle('selected', !!selected && cardId(selected) === id);
    el.tabIndex = isMine && playable.has(id) ? 0 : -1;
    el.classList.remove('target');
  }
  s.table.forEach((pair, i) => {
    if (targets.has(i)) cardEls.get(cardId(pair.attack))?.classList.add('target');
  });

  toastEl.style.top = `${L.topBand + 24}px`;
  renderSeats(s, L);
  renderPiles(s, L);
  renderControls(s, legal);
}

function renderSeats(s: GameState, L: ReturnType<typeof computeLayout>) {
  const n = s.players.length;
  const actor = s === state ? nextToAct(s) : null;
  let html = '';
  seatsLayer.classList.toggle('compact', n > 1 && L.W / (n - 1) < 240);
  for (let p = 0; p < n; p++) {
    const pl = s.players[p];
    const pos = p === HUMAN ? { x: L.W / 2, y: L.H - L.ch - 80 } : L.anchors[p - 1];
    const role = s.status !== 'playing' ? '' : p === s.attacker ? 'Attacking' : p === s.defender ? (s.taking ? 'Taking' : 'Defending') : attackersInOrder(s).includes(p) ? 'Throw-in' : '';
    const cls = ['seat', p === s.attacker ? 'attacker' : '', p === s.defender ? 'defender' : '', pl.out ? 'out' : '', actor === p && !busy ? 'active' : ''].join(' ');
    const doneMark = s.passed.includes(p) ? ' · done' : '';
    const thinking = actor === p && p !== HUMAN && !busy ? '<span class="dots"><i></i><i></i><i></i></span>' : '';
    const label = pl.out ? 'safe ✓' : `${pl.hand.length}<span class="unit"> card${pl.hand.length === 1 ? '' : 's'}</span>`;
    if (p === HUMAN && s.status === 'playing' && !pl.out) {
      if (!role) continue;
      html += `<div class="${cls} me" style="left:${pos.x}px;top:${pos.y}px;"><span class="role">${role}${doneMark}</span></div>`;
      continue;
    }
    html += `<div class="${cls}" style="left:${pos.x}px;top:${pos.y}px;" data-seat="${p}">
      <span class="avatar">${pl.name[0]}</span><span class="name">${pl.name}</span>
      <span class="count">${label}</span>${role ? `<span class="role">${role}${doneMark}</span>` : ''}${thinking}</div>`;
  }
  seatsLayer.innerHTML = html;
}

function renderPiles(s: GameState, L: ReturnType<typeof computeLayout>) {
  const deckN = s.deck.length;
  deckLabel.textContent = deckN > 0 ? `${deckN} left` : 'stock empty';
  deckLabel.style.left = `${L.piles.deck.x + L.cw / 2 + L.cw * 0.25}px`;
  deckLabel.style.top = `${L.piles.deck.y + L.ch + 10}px`;
  discardLabel.textContent = s.discard.length > 0 ? `${s.discard.length} discarded` : '';
  discardLabel.style.left = `${L.piles.discard.x + L.cw / 2}px`;
  discardLabel.style.top = `${L.piles.discard.y + L.ch + 10}px`;
  const t = s.trumpSuit;
  trumpChip.innerHTML = `<span class="lbl">Trump</span> <b class="${isRed(t) ? 'red' : ''}">${SUIT_SYMBOL[t]}</b> <span class="lbl">${SUIT_NAME[t]}</span>`;
}

function renderControls(s: GameState, legal: Action[]) {
  const canTake = legal.some((a) => a.type === 'take');
  const canPass = legal.some((a) => a.type === 'pass');
  const canTransferSel = !!selected && legal.some((a) => a.type === 'transfer' && sameCard(a.card, selected!));
  btnTake.hidden = !canTake || busy;
  btnDone.hidden = !canPass || busy;
  btnTransfer.hidden = !canTransferSel || busy;
  btnDone.textContent = s.taking ? 'Done' : 'Bito';
  btnDone.title = s.taking ? 'Let the defender pick up' : 'Nothing more to throw in';
  statusEl.innerHTML = statusText(s, legal);
}

function statusText(s: GameState, legal: Action[]): string {
  if (s.status === 'finished') {
    if (s.loser === null) return '<b>Draw.</b> Everyone got rid of their cards.';
    return s.loser === HUMAN ? '<b>You are the durak.</b> Better luck next time.' : `<b>${s.players[s.loser].name} is the durak.</b> You win!`;
  }
  if (busy) return '';
  const me = s.players[HUMAN];
  if (me.out) return '<b>You are safe!</b> Watching the others finish…';
  const actor = nextToAct(s);
  const defName = s.players[s.defender].name;
  if (s.defender === HUMAN) {
    if (s.taking) return 'You are picking up. Waiting for throw-ins…';
    if (legal.some((a) => a.type === 'defend' || a.type === 'transfer')) {
      if (selected) return 'Click the highlighted attack card to beat it' + (legal.some((a) => a.type === 'transfer') ? ', or <b>Transfer</b>.' : '.');
      return '<b>Defend:</b> beat each card, or <b>Take</b>.';
    }
    if (legal.some((a) => a.type === 'take')) return "You can't beat that. <b>Take</b> the cards.";
    return `Waiting for ${actor !== null ? s.players[actor].name : 'attackers'}…`;
  }
  if (s.table.length === 0 && s.attacker === HUMAN) return `<b>Your attack.</b> Play any card at ${defName}.`;
  const attacks = legal.filter((a) => a.type === 'attack');
  if (attacks.length > 0 && legal.some((a) => a.type === 'pass')) {
    return s.taking ? `${defName} is taking. Throw in more, or <b>Done</b>.` : 'All beaten. Throw in a matching card, or <b>Bito</b>.';
  }
  if (attacks.length > 0) return `You may throw in matching cards while ${defName} defends.`;
  if (actor !== null) return `${s.players[actor].name} is ${actor === s.defender ? 'defending' : 'thinking'}…`;
  return '';
}

let toastTimer: number | undefined;
function toast(msg: string) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 1300);
}

// ------------------------------------------------------------------ game flow

function act(action: Action) {
  if (busy || state.status !== 'playing') return;
  const prev = state;
  let step;
  try {
    step = stepAction(prev, action);
  } catch (e) {
    console.warn(e);
    return;
  }
  selected = null;
  clearTimeout(botTimer);
  state = step.final;
  const boutEnded = step.final.events.some((e) => e.kind === 'boutEnd');
  if (action.type === 'take') toast(action.player === HUMAN ? 'You pick up' : `${prev.players[action.player].name} takes`);
  if (action.type === 'transfer') toast(`${prev.players[action.player].name === 'You' ? 'You transfer' : prev.players[action.player].name + ' transfers'}`);

  if (!boutEnded) {
    render(state);
    afterChange();
    return;
  }
  // Show the last card landing, pause, then sweep the table.
  busy = true;
  render(step.placed);
  const id = gameId;
  setTimeout(() => {
    if (id !== gameId) return;
    const be = state.events.find((e) => e.kind === 'boutEnd');
    if (be && be.kind === 'boutEnd') {
      const who = be.defender === HUMAN ? 'You' : state.players[be.defender].name;
      toast(be.result === 'beaten' ? 'Bito' : `${who} picked up ${be.cards.length}`);
    }
    busy = false;
    render(state, { drawDelays: drawDelaysFrom(prev, state, state.events) });
    const draws = state.events.filter((e) => e.kind === 'draw').reduce((n, e) => n + (e.kind === 'draw' ? e.count : 0), 0);
    const wait = speed().anim + draws * speed().deal * 1.6;
    busy = true;
    setTimeout(() => {
      if (id !== gameId) return;
      busy = false;
      render(state);
      afterChange();
    }, wait);
  }, speed().settle);
}

function afterChange() {
  if (state.status === 'finished') return onGameOver();
  const actor = nextToAct(state);
  if (actor === null || actor === HUMAN) return;
  const id = gameId;
  botTimer = window.setTimeout(() => {
    if (id !== gameId || busy) return;
    const a = nextToAct(state);
    if (a === null || a === HUMAN) return;
    const choice = chooseAction(state, a, settings.difficulty, rng);
    if (choice) {
      announce(describeAction(state, choice));
      act(choice);
    }
  }, speed().think * (state.players[HUMAN].out ? 0.6 : 1));
}

function announce(text: string) {
  board.setAttribute('aria-label', text);
}

function onCardClick(c: Card) {
  if (busy || state.status !== 'playing') return;
  if (!state.players[HUMAN].hand.some((h) => sameCard(h, c))) {
    // Clicking a table card selects the defence target.
    if (selected) {
      const idx = state.table.findIndex((p) => sameCard(p.attack, c));
      const a = legalActions(state, HUMAN).find((x) => x.type === 'defend' && sameCard(x.card, selected!) && x.target === idx);
      if (a) act(a);
    }
    return;
  }
  const options = legalActions(state, HUMAN).filter((a) => 'card' in a && sameCard(a.card, c));
  if (options.length === 0) return;
  if (options.length === 1) return act(options[0]);
  // Several possibilities (defend different cards, or transfer): select and let the player choose.
  selected = selected && sameCard(selected, c) ? null : c;
  render(state);
}

function onGameOver() {
  if (resultRecorded) return;
  resultRecorded = true;
  stats.played++;
  if (state.loser === null) stats.draws++;
  else if (state.loser === HUMAN) stats.lost++;
  else stats.won++;
  save(STATS_KEY, stats);
  render(state);
  const won = state.loser !== HUMAN && state.loser !== null;
  const title = state.loser === null ? 'Draw' : won ? 'You win!' : 'You are the durak';
  $('overEmoji').textContent = state.loser === null ? '🤝' : won ? '🏆' : '🃏';
  $('overTitle').textContent = title;
  $('overText').textContent = state.loser === null
    ? 'Everyone ran out of cards at the same time.'
    : won
      ? `${state.players[state.loser!].name} was left holding the cards.`
      : 'You were left holding the cards.';
  $('overStats').innerHTML = `<div><b>${stats.played}</b><span>played</span></div><div><b>${stats.won}</b><span>won</span></div><div><b>${stats.lost}</b><span>durak</span></div>`;
  setTimeout(() => $<HTMLDialogElement>('dlgOver').showModal(), 600);
}

// ------------------------------------------------------------------ controls

btnTake.addEventListener('click', () => act({ type: 'take', player: HUMAN }));
btnDone.addEventListener('click', () => act({ type: 'pass', player: HUMAN }));
btnTransfer.addEventListener('click', () => selected && act({ type: 'transfer', player: HUMAN, card: selected }));
$('btnNew').addEventListener('click', () => startGame());
$('btnRules').addEventListener('click', () => $<HTMLDialogElement>('dlgRules').showModal());
$('btnAgain').addEventListener('click', () => setTimeout(startGame, 50));

const dlgSettings = $<HTMLDialogElement>('dlgSettings');
const form = $<HTMLFormElement>('settingsForm');
$('btnSettings').addEventListener('click', () => {
  (form.elements.namedItem('opponents') as HTMLSelectElement).value = String(settings.opponents);
  (form.elements.namedItem('variant') as HTMLSelectElement).value = settings.variant;
  (form.elements.namedItem('difficulty') as HTMLSelectElement).value = settings.difficulty;
  (form.elements.namedItem('speed') as HTMLSelectElement).value = settings.speed;
  (form.elements.namedItem('firstBoutLimitFive') as HTMLInputElement).checked = settings.firstBoutLimitFive;
  dlgSettings.showModal();
});
dlgSettings.addEventListener('close', () => {
  if (dlgSettings.returnValue !== 'save') return;
  const next: Settings = {
    ...settings,
    opponents: Number((form.elements.namedItem('opponents') as HTMLSelectElement).value),
    variant: (form.elements.namedItem('variant') as HTMLSelectElement).value as Variant,
    difficulty: (form.elements.namedItem('difficulty') as HTMLSelectElement).value as Difficulty,
    speed: (form.elements.namedItem('speed') as HTMLSelectElement).value as Speed,
    firstBoutLimitFive: (form.elements.namedItem('firstBoutLimitFive') as HTMLInputElement).checked,
  };
  const restart = next.opponents !== settings.opponents || next.variant !== settings.variant || next.firstBoutLimitFive !== settings.firstBoutLimitFive;
  settings = next;
  save(SETTINGS_KEY, settings);
  if (restart) startGame();
  else render(state);
});

const btnTheme = $('btnTheme');
const svg = (body: string) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const THEME_ICONS: Record<Theme, string> = {
  light: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  dark: svg('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  system: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17A8.5 8.5 0 0 0 12 3.5z" fill="currentColor"/>'),
};
function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  btnTheme.innerHTML = THEME_ICONS[settings.theme];
  btnTheme.title = `Theme: ${settings.theme}`;
}
btnTheme.addEventListener('click', () => {
  settings.theme = settings.theme === 'system' ? 'light' : settings.theme === 'light' ? 'dark' : 'system';
  save(SETTINGS_KEY, settings);
  applyTheme();
});

// Keyboard: Enter/space on a focused card plays it (native button); T = take, D/B = done.
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 't' && !btnTake.hidden) btnTake.click();
  else if ((e.key === 'd' || e.key === 'b') && !btnDone.hidden) btnDone.click();
  else if (e.key === 'Escape' && selected) { selected = null; render(state); }
});

let resizeRaf = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    cardsLayer.classList.add('no-anim');
    render(shown);
    void cardsLayer.offsetWidth;
    cardsLayer.classList.remove('no-anim');
  });
});

// Hooks for the automated browser test.
declare global { interface Window { __durak: unknown } }
window.__durak = {
  state: () => state,
  busy: () => busy,
  ranks: RANKS,
};

applyTheme();
startGame();
