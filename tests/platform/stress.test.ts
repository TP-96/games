import { MemoryStore } from '../../platform/store.js';
import { Hub } from '../../platform/hub.js';
import { cardId } from '../../games/durak/engine/cards.js';
import type { DurakView } from '../../games/durak/module.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { FakeClock, TestClient, makeHub, settle } from './harness.js';

function noLeak(v: DurakView) {
  const own = new Set(v.hand.map(cardId));
  const pub = new Set([
    ...v.discard.map(cardId),
    ...v.table.flatMap((t) => [t.attack, ...(t.defense ? [t.defense] : [])]).map(cardId),
    cardId(v.trumpCard),
  ]);
  const json = JSON.stringify(v);
  // Every card id-like object in the view must be in the viewer's hand or public.
  for (const m of json.matchAll(/\{"suit":"([SHDC])","rank":(\d+)\}|\{"rank":(\d+),"suit":"([SHDC])"\}/g)) {
    const id = cardId({ suit: (m[1] ?? m[4]) as never, rank: Number(m[2] ?? m[3]) as never });
    expect(own.has(id) || pub.has(id), `leaked ${id}`).toBe(true);
  }
  expect('deck' in v).toBe(false);
  if (v.you === null) expect(v.hand).toEqual([]);
  else expect(v.hand.length).toBe(v.players[v.you].count);
}

interface Table {
  code: string;
  players: TestClient[];
  spectators: TestClient[];
}

describe('load: many rooms at once across several server instances', () => {
  it('40 rooms of 2 to 6 people, with reconnects, spectators and racing clicks, all finish correctly', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const hubs: Hub[] = [1, 2, 3, 4].map((i) => makeHub(store, clock, i));
    const rng = createRng(2026);
    const pickHub = () => hubs[Math.floor(rng() * hubs.length)];
    const tables: Table[] = [];

    for (let r = 0; r < 40; r++) {
      const humans = 2 + (r % 5);
      const bots = r % 3 === 0 ? Math.min(6 - humans, 1) : 0;
      const host = new TestClient(pickHub(), `H${r}`);
      await host.send({ t: 'create', gameId: 'durak', name: `H${r}` });
      await settle();
      await host.send({ t: 'removeSeat', seat: 1 });
      await host.send({
        t: 'settings',
        settings: { turnSeconds: 0, botDifficulty: (['easy', 'normal', 'hard'] as const)[r % 3], game: { variant: r % 2 ? 'perevodnoy' : 'podkidnoy', firstBoutLimitFive: r % 4 < 2 } },
      });
      const players = [host];
      for (let i = 1; i < humans; i++) {
        const c = new TestClient(pickHub(), `P${r}-${i}`);
        await c.send({ t: 'join', code: host.code, name: `P${r}-${i}` });
        players.push(c);
      }
      for (let b = 0; b < bots; b++) await host.send({ t: 'addBot' });
      tables.push({ code: host.code, players, spectators: [] });
    }
    await settle();
    // Codes are unique.
    expect(new Set(tables.map((t) => t.code)).size).toBe(40);
    // Start every room at once.
    await Promise.all(tables.map((t) => t.players[0].send({ t: 'start' })));
    await settle();
    for (const t of tables) {
      for (const p of t.players) {
        expect(p.view, `${t.code} ${p.name}`).not.toBeNull();
        expect(p.view!.status).toBe('playing');
      }
      expect(t.players[0].view!.players.length).toBe(t.players.length + (tables.indexOf(t) % 3 === 0 ? Math.min(6 - t.players.length, 1) : 0));
    }

    let reconnects = 0, spectators = 0, racing = 0;
    for (let round = 0; round < 4000; round++) {
      const live = tables.filter((t) => t.players[0].view!.status === 'playing');
      if (!live.length) break;
      const sends: Promise<unknown>[] = [];
      for (const t of live) {
        const movers = t.players.filter((c) => c.view!.legal.length > 0);
        if (!movers.length) throw new Error(`room ${t.code} is stuck`);
        const v = t.players[0].view!;
        // Usually the player the game waits on; sometimes two people click at once.
        const turn = movers.find((c) => c.seat === v.nextToAct) ?? movers[0];
        const chosen = rng() < 0.15 && movers.length > 1 ? movers.slice(0, 2) : [turn];
        if (chosen.length > 1) racing++;
        for (const c of chosen) {
          const legal = c.view!.legal;
          const nonTake = legal.filter((a) => a.type !== 'take');
          const pool = nonTake.length && rng() < 0.85 ? nonTake : legal;
          sends.push(c.send({ t: 'act', action: pool[Math.floor(rng() * pool.length)] }));
        }
        // Now and then someone's connection drops and they come back on another instance.
        if (rng() < 0.01) {
          const i = Math.floor(rng() * t.players.length);
          const old = t.players[i];
          await old.close();
          const fresh = new TestClient(pickHub(), old.name);
          await fresh.send({ t: 'join', code: t.code, name: old.name, token: old.token });
          await settle();
          expect(fresh.seat).toBe(old.seat);
          expect(fresh.memberId).toBe(old.memberId);
          t.players[i] = fresh;
          reconnects++;
        }
        // And sometimes a spectator walks in.
        if (rng() < 0.005 && t.spectators.length < 2) {
          const s = new TestClient(pickHub(), 'Watcher');
          await s.send({ t: 'join', code: t.code, name: 'Watcher' });
          t.spectators.push(s);
          spectators++;
        }
      }
      await Promise.all(sends);
      await settle();
      if (round % 50 === 0) for (const t of live) for (const c of [...t.players, ...t.spectators]) if (c.view) noLeak(c.view);
    }

    for (const t of tables) {
      const ref = t.players[0];
      expect(ref.view!.status, t.code).toBe('finished');
      for (const c of [...t.players, ...t.spectators]) {
        expect(c.index, `${t.code} ${c.name}`).toBe(ref.index);
        expect(c.view!.loser).toBe(ref.view!.loser);
        noLeak(c.view!);
      }
      for (const s of t.spectators) {
        expect(s.seat).toBeNull();
        expect(s.view!.hand).toEqual([]);
      }
      // Nobody saw a server crash.
      for (const c of t.players) expect(c.errors.filter((e) => e.code === 'internal')).toEqual([]);
    }
    expect(reconnects).toBeGreaterThan(3);
    expect(spectators).toBeGreaterThan(0);
    expect(racing).toBeGreaterThan(50);
    await Promise.all(hubs.map((h) => h.shutdown()));
  }, 240_000);
});

