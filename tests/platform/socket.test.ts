import { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createGameServer } from '../../server/server.js';
import { MemoryStore } from '../../platform/store.js';
import type { DurakView } from '../../games/durak/module.js';

/** A real WebSocket client against the real server, the way a browser talks to it. */
class SocketClient {
  ws: WebSocket;
  view: DurakView | null = null;
  index = 0;
  code = '';
  token = '';
  seat: number | null = null;
  errors: { message: string; code?: string }[] = [];
  closed = false;
  open: Promise<void>;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.open = new Promise((r) => this.ws.once('open', () => r()));
    this.ws.on('close', () => (this.closed = true));
    this.ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.t === 'welcome') { this.code = m.code; this.token = m.token; }
      if (m.t === 'sync') { this.view = m.view; this.index = m.index; this.seat = m.seat; }
      if (m.t === 'steps') {
        if (m.index - this.index !== m.steps.length) throw new Error('gap');
        if (m.steps.length) this.view = m.steps.at(-1).final;
        this.index = m.index;
      }
      if (m.t === 'error') this.errors.push(m);
    });
  }
  send(m: unknown) { this.ws.send(JSON.stringify(m)); }
}

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('the real WebSocket server', () => {
  let url = '';
  let close: () => Promise<void>;
  beforeAll(async () => {
    const { server } = createGameServer(new MemoryStore());
    await new Promise<void>((r) => server.listen(0, r));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((r) => server.close(() => r()));
  });
  afterAll(async () => close());

  it('answers plain HTTP with a health check', async () => {
    const res = await fetch(url.replace('ws', 'http'));
    expect(await res.json()).toMatchObject({ ok: true, store: 'memory' });
  });

  it('two players over real sockets play a whole game; one drops and rejoins mid-game', async () => {
    const a = new SocketClient(url);
    await a.open;
    a.send({ t: 'create', gameId: 'durak', name: 'Ana' });
    await until(() => !!a.code);
    a.send({ t: 'removeSeat', seat: 1 });
    a.send({ t: 'settings', settings: { turnSeconds: 0 } });
    let b = new SocketClient(url);
    await b.open;
    b.send({ t: 'join', code: a.code.toLowerCase(), name: 'Bo' });
    await until(() => !!b.token);
    a.send({ t: 'start' });
    await until(() => !!a.view && !!b.view);
    let moves = 0, dropped = false;
    while (a.view!.status === 'playing') {
      const mover = [a, b].find((c) => c.view!.legal.length && c.seat === c.view!.nextToAct) ?? [a, b].find((c) => c.view!.legal.length)!;
      const legal = mover.view!.legal;
      const pick = legal.find((x) => x.type !== 'take') ?? legal[0];
      const before = a.index;
      mover.send({ t: 'act', action: pick });
      await until(() => a.index > before && b.index === a.index);
      moves++;
      if (moves === 10 && !dropped) {
        // Bo's phone loses signal, then reconnects with the saved token.
        const token = b.token, code = a.code;
        b.ws.terminate();
        await until(() => b.closed);
        b = new SocketClient(url);
        await b.open;
        b.send({ t: 'join', code, name: 'Bo', token });
        await until(() => !!b.view && b.index === a.index);
        expect(b.seat).toBe(1);
        dropped = true;
      }
      if (moves > 2000) throw new Error('too long');
    }
    expect(dropped).toBe(true);
    expect(b.view!.loser).toBe(a.view!.loser);
    a.ws.close();
    b.ws.close();
  });

  it('survives binary frames and floods, and drops oversized messages', async () => {
    const c = new SocketClient(url);
    await c.open;
    c.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    for (let i = 0; i < 200; i++) c.send({ t: 'ping' });
    await until(() => c.errors.some((e) => e.code === 'rate'));
    // Still connected and usable after a pause.
    await new Promise((r) => setTimeout(r, 1200));
    c.send({ t: 'create', gameId: 'durak', name: 'Cy' });
    await until(() => !!c.code);
    // A 20 KB message is over the frame limit: the socket is closed, the server lives on.
    c.ws.send('x'.repeat(20_000));
    await until(() => c.closed);
    const d = new SocketClient(url);
    await d.open;
    d.send({ t: 'create', gameId: 'durak', name: 'Di' });
    await until(() => !!d.code);
    d.ws.close();
  });
});
