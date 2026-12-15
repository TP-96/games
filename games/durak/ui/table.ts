import './cards.css';
import './table.css';
import { Card, SUIT_NAME, cardId, sameCard, sortHand } from '../engine/cards.js';
import type { Action, TablePair } from '../engine/game.js';
import type { DurakView } from '../module.js';
import type { WireStep } from '../../../platform/types.js';
import { cardFaceHtml, cardTitle, suitClass, suitIcon } from './cardface.js';

export interface SeatMeta {
  bot: boolean;
  online: boolean;
}
export interface TableMeta {
  deadline: number | null;
  away: boolean[];
  seats: SeatMeta[];
  /** Server clock minus local clock, for the turn timer. */
  clockOffset: number;
}
export interface TableOptions {
  send(action: Action): void;
  speed(): Speed;
}
export interface Speed {
  anim: number;
  think: number;
  settle: number;
  deal: number;
}

interface Slot {
  x: number;
  y: number;
  r: number;
  s: number;
  z: number;
  up: boolean;
  card?: Card;
  flat?: boolean;
}
type Pt = { x: number; y: number };

/**
 * The Durak table. It only ever sees one player's view (hidden cards are placeholders), and
 * animates between views: cards travel between hands, table, stock and discard, flipping as they go.
 */
export class DurakTable {
  readonly el: HTMLElement;
  private board: HTMLElement;
  private layer: HTMLElement;
  private seatsEl: HTMLElement;
  private statusEl: HTMLElement;
  private buttonsEl: HTMLElement;
  private toastEl: HTMLElement;
  private deckLabel: HTMLElement;
  private discardLabel: HTMLElement;
  private trumpEl: HTMLElement;
  private els = new Map<string, HTMLElement>();
  private view: DurakView | null = null;
  private meta: TableMeta = { deadline: null, away: [], seats: [], clockOffset: 0 };
  private pending: ({ kind: 'sync'; view: DurakView; deal: boolean } | { kind: 'step'; step: WireStep<DurakView> })[] = [];
  private running = false;
  private selected: Card | null = null;
  private timerRaf = 0;
  private destroyed = false;
  private resizeObs: ResizeObserver;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set while actions are animating; the player cannot act until the table has caught up. */
  busy = false;
  onIdle: (() => void) | null = null;