describe('timers', () => {
  it('a table where every human walks away still finishes, played by bots on the timer', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const hub = makeHub(store, clock);
    const a = new TestClient(hub, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    await a.send({ t: 'settings', settings: { turnSeconds: 15 } });
    const b = new TestClient(hub, 'B');
    const c = new TestClient(hub, 'C');
    await b.send({ t: 'join', code: a.code, name: 'B' });
    await c.send({ t: 'join', code: a.code, name: 'C' });
    await a.send({ t: 'start' });
    await settle();
    for (let i = 0; i < 2000 && a.view!.status === 'playing'; i++) {
      clock.advance(15_001);
      await hub.tick();
      await settle();
    }
    expect(a.view!.status).toBe('finished');
    expect(a.away.filter(Boolean).length).toBeGreaterThanOrEqual(2);
    for (const x of [b, c]) expect(x.index).toBe(a.index);
    await hub.shutdown();
  });

  it('every timer length works and the deadline is shown to each player', async () => {
    for (const secs of [15, 30, 45, 60, 90]) {
      const store = new MemoryStore();
      const clock = new FakeClock();
      const hub = makeHub(store, clock);
      const a = new TestClient(hub, 'A');
      await a.send({ t: 'create', gameId: 'durak', name: 'A' });
      await settle();
      await a.send({ t: 'removeSeat', seat: 1 });
      await a.send({ t: 'settings', settings: { turnSeconds: secs } });
      const b = new TestClient(hub, 'B');
      await b.send({ t: 'join', code: a.code, name: 'B' });
      await a.send({ t: 'start' });
      await settle();
      expect(a.deadline).toBe(clock.t + secs * 1000);
      expect(b.deadline).toBe(a.deadline);
      clock.advance(secs * 1000 - 1);
      await hub.tick();
      await settle();
      expect(a.index).toBe(0);
      clock.advance(2);
      await hub.tick();
      await settle();
      expect(a.index).toBeGreaterThan(0);
      await hub.shutdown();
    }
  });
});

