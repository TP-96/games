import {
  Random,
  RoomError,
  act,
  addBot,
  advance,
  claimHostIfGone,
  hostGone,
  backToLobby,
  createRoom,
  findMemberByToken,
  gameSeatOf,
  isValidCode,
  joinRoom,
  leaveRoom,
  moduleFor,
  normalizeCode,
  publicRoom,
  randomCode,
  removeSeat,
  replay,
  startGame,
  takeSeat,
  updateSettings,
} from './room.js';
import type { Store } from './store.js';
import type { ClientMsg, Room, ServerMsg } from './types.js';

export const ONLINE_WINDOW_MS = 60_000;
const SEEN_WRITE_EVERY_MS = 25_000;
const MAX_MSG_BYTES = 4096;

export interface HubOptions {
  now?: () => number;
  rand?: Random;
  /** How often to check turn deadlines (ms). 0 disables the timer (tests call tick()). */
  tickMs?: number;
}

interface ConnState {
  send: (m: ServerMsg) => void;
  code: string | null;
  memberId: string | null;
  token: string | null;
  sentRev: number;
  gameKey: number | null;
  index: number;
  deadline: number | null;
  awayKey: string;
  closed: boolean;
  /** Serialises pushes so steps always arrive in order. */
  chain: Promise<void>;
}

export interface Connection {
  receive(raw: string | ClientMsg): Promise<void>;
  close(): Promise<void>;
}

/**
 * Transport-agnostic room server. A WebSocket server, or the in-browser solo mode, creates one Hub
 * and calls connect() per client. All state lives in the Store, so any number of Hubs (server
 * instances) can serve the same room at once.
 */
export class Hub {
  private rooms = new Map<string, { conns: Set<ConnState>; unsub: () => Promise<void> | void; last?: Room }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private now: () => number;
  private rand: Random;