  constructor(private opts: TableOptions) {
    this.el = document.createElement('div');
    this.el.className = 'durak';
    this.el.innerHTML = `
      <div class="dk-board" data-testid="board">
        <div class="dk-seats"></div>
        <div class="dk-pile-label dk-deck-label"></div>
        <div class="dk-pile-label dk-discard-label"></div>
        <div class="dk-cards"></div>
        <div class="dk-toast" role="status"></div>
      </div>
      <div class="dk-bar">
        <div class="dk-trump"></div>
        <div class="dk-status" aria-live="polite"></div>
        <div class="dk-buttons"></div>
      </div>`;
    this.board = this.el.querySelector('.dk-board')!;
    this.layer = this.el.querySelector('.dk-cards')!;
    this.seatsEl = this.el.querySelector('.dk-seats')!;
    this.statusEl = this.el.querySelector('.dk-status')!;
    this.buttonsEl = this.el.querySelector('.dk-buttons')!;
    this.toastEl = this.el.querySelector('.dk-toast')!;
    this.deckLabel = this.el.querySelector('.dk-deck-label')!;
    this.discardLabel = this.el.querySelector('.dk-discard-label')!;
    this.trumpEl = this.el.querySelector('.dk-trump')!;
    this.buttonsEl.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || this.busy) return;
      const v = this.view;
      if (!v || v.you === null) return;
      if (b.dataset.act === 'take') this.send({ type: 'take', player: v.you });
      if (b.dataset.act === 'pass') this.send({ type: 'pass', player: v.you });
      if (b.dataset.act === 'transfer' && this.selected) this.send({ type: 'transfer', player: v.you, card: this.selected });
    });
    this.layer.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('.dk-card');
      if (card?.dataset.id) this.onCardClick(card.dataset.id);
    });
    this.resizeObs = new ResizeObserver(() => {
      if (!this.view) return;
      this.layer.classList.add('no-anim');
      this.render(this.view, null);
      void this.layer.offsetWidth;
      this.layer.classList.remove('no-anim');
    });
    this.resizeObs.observe(this.board);
    document.addEventListener('keydown', this.onKey);
    this.tickTimer();
  }

  destroy() {
    this.destroyed = true;
    this.resizeObs.disconnect();
    cancelAnimationFrame(this.timerRaf);
    document.removeEventListener('keydown', this.onKey);
    this.el.remove();
  }

  // ---------------------------------------------------------------- feeding views

  /** Replace everything with this view (on join, reconnect or a new game). */
  sync(view: DurakView, meta: Partial<TableMeta>, fresh: boolean) {
    this.setMeta(meta);
    this.pending = [{ kind: 'sync', view, deal: fresh }];
    this.pump(true);
  }

  steps(steps: WireStep<DurakView>[], meta: Partial<TableMeta>) {
    for (const step of steps) this.pending.push({ kind: 'step', step });
    this.setMeta(meta);
    this.pump(false);
  }

  setMeta(meta: Partial<TableMeta>) {
    this.meta = { ...this.meta, ...meta };
    if (this.view && !this.running) this.renderChrome(this.view);
  }

  get currentView() {
    return this.view;
  }

  private send(a: Action) {
    this.selected = null;
    // Lock input until the server answers with the resulting step.
    this.busy = true;
    this.renderChrome(this.view!);
    this.opts.send(a);
    setTimeout(() => {
      // If the move was refused, unlock again.
      if (this.busy && !this.running && this.pending.length === 0) {
        this.busy = false;
        if (this.view) this.render(this.view, null);
      }
    }, 2500);
  }

  /** Clear an input lock after a refused move. */
  unlock() {
    if (!this.running && this.pending.length === 0) {
      this.busy = false;
      if (this.view) this.render(this.view, null);
    }
  }

  private async pump(restart: boolean) {
    // A running loop picks up whatever was queued (a sync replaces the queue).
    void restart;
    if (this.running) return;
    this.running = true;
    this.busy = true;
    while (this.pending.length && !this.destroyed) {
      const item = this.pending.shift()!;
      if (item.kind === 'sync') {
        const prev = this.view;
        if (item.deal) this.resetToDeck(item.view);
        this.render(item.view, item.deal ? { deal: true } : prev ? { prev } : null);
        if (item.deal) {
          const n = item.view.players.length;
          this.toast(item.view.attacker === item.view.you ? 'You lead' : `${item.view.players[item.view.attacker].name} leads`);
          await this.wait(this.opts.speed().anim + 6 * n * this.opts.speed().deal);
        }
        continue;
      }
      const { step } = item;
      const prev = this.view!;
      const sp = this.opts.speed();
      const mine = step.seat === prev.you;
      if (!mine) await this.wait(step.auto ? sp.think : Math.min(180, sp.think));
      this.announce(prev, step);
      if (step.placed) {
        this.render(step.placed, { prev });
        await this.wait(sp.anim + sp.settle);
        const br = step.final.boutResult;
        if (br) this.toast(br.result === 'beaten' ? 'Beaten off' : `${br.defender === prev.you ? 'You' : prev.players[br.defender].name} picked up ${br.count}`);
        this.render(step.final, { prev: step.placed });
        await this.wait(sp.anim + 8 * sp.deal);
      } else {
        this.render(step.final, { prev });
        await this.wait(Math.min(sp.anim, 260));
      }
    }
    this.running = false;
    this.busy = false;
    if (this.view && !this.destroyed) this.render(this.view, null);
    this.onIdle?.();
  }

  private announce(prev: DurakView, step: WireStep<DurakView>) {
    const a = step.action as Action;
    const who = step.seat === prev.you ? 'You' : prev.players[step.seat]?.name ?? '';
    if (a.type === 'take') this.toast(`${who} ${step.seat === prev.you ? 'take' : 'takes'}`);
    if (a.type === 'transfer') this.toast(`${who} ${step.seat === prev.you ? 'transfer' : 'transfers'}`);
  }

  private wait(ms: number) {
    return new Promise<void>((r) => setTimeout(r, ms));
  }

  // ---------------------------------------------------------------- geometry

  private bottomSeat(v: DurakView) {
    return v.you ?? 0;
  }

  /** Opponent seats in clockwise order from the bottom player, laid out left to right. */
  private opponentOrder(v: DurakView) {
    const n = v.players.length;
    const me = this.bottomSeat(v);
    return Array.from({ length: n - 1 }, (_, k) => (me + 1 + k) % n);
  }

  private dims() {
    const W = this.board.clientWidth || 360;
    const H = this.board.clientHeight || 560;
    const portrait = H > W * 1.15;
    const cw = Math.round(Math.max(46, Math.min(112, portrait ? W / 6.4 : W / 8.6, H / 6.4)));
    const ch = Math.round(cw * 1.4);
    this.board.style.setProperty('--cw', `${cw}px`);
    this.board.style.setProperty('--ch', `${ch}px`);
    return { W, H, cw, ch, portrait };
  }

  private geometry(v: DurakView) {
    const d = this.dims();
    const { W, H, cw, ch, portrait } = d;
    const opp = this.opponentOrder(v);
    const pad = Math.max(10, cw * 0.18);
    const small = portrait ? 0.5 : 0.56;
    const seatTop = 8;
    const oppCardsTop = seatTop + 34;
    const anchors = new Map<number, Pt>();
    opp.forEach((s, k) => anchors.set(s, { x: (W * (k + 1)) / (opp.length + 1), y: oppCardsTop }));
    const topBand = oppCardsTop + ch * small + 14;
    const handY = H - ch - Math.max(14, ch * 0.12);
    const midY = (topBand + handY) / 2 - ch / 2;
    const deck = { x: pad, y: midY };
    const trump = { x: pad + cw * 0.5, y: midY };
    const discard = { x: W - pad - cw, y: midY };
    anchors.set(this.bottomSeat(v), { x: W / 2, y: handY });
    return { ...d, pad, small, anchors, topBand, handY, deck, trump, discard, opp };
  }

  private layout(v: DurakView, G: ReturnType<DurakTable['geometry']>): Map<string, Slot> {
    const { W, cw, ch, small } = G;
    const slots = new Map<string, Slot>();

    // Stock: placeholders, plus the trump card lying sideways underneath.
    if (v.deckCount > 0) {
      slots.set(cardId(v.trumpCard), { x: G.trump.x, y: G.trump.y, r: 90, s: 1, z: 5, up: true, card: v.trumpCard });
      for (let k = 1; k < v.deckCount; k++) {
        slots.set(`d${k}`, { x: G.deck.x - k * 0.18, y: G.deck.y - k * 0.3, r: 0, s: 1, z: 10 + k, up: false, flat: k < v.deckCount - 2 });
      }
    }

    v.discard.forEach((c, i) => {
      const h = hash(cardId(c));
      slots.set(cardId(c), {
        x: G.discard.x + ((h % 9) - 4),
        y: G.discard.y + (((h >> 4) % 9) - 4),
        r: ((h >> 8) % 31) - 15,
        s: 1,
        z: 10 + i,
        up: false,
        card: c,
        flat: i < v.discard.length - 4,
      });
    });

    // Opponents: small face-down fans.
    for (const s of G.opp) {
      const a = G.anchors.get(s)!;
      const n = v.players[s].count;
      const span = Math.min(W / G.opp.length - 16, cw * 2.4);
      const step = n > 1 ? Math.min(cw * small * 0.32, span / (n - 1)) : 0;
      const total = step * (n - 1);
      for (let k = 0; k < n; k++) {
        const t = n > 1 ? k / (n - 1) - 0.5 : 0;
        slots.set(`h${s}-${k}`, {
          x: a.x - cw / 2 - total / 2 + k * step,
          y: a.y - (ch * (1 - small)) / 2 + Math.abs(t) * 5,
          r: t * 12,
          s: small,
          z: 100 + k,
          up: false,
        });
      }
    }

    // Bottom hand: your cards, sorted; or a spectator's view of seat 0, face down.
    const me = this.bottomSeat(v);
    const cards: { id: string; card?: Card }[] =
      v.you === null
        ? Array.from({ length: v.players[me].count }, (_, k) => ({ id: `h${me}-${k}` }))
        : sortHand(v.hand, v.trumpSuit).map((c) => ({ id: cardId(c), card: c }));
    const avail = W - 16;
    const natural = cw * 0.8;
    const step = cards.length > 1 ? Math.min(natural, (avail - cw) / (cards.length - 1)) : 0;
    const total = step * (cards.length - 1);
    const arc = Math.min(1, cards.length / 8);
    cards.forEach((c, i) => {
      const t = cards.length > 1 ? i / (cards.length - 1) - 0.5 : 0;
      slots.set(c.id, {
        x: W / 2 - cw / 2 - total / 2 + i * step,
        y: G.handY + t * t * 20 * arc,
        r: t * 9 * arc,
        s: 1,
        z: 300 + i,
        up: !!c.card,
        card: c.card,
      });
    });

    // Table pairs.
    this.tableSlots(v.table, G).forEach((s, id) => slots.set(id, s));
    return slots;
  }

  private tableSlots(table: TablePair[], G: ReturnType<DurakTable['geometry']>) {
    const { cw, ch } = G;
    const slots = new Map<string, Slot>();
    const pairW = cw * 1.3;
    const left = G.trump.x + cw / 2 + ch / 2 + 4;
    const right = G.discard.x - 6;
    const room = right - left;
    const fit = Math.max(1, Math.floor(room / pairW));
    const n = table.length;
    const rows = Math.max(1, Math.ceil(n / fit));
    const cols = Math.max(1, Math.ceil(n / rows));
    const mid = (left + right) / 2;
    const rowH = ch * 1.1;
    const areaMid = (G.topBand + G.handY) / 2;
    table.forEach((pair, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const inRow = Math.min(cols, n - row * cols);
      const x = mid - (inRow * pairW) / 2 + col * pairW + (pairW - cw * 1.2) / 2;
      const y = areaMid - (rows * rowH) / 2 + row * rowH - ch * 0.06;
      const h = hash(cardId(pair.attack));
      slots.set(cardId(pair.attack), { x, y, r: (h % 7) - 3, s: 1, z: 600 + i * 2, up: true, card: pair.attack });
      if (pair.defense) {
        slots.set(cardId(pair.defense), { x: x + cw * 0.2, y: y + ch * 0.15, r: 5 + ((h >> 3) % 5), s: 1, z: 601 + i * 2, up: true, card: pair.defense });
      }
    });
    return slots;
  }

  // ---------------------------------------------------------------- rendering

  private makeEl(id: string, card?: Card): HTMLElement {
    const el = document.createElement('div');
    el.className = 'dk-card down';
    el.dataset.id = id;
    if (card) this.fillFace(el, card);
    else el.innerHTML = `<div class="lift"><div class="inner"><div class="face front"></div><div class="face back"></div></div></div>`;
    this.layer.appendChild(el);
    this.els.set(id, el);
    return el;
  }

  private fillFace(el: HTMLElement, card: Card) {
    el.classList.remove('suit-S', 'suit-H', 'suit-D', 'suit-C');
    el.classList.add('cf', suitClass(card));
    el.setAttribute('aria-label', cardTitle(card));
    el.innerHTML = `<div class="lift"><div class="inner"><div class="face front">${cardFaceHtml(card)}</div><div class="face back"></div></div></div>`;
    el.dataset.face = '1';
  }

  private place(el: HTMLElement, s: Slot, delay = 0) {
    el.style.transitionDelay = `${delay}ms`;
    el.style.transform = `translate(${s.x}px, ${s.y}px) rotate(${s.r}deg) scale(${s.s})`;
    el.style.zIndex = String(s.z);
    el.classList.toggle('down', !s.up);
    el.classList.toggle('flat', !!s.flat);
  }

  private jumpTo(el: HTMLElement, p: Pt, scale: number, up: boolean) {
    el.classList.add('no-anim');
    el.style.transitionDelay = '0ms';
    el.style.transform = `translate(${p.x}px, ${p.y}px) scale(${scale})`;
    el.classList.toggle('down', !up);
    void el.offsetWidth;
    el.classList.remove('no-anim');
  }

  private resetToDeck(v: DurakView) {
    for (const el of this.els.values()) el.remove();
    this.els.clear();
    const G = this.geometry(v);
    // Every card starts in the stock.
    for (let k = 0; k < 36; k++) {
      const el = this.makeEl(`deal${k}`);
      this.jumpTo(el, { x: G.deck.x - k * 0.18, y: G.deck.y - k * 0.3 }, 1, false);
    }
  }

  private render(v: DurakView, ctx: { prev?: DurakView; deal?: boolean } | null) {
    this.view = v;
    const G = this.geometry(v);
    const slots = this.layout(v, G);
    const sp = this.opts.speed();
    this.board.style.setProperty('--dur', `${sp.anim}ms`);

    // Deal: hand the pre-made stock cards out round-robin.
    if (ctx?.deal) {
      const pool = [...this.els.entries()].filter(([id]) => id.startsWith('deal')).map(([, el]) => el);
      const n = v.players.length;
      const handIds: string[][] = v.players.map((_, s) => {
        if (s === v.you) return sortHand(v.hand, v.trumpSuit).map(cardId);
        return Array.from({ length: v.players[s].count }, (_, k) => `h${s}-${k}`);
      });
      for (const id of [...this.els.keys()]) if (id.startsWith('deal')) this.els.delete(id);
      let k = 0;
      const assign = (id: string, delay: number) => {
        const el = pool.pop();
        const slot = slots.get(id);
        if (!el || !slot) return;
        el.dataset.id = id;
        if (slot.card) this.fillFace(el, slot.card);
        this.els.set(id, el);
        this.place(el, slot, delay);
      };
      for (let r = 0; r < 6; r++) for (let s = 0; s < n; s++) {
        const p = (v.attacker + s) % n;
        if (handIds[p][r]) assign(handIds[p][r], k++ * sp.deal);
      }
      for (const [id] of slots) if (!this.els.has(id)) assign(id, 0);
      for (const el of pool) el.remove();
      this.renderChrome(v);
      return;
    }

    const prev = ctx?.prev;
    const origin = (id: string, slot: Slot): { p: Pt; s: number; up: boolean } | null => {
      if (!prev) return null;
      if (slot.card && v.table.some((t) => sameCard(t.attack, slot.card!) || (t.defense && sameCard(t.defense, slot.card!)))) {
        // A card that just landed on the table comes from its player's hand.
        const pair = v.table.find((t) => sameCard(t.attack, slot.card!) || (t.defense && sameCard(t.defense, slot.card!)))!;
        const from = pair.defense && sameCard(pair.defense, slot.card!) ? v.defender : pair.by;
        const a = G.anchors.get(from) ?? { x: G.W / 2, y: G.handY };
        return { p: { x: a.x - G.cw / 2, y: a.y - (from === this.bottomSeat(v) ? 0 : G.ch * (1 - G.small) / 2) }, s: from === this.bottomSeat(v) ? 1 : G.small, up: false };
      }
      if (/^h\d+-\d+$/.test(id) && v.boutResult?.result === 'taken' && Number(id.slice(1).split('-')[0]) === v.boutResult.defender && prev.table.length) {
        const ts = this.tableSlots(prev.table, G);
        const first = ts.values().next().value as Slot | undefined;
        if (first) return { p: { x: first.x, y: first.y }, s: 1, up: true };
      }
      return { p: { x: G.deck.x, y: G.deck.y }, s: 1, up: false };
    };

    // Who draws first after a bout: the attacker, then clockwise, defender last.
    const drawOrder = (id: string): number => {
      const n = v.players.length;
      const seat = /^h\d+-/.test(id) ? Number(id.slice(1).split('-')[0]) : this.bottomSeat(v);
      const att = prev?.attacker ?? v.attacker;
      const def = prev?.defender ?? v.defender;
      if (seat === def) return n * 10;
      return ((seat - att + n) % n) * 10;
    };

    const arrivals: { id: string; el: HTMLElement; slot: Slot; fromDeck: boolean; key: number }[] = [];
    for (const [id, slot] of slots) {
      let el = this.els.get(id);
      if (!el) {
        el = this.makeEl(id, slot.card);
        const o = origin(id, slot);
        if (o) this.jumpTo(el, o.p, o.s, o.up);
        else this.jumpTo(el, { x: slot.x, y: slot.y }, slot.s, slot.up);
        const fromDeck = !!o && o.p.x === G.deck.x && o.p.y === G.deck.y;
        arrivals.push({ id, el, slot, fromDeck, key: drawOrder(id) });
        continue;
      }
      if (slot.card && el.dataset.face !== '1') this.fillFace(el, slot.card);
      this.place(el, slot);
    }
    // Stagger cards drawn from the stock so they visibly come off one by one.
    const draws = arrivals.filter((a) => a.fromDeck).sort((a, b) => a.key - b.key);
    const base = prev && prev.table.length ? sp.anim * 0.5 : 0;
    draws.forEach((a, i) => this.place(a.el, a.slot, base + i * sp.deal * 1.5));
    arrivals.filter((a) => !a.fromDeck).forEach((a) => this.place(a.el, a.slot));

    // Departures: real cards fly to the hand that took them, placeholders just vanish.
    for (const [id, el] of [...this.els]) {
      if (slots.has(id)) continue;
      this.els.delete(id);
      if (el.dataset.face === '1' && prev) {
        let to: number | null = null;
        if (v.boutResult?.result === 'taken') to = v.boutResult.defender;
        else {
          const grew = v.players.findIndex((p, s) => s !== v.you && p.count > (prev.players[s]?.count ?? 0));
          if (grew >= 0) to = grew;
        }
        if (to !== null && G.anchors.has(to)) {
          const a = G.anchors.get(to)!;
          el.style.transitionDelay = '0ms';
          el.style.zIndex = '150';
          el.style.transform = `translate(${a.x - G.cw / 2}px, ${a.y - (G.ch * (1 - G.small)) / 2}px) scale(${G.small})`;
          el.classList.add('down');
          setTimeout(() => el.remove(), sp.anim + 50);
          continue;
        }
      }
      el.remove();
    }
    this.renderChrome(v);
  }

  private renderChrome(v: DurakView) {
    const G = this.geometry(v);
    const canAct = !this.busy && !this.running;
    const legal = canAct ? v.legal : [];
    const playable = new Set(legal.flatMap((a) => ('card' in a ? [cardId(a.card)] : [])));
    if (this.selected && !playable.has(cardId(this.selected))) this.selected = null;
    const targets = new Set<number>();
    if (this.selected) for (const a of legal) if (a.type === 'defend' && sameCard(a.card, this.selected)) targets.add(a.target);
    const mine = new Set(v.hand.map(cardId));
    for (const [id, el] of this.els) {
      const isMine = mine.has(id);
      el.classList.toggle('mine', isMine);
      el.classList.toggle('playable', isMine && playable.has(id));
      el.classList.toggle('dim', isMine && legal.length > 0 && !playable.has(id));
      el.classList.toggle('selected', !!this.selected && cardId(this.selected) === id);
      el.classList.remove('target');
      el.setAttribute('role', isMine && playable.has(id) ? 'button' : 'img');
      el.tabIndex = isMine && playable.has(id) ? 0 : -1;
    }
    v.table.forEach((p, i) => targets.has(i) && this.els.get(cardId(p.attack))?.classList.add('target'));

    // Seats.
    const seatHtml: string[] = [];
    const n = v.players.length;
    for (let s = 0; s < n; s++) {
      const p = v.players[s];
      const a = G.anchors.get(s)!;
      const isBottom = s === this.bottomSeat(v);
      const role = v.status !== 'playing' ? '' : s === v.attacker ? 'attacking' : s === v.defender ? (v.taking ? 'taking' : 'defending') : '';
      const done = v.passed.includes(s) ? 'done' : '';
      const away = this.meta.away[s] ? 'away' : '';
      const turn = v.nextToAct === s && v.status === 'playing';
      const sm = this.meta.seats[s];
      const tags = [role, done, away].filter(Boolean);
      const cls = ['dk-seat', isBottom ? 'bottom' : '', turn ? 'turn' : '', p.out ? 'out' : '', role].join(' ');
      const top = isBottom ? a.y - 34 : 8;
      const countTxt = p.out ? 'safe' : `${p.count}`;
      const name = s === v.you ? 'You' : esc(p.name);
      const dot = sm && !sm.bot ? `<i class="dot ${sm.online ? 'on' : ''}" title="${sm.online ? 'online' : 'offline'}"></i>` : sm?.bot ? '<i class="bot" title="computer">bot</i>' : '';
      const timer = turn && this.meta.deadline && !this.meta.away[s] && sm && !sm.bot ? `<span class="timer" data-timer></span>` : '';
      if (isBottom && tags.length === 0 && !timer) continue;
      // Each opponent's chip must fit its share of the width, or chips overlap on phones at 5-6 players.
      const maxW = isBottom ? '' : `;max-width:${Math.floor(G.W / (G.opp.length + 1)) - 4}px`;
      seatHtml.push(
        `<div class="${cls}" style="left:${a.x}px;top:${top}px${maxW}" data-seat="${s}">${dot}<b class="nm">${name}</b><span class="ct">${countTxt}</span>${tags.map((t) => `<span class="tag ${t}">${t}</span>`).join('')}${timer}</div>`,
      );
    }
    this.seatsEl.innerHTML = seatHtml.join('');
    this.seatsEl.classList.toggle('compact', G.opp.length > 0 && G.W / G.opp.length < 200);
    this.seatsEl.classList.toggle('tight', G.opp.length > 0 && G.W / (G.opp.length + 1) < 84);

    this.deckLabel.textContent = v.deckCount > 0 ? `${v.deckCount}` : '';
    this.deckLabel.style.left = `${G.deck.x + G.cw / 2}px`;
    this.deckLabel.style.top = `${G.deck.y + G.ch + 6}px`;
    this.discardLabel.textContent = v.discard.length ? `${v.discard.length}` : '';
    this.discardLabel.style.left = `${G.discard.x + G.cw / 2}px`;
    this.discardLabel.style.top = `${G.discard.y + G.ch + 6}px`;
    this.trumpEl.innerHTML = `<span class="sym cf suit-${v.trumpSuit}">${suitIcon(v.trumpSuit)}</span><span class="lbl">Trump<br><b>${SUIT_NAME[v.trumpSuit]}</b></span>`;
    this.toastEl.style.top = `${G.topBand + 8}px`;

    // Buttons.
    const btns: string[] = [];
    const sel = this.selected;
    if (sel && legal.some((a) => a.type === 'transfer' && sameCard(a.card, sel))) btns.push(`<button class="btn" data-act="transfer">Transfer</button>`);
    if (legal.some((a) => a.type === 'take')) btns.push(`<button class="btn danger" data-act="take">Take</button>`);
    if (legal.some((a) => a.type === 'pass')) btns.push(`<button class="btn solid" data-act="pass">${v.taking ? 'Done' : 'Beaten'}</button>`);
    const sig = btns.join('');
    if (this.buttonsEl.dataset.sig !== sig) {
      this.buttonsEl.innerHTML = sig;
      this.buttonsEl.dataset.sig = sig;
    }
    this.statusEl.innerHTML = this.statusText(v, legal);
  }

  private statusText(v: DurakView, legal: Action[]): string {
    if (v.status === 'finished') {
      if (v.loser === null) return '<b>Draw.</b> Everyone ran out together.';
      return v.loser === v.you ? '<b>You are the durak.</b>' : `<b>${esc(v.players[v.loser].name)} is the durak.</b>`;
    }
    if (this.running || this.busy) return '';
    if (v.you === null) return `Watching. ${esc(v.players[v.attacker].name)} attacks ${esc(v.players[v.defender].name)}.`;
    const me = v.players[v.you];
    if (me.out) return '<b>You are out of cards and safe.</b>';
    const defName = esc(v.players[v.defender].name);
    if (v.defender === v.you) {
      if (v.taking) return 'You are picking up. Others may still add cards.';
      if (legal.some((a) => a.type === 'defend' || a.type === 'transfer')) {
        if (this.selected) return 'Tap the highlighted card to beat it.';
        return '<b>Defend.</b> Beat every card, or take them.';
      }
      if (legal.some((a) => a.type === 'take')) return "You can't beat that. <b>Take</b> the cards.";
    }
    if (v.table.length === 0 && v.attacker === v.you) return `<b>Your attack.</b> Play any card at ${defName}.`;
    if (legal.some((a) => a.type === 'attack')) {
      if (legal.some((a) => a.type === 'pass')) return v.taking ? `${defName} is taking. Add more, or <b>Done</b>.` : 'All beaten. Add a matching card, or <b>Beaten</b>.';
      return `You may add matching cards while ${defName} defends.`;
    }
    const actor = v.nextToAct;
    return actor !== null ? `Waiting for ${esc(v.players[actor].name)}…` : '';
  }

  private tickTimer = () => {
    if (this.destroyed) return;
    const t = this.seatsEl.querySelector<HTMLElement>('[data-timer]');
    if (t && this.meta.deadline) {
      const left = Math.max(0, Math.ceil((this.meta.deadline - (Date.now() + this.meta.clockOffset)) / 1000));
      const txt = `${left}s`;
      if (t.textContent !== txt) t.textContent = txt;
      t.classList.toggle('low', left <= 5);
    }
    this.timerRaf = requestAnimationFrame(this.tickTimer);
  };

  // ---------------------------------------------------------------- input

  private onCardClick(id: string) {
    const v = this.view;
    if (!v || v.you === null || this.busy || this.running) return;
    const legal = v.legal;
    const inHand = v.hand.find((c) => cardId(c) === id);
    if (!inHand) {
      if (this.selected) {
        const target = v.table.findIndex((p) => cardId(p.attack) === id);
        const a = legal.find((x) => x.type === 'defend' && sameCard(x.card, this.selected!) && x.target === target);
        if (a) this.send(a);
      }
      return;
    }
    const opts = legal.filter((a) => 'card' in a && sameCard(a.card, inHand));
    if (opts.length === 0) return;
    if (opts.length === 1) return this.send(opts[0]);
    this.selected = this.selected && sameCard(this.selected, inHand) ? null : inHand;
    this.renderChrome(v);
  }

  private onKey = (e: KeyboardEvent) => {
    if (document.querySelector('dialog[open]') || (e.target as HTMLElement)?.matches?.('input, select, textarea')) return;
    const b = (act: string) => this.buttonsEl.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
    if (e.key === 't') b('take')?.click();
    else if (e.key === 'd' || e.key === 'b') b('pass')?.click();
    else if (e.key === 'Escape' && this.selected) {
      this.selected = null;
      if (this.view) this.renderChrome(this.view);
    } else if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement)?.classList?.contains('dk-card')) {
      e.preventDefault();
      this.onCardClick((e.target as HTMLElement).dataset.id!);
    }
  };

  toast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), 1400);
  }
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