describe('host who disappears', () => {
  it('if the host closes the tab, the next active player becomes host after a minute', async () => {
    const clock = new FakeClock();
    const hub = makeHub(new MemoryStore(), clock);
    const a = new TestClient(hub, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    const b = new TestClient(hub, 'B');
    await b.send({ t: 'join', code: a.code, name: 'B' });
    await settle();
    await a.close(); // no 'leave' message: the tab just went away
    clock.advance(30_000);
    await b.send({ t: 'ping' });
    await settle();
    expect(b.room!.hostId).toBe(a.memberId); // a short blip does not cost the host their role
    clock.advance(31_000);
    await b.send({ t: 'ping' });
    await settle();
    expect(b.room!.hostId).toBe(b.memberId);
    await b.send({ t: 'start' });
    await settle();
    expect(b.view!.status).toBe('playing');
    await hub.shutdown();
  });
});

describe('hostile and broken input', () => {
  it('5,000 junk messages never crash the server or change the game', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const hub = makeHub(store, clock);
    const a = new TestClient(hub, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    await a.send({ t: 'removeSeat', seat: 1 });
    await a.send({ t: 'settings', settings: { turnSeconds: 0 } });
    const b = new TestClient(hub, 'B');
    await b.send({ t: 'join', code: a.code, name: 'B' });
    await a.send({ t: 'start' });
    await settle();
    const before = JSON.stringify(a.view);
    const idx = a.index;
    const rng = createRng(7);
    const junk = (): unknown => {
      const k = Math.floor(rng() * 12);
      const vals: unknown[] = [null, undefined, 0, -1, 1e308, NaN, '', 'x'.repeat(300), [], {}, true, { __proto__: { polluted: 1 } }, { suit: 'Z', rank: 99 }, { suit: 'S', rank: 6 }];
      const v = () => vals[Math.floor(rng() * vals.length)];
      switch (k) {
        case 0: return 'not json';
        case 1: return '{"t":';
        case 2: return JSON.stringify({ t: 'act', action: { type: ['attack', 'defend', 'transfer', 'take', 'pass', 'boom'][Math.floor(rng() * 6)], player: v(), card: v(), target: v() } });
        case 3: return JSON.stringify({ t: 'settings', settings: { turnSeconds: v(), botDifficulty: v(), game: v() } });
        case 4: return JSON.stringify({ t: 'removeSeat', seat: v() });
        case 5: return JSON.stringify({ t: v() });
        case 6: return JSON.stringify({ t: 'join', code: v(), name: v(), token: v() });
        case 7: return JSON.stringify({ t: 'create', gameId: v(), name: v() });
        case 8: return JSON.stringify(v());
        case 9: return 'x'.repeat(20_000);
        case 10: return JSON.stringify({ t: 'act', action: v() });
        default: return JSON.stringify({ t: ['start', 'addBot', 'takeSeat', 'toLobby'][Math.floor(rng() * 4)] });
      }
    };
    // b is not the host and is mid-game: none of this may change anything.
    for (let i = 0; i < 5000; i++) await (b as unknown as { conn: { receive(x: unknown): Promise<void> } }).conn.receive(junk());
    await settle();
    expect(b.errors.filter((e) => e.code === 'internal')).toEqual([]);
    expect(a.index).toBe(idx);
    expect(JSON.stringify(a.view)).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // And the game still plays normally afterwards.
    expect(a.view!.legal.length + b.view!.legal.length).toBeGreaterThan(0);
    await hub.shutdown();
  });

  it('a stranger cannot take over a seat with a guessed token or an existing name', async () => {
    const store = new MemoryStore();
    const hub = makeHub(store);
    const a = new TestClient(hub, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    const x = new TestClient(hub, 'A');
    await x.send({ t: 'join', code: a.code, name: 'A', token: 'guess' });
    await settle();
    expect(x.memberId).not.toBe(a.memberId);
    expect(x.room!.members.find((m) => m.id === x.memberId)!.name).not.toBe('A');
    expect(x.room!.hostId).toBe(a.memberId);
    await hub.shutdown();
  });

  it('a room can be full: 16 people, 6 seats, the rest watch', async () => {
    const hub = makeHub(new MemoryStore());
    const a = new TestClient(hub, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    await a.send({ t: 'removeSeat', seat: 1 });
    const cs: TestClient[] = [];
    for (let i = 0; i < 16; i++) {
      const c = new TestClient(hub, `C${i}`);
      await c.send({ t: 'join', code: a.code, name: `C${i}` });
      cs.push(c);
    }
    await settle();
    const seated = a.room!.members.filter((m) => m.seat !== null).length;
    expect(seated).toBe(6);
    expect(a.room!.members.length).toBeLessThanOrEqual(16);
    expect(cs.at(-1)!.lastError()?.message ?? '').toMatch(/full/i);
    await hub.shutdown();
  });
});