  constructor(private store: Store, opts: HubOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.rand = opts.rand ?? cryptoRandom;
    const tickMs = opts.tickMs ?? 1000;
    if (tickMs > 0) {
      this.timer = setInterval(() => void this.tick(), tickMs);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  connect(send: (m: ServerMsg) => void): Connection {
    const c: ConnState = { send, code: null, memberId: null, token: null, sentRev: -1, gameKey: null, index: 0, deadline: null, awayKey: '', closed: false, chain: Promise.resolve() };
    // Handle one message at a time per connection, in arrival order.
    let inbox = Promise.resolve();
    return {
      receive: (raw) => (inbox = inbox.then(() => this.receive(c, raw))),
      close: async () => {
        c.closed = true;
        await this.detach(c);
      },
    };
  }

  async shutdown() {
    clearInterval(this.timer);
    for (const [code, r] of this.rooms) {
      await r.unsub();
      this.rooms.delete(code);
    }
  }

  /** Enforce expired turn timers in every room this hub is serving. */
  async tick() {
    const now = this.now();
    for (const [code, r] of this.rooms) {
      const d = r.last?.game?.deadline;
      if (d != null && d <= now) {
        await this.mutate(code, (room) => advance(room, this.now())).catch(() => undefined);
      }
    }
  }

  // ---------------------------------------------------------------- messages

  private async receive(c: ConnState, raw: string | ClientMsg) {
    let msg: ClientMsg;
    try {
      if (typeof raw === 'string') {
        if (raw.length > MAX_MSG_BYTES) throw new RoomError('Message too large');
        try {
          msg = JSON.parse(raw);
        } catch {
          throw new RoomError('Bad message');
        }
      } else msg = raw;
      if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') throw new RoomError('Bad message');
      await this.handle(c, msg);
    } catch (e) {
      const err = e instanceof RoomError ? e : new RoomError('Something went wrong', 'internal');
      if (!(e instanceof RoomError)) console.error(e);
      c.send({ t: 'error', message: err.message, code: err.code });
    }
  }

  private async handle(c: ConnState, msg: ClientMsg) {
    const now = this.now();
    switch (msg.t) {
      case 'ping': {
        c.send({ t: 'pong', now });
        if (c.code && c.memberId) {
          const r = this.rooms.get(c.code)?.last;
          const m = r?.members.find((x) => x.id === c.memberId);
          if (m && (now - m.lastSeen > SEEN_WRITE_EVERY_MS || (r && r.hostId !== m.id && hostGone(r, now, ONLINE_WINDOW_MS)))) await this.touch(c);
        }
        return;
      }
      case 'create': {
        await this.detach(c);
        for (let attempt = 0; attempt < 20; attempt++) {
          const code = randomCode(this.rand);
          const { room, member } = createRoom(String(msg.gameId), msg.name, code, now, this.rand);
          if (await this.store.save(room, null)) {
            await this.attach(c, room, member.id, member.token);
            return;
          }
        }
        throw new RoomError('Could not create a room, please try again');
      }
      case 'join': {
        await this.detach(c);
        const code = normalizeCode(msg.code);
        if (!isValidCode(code)) throw new RoomError('That code doesn’t look right. Codes are 5 letters and numbers.', 'bad_code');
        let memberId = '';
        let token = '';
        const room = await this.mutate(code, (r) => {
          const m = joinRoom(r, msg.name, msg.token, this.now(), this.rand);
          memberId = m.id;
          token = m.token;
          return true;
        });
        await this.attach(c, room, memberId, token);
        return;
      }
    }

    if (!c.code || !c.memberId) throw new RoomError('Join a room first', 'no_room');
    const me = c.memberId;
    switch (msg.t) {
      case 'act':
        await this.mutate(c.code, (r) => (act(r, me, msg.action, this.now()), true));
        return;
      case 'start':
        await this.mutate(c.code, (r) => (startGame(r, me, this.now(), this.rand), true));
        return;
      case 'settings':
        await this.mutate(c.code, (r) => (updateSettings(r, me, msg.settings ?? {}), true));
        return;
      case 'addBot':
        await this.mutate(c.code, (r) => (addBot(r, me), true));
        return;
      case 'removeSeat':
        await this.mutate(c.code, (r) => (removeSeat(r, me, Number(msg.seat)), true));
        return;
      case 'takeSeat':
        await this.mutate(c.code, (r) => (takeSeat(r, me), true));
        return;
      case 'toLobby':
        await this.mutate(c.code, (r) => (backToLobby(r, me), true));
        return;
      case 'leave': {
        const code = c.code;
        await this.detach(c);
        await this.mutate(code, (r) => (leaveRoom(r, me), true)).catch(() => undefined);
        return;
      }
      default:
        throw new RoomError('Unknown message');
    }
  }

  private async touch(c: ConnState) {
    if (!c.code || !c.memberId) return;
    const id = c.memberId;
    await this.mutate(c.code, (r) => {
      const m = r.members.find((x) => x.id === id);
      if (!m) return false;
      m.lastSeen = this.now();
      claimHostIfGone(r, id, this.now(), ONLINE_WINDOW_MS);
      return true;
    }).catch(() => undefined);
  }

  /**
   * Load, change, and compare-and-set a room, retrying on conflicts. `fn` returns false when
   * nothing changed (no write, no broadcast). Throws RoomError from `fn` to the caller.
   */
  private async mutate(code: string, fn: (room: Room) => boolean): Promise<Room> {
    for (let attempt = 0; attempt < 12; attempt++) {
      const room = await this.store.load(code);
      if (!room) throw new RoomError('No room with that code. Check it and try again.', 'not_found');
      const prev = room.rev;
      if (!fn(room)) return room;
      room.rev = prev + 1;
      room.updatedAt = this.now();
      if (await this.store.save(room, prev)) {
        await this.store.publish(code);
        return room;
      }
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 20 * (attempt + 1)));
    }
    throw new RoomError('The room is busy, please try again', 'conflict');
  }

  // ---------------------------------------------------------------- subscriptions & pushes

