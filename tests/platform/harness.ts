import { Hub } from '../../platform/hub.js';
import type { Store } from '../../platform/store.js';
import type { ClientMsg, PublicRoom, ServerMsg } from '../../platform/types.js';
import type { DurakView } from '../../games/durak/module.js';
import { createRng } from '../../games/durak/engine/rng.js';

/** A fake browser: keeps the latest room and game view exactly as the real client would. */
export class TestClient {
  msgs: ServerMsg<DurakView>[] = [];
  errors: { message: string; code?: string }[] = [];
  room: PublicRoom | null = null;
  view: DurakView | null = null;
  seat: number | null = null;
  token = '';
  memberId = '';
  code = '';
  index = 0;
  deadline: number | null = null;
  away: boolean[] = [];
  private conn;

  constructor(public hub: Hub, public name: string) {
    this.conn = hub.connect((m) => this.onMsg(m as ServerMsg<DurakView>));
  }

  private onMsg(m: ServerMsg<DurakView>) {
    this.msgs.push(m);
    switch (m.t) {
      case 'welcome':
        this.token = m.token;
        this.memberId = m.memberId;
        this.code = m.code;
        break;
      case 'room':
        this.room = m.room;
        if (!m.room.inGame) this.view = null;
        break;
      case 'sync':
        this.view = m.view;
        this.seat = m.seat;
        this.index = m.index;
        this.deadline = m.deadline;
        this.away = m.away;
        break;
      case 'steps':
        if (m.index < this.index) throw new Error('steps went backwards');
        if (m.index - this.index !== m.steps.length) throw new Error(`gap in steps: had ${this.index}, got ${m.steps.length} to ${m.index}`);
        if (m.steps.length) this.view = m.steps[m.steps.length - 1].final;
        this.index = m.index;
        this.deadline = m.deadline;
        this.away = m.away;
        break;
      case 'error':
        this.errors.push({ message: m.message, code: m.code });
        break;
    }
  }

  send(m: ClientMsg) {
    return this.conn.receive(JSON.stringify(m));
  }
  close() {
    return this.conn.close();
  }
  lastError() {
    return this.errors[this.errors.length - 1];
  }
}

export async function settle(ms = 0) {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, ms));
}

export class FakeClock {
  t = 1_700_000_000_000;
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export function makeHub(store: Store, clock = new FakeClock(), seed = 1) {
  return new Hub(store, { now: clock.now, rand: createRng(seed), tickMs: 0 });
}