  private async attach(c: ConnState, room: Room, memberId: string, token: string) {
    c.code = room.code;
    c.memberId = memberId;
    c.token = token;
    c.sentRev = -1;
    c.gameKey = null;
    c.index = 0;
    c.deadline = null;
    c.awayKey = '';
    let entry = this.rooms.get(room.code);
    if (!entry) {
      const code = room.code;
      const unsub = await this.store.subscribe(code, () => void this.onChanged(code));
      entry = { conns: new Set(), unsub, last: room };
      this.rooms.set(code, entry);
    }
    entry.conns.add(c);
    c.send({ t: 'welcome', code: room.code, token, memberId });
    // Mark them online and enforce any expired timer, so a new arrival sees an up-to-date room.
    const fresh = await this.mutate(room.code, (r) => {
      const m = findMemberByToken(r, token);
      if (m) {
        m.lastSeen = this.now();
        claimHostIfGone(r, m.id, this.now(), ONLINE_WINDOW_MS);
      }
      advance(r, this.now());
      return true;
    }).catch(() => room);
    if (!entry.last || fresh.rev >= entry.last.rev) entry.last = fresh;
    this.queuePush(c, entry.last!);
  }

  private async detach(c: ConnState) {
    if (!c.code) return;
    const entry = this.rooms.get(c.code);
    c.code = null;
    c.memberId = null;
    if (!entry) return;
    entry.conns.delete(c);
    if (entry.conns.size === 0) {
      for (const [code, e] of this.rooms) if (e === entry) this.rooms.delete(code);
      await entry.unsub();
    }
  }

  private async onChanged(code: string) {
    const entry = this.rooms.get(code);
    if (!entry) return;
    const room = await this.store.load(code);
    if (!room) return;
    if (entry.last && room.rev < entry.last.rev) return; // stale notification
    entry.last = room;
    for (const c of entry.conns) this.queuePush(c, room);
  }

  private queuePush(c: ConnState, room: Room) {
    c.chain = c.chain.then(() => this.push(c, room)).catch((e) => console.error('push failed', e));
  }

  private push(c: ConnState, room: Room) {
    if (c.closed || c.code !== room.code || !c.memberId) return;
    if (room.rev < c.sentRev) return;
    const now = this.now();
    if (room.rev !== c.sentRev) {
      const online = new Set(room.members.filter((m) => now - m.lastSeen < ONLINE_WINDOW_MS).map((m) => m.id));
      for (const conn of this.rooms.get(room.code)?.conns ?? []) if (conn.memberId) online.add(conn.memberId);
      c.send({ t: 'room', room: publicRoom(room, online), you: c.memberId });
      c.sentRev = room.rev;
    }
    const g = room.game;
    if (!g) {
      c.gameKey = null;
      return;
    }
    const mod = moduleFor(room);
    const seat = gameSeatOf(room, c.memberId);
    const awayKey = g.away.join(',');
    if (c.gameKey !== g.seed) {
      const { state } = replay(room);
      c.gameKey = g.seed;
      c.index = g.actions.length;
      c.deadline = g.deadline;
      c.awayKey = awayKey;
      c.send({ t: 'sync', gameKey: g.seed, index: c.index, view: mod.view(state, seat), seat, deadline: g.deadline, away: g.away });
      return;
    }
    if (g.actions.length > c.index || g.deadline !== c.deadline || awayKey !== c.awayKey) {
      const { steps } = replay(room, c.index);
      c.send({
        t: 'steps',
        gameKey: g.seed,
        index: g.actions.length,
        steps: steps.map((s) => ({
          seat: s.seat,
          action: s.action,
          auto: s.auto,
          placed: s.placed === undefined ? undefined : mod.view(s.placed, seat),
          final: mod.view(s.final, seat),
        })),
        deadline: g.deadline,
        away: g.away,
      });
      c.index = g.actions.length;
      c.deadline = g.deadline;
      c.awayKey = awayKey;
    }
  }
}

export function cryptoRandom(): number {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] / 2 ** 32;
}
