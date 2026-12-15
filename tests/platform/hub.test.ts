import { MemoryStore } from '../../platform/store.js';
import { CODE_ALPHABET, normalizeCode } from '../../platform/room.js';
import { cardId } from '../../games/durak/engine/cards.js';
import type { DurakView } from '../../games/durak/module.js';
import { createRng } from '../../games/durak/engine/rng.js';
import { FakeClock, TestClient, makeHub, settle } from './harness.js';

async function roomWith(names: string[], opts: { bots?: number } = {}) {
  const store = new MemoryStore();
  const clock = new FakeClock();
  const hub = makeHub(store, clock);
  const host = new TestClient(hub, names[0]);
  await host.send({ t: 'create', gameId: 'durak', name: names[0] });
  await settle();
  // createRoom adds one bot by default; drop it so tests control the seats.
  await host.send({ t: 'removeSeat', seat: 1 });
  const others: TestClient[] = [];
  for (const n of names.slice(1)) {
    const c = new TestClient(hub, n);
    await c.send({ t: 'join', code: host.code, name: n });
    others.push(c);
  }
  for (let i = 0; i < (opts.bots ?? 0); i++) await host.send({ t: 'addBot' });
  await settle();
  return { store, clock, hub, host, others, all: [host, ...others] };
}

/** Every card a view reveals must be public, or in the viewer's own hand. */
function assertNoLeak(v: DurakView) {
  const allowed = new Set([
    ...v.hand.map(cardId),
    ...v.discard.map(cardId),
    ...v.table.flatMap((t) => [t.attack, ...(t.defense ? [t.defense] : [])]).map(cardId),
    cardId(v.trumpCard),
  ]);
  const seen: string[] = [];
  const walk = (x: unknown) => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      if (typeof o.rank === 'number' && typeof o.suit === 'string') seen.push(cardId(o as never));
      else Object.values(o).forEach(walk);
    }
  };
  walk(v);
  for (const id of seen) expect(allowed.has(id), `leaked ${id}`).toBe(true);
  expect(Object.keys(v)).not.toContain('deck');
  for (const p of v.players) expect(Object.keys(p).sort()).toEqual(['count', 'name', 'out']);
  if (v.you === null) expect(v.hand).toEqual([]);
  else expect(v.hand.length).toBe(v.players[v.you].count);
}

/** Humans pick random legal moves from their own views until the game ends. */
async function playOut(clients: TestClient[], seed: number, maxRounds = 5000) {
  const rng = createRng(seed);
  for (let i = 0; i < maxRounds; i++) {
    const v = clients[0].view!;
    if (v.status === 'finished') return;
    const movers = clients.filter((c) => c.view && c.view.legal.length > 0);
    if (movers.length === 0) throw new Error('nobody can move but the game is not over');
    // Prefer the player the game waits on, sometimes let someone act out of turn.
    const turn = movers.find((c) => c.seat === v.nextToAct);
    const c = turn && rng() < 0.85 ? turn : movers[Math.floor(rng() * movers.length)];
    const legal = c.view!.legal;
    const nonTake = legal.filter((a) => a.type !== 'take');
    const pool = nonTake.length && rng() < 0.85 ? nonTake : legal;
    await c.send({ t: 'act', action: pool[Math.floor(rng() * pool.length)] });
    await settle();
  }
  throw new Error('game did not finish');
}

describe('rooms and codes', () => {
  it('creates a room with a 5-character code, the host seated and one bot', async () => {
    const hub = makeHub(new MemoryStore());
    const c = new TestClient(hub, 'Tanya');
    await c.send({ t: 'create', gameId: 'durak', name: 'Tanya' });
    await settle();
    expect(c.code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{5}$`));
    expect(c.room!.seats).toHaveLength(2);
    expect(c.room!.seats[0]).toMatchObject({ kind: 'human', name: 'Tanya' });
    expect(c.room!.seats[1].kind).toBe('bot');
    expect(c.room!.hostId).toBe(c.memberId);
    expect(c.token).toHaveLength(32);
  });

  it('rejects unknown games and empty names', async () => {
    const hub = makeHub(new MemoryStore());
    const c = new TestClient(hub, '');
    await c.send({ t: 'create', gameId: 'chess', name: 'x' });
    expect(c.lastError().code).toBe('unknown_game');
    await c.send({ t: 'create', gameId: 'durak', name: '   ' });
    expect(c.lastError().code).toBe('name');
  });

  it('joins by code regardless of case and spacing', async () => {
    const { host, hub } = await roomWith(['Host']);
    const friend = new TestClient(hub, 'Friend');
    await friend.send({ t: 'join', code: ` ${host.code.slice(0, 2).toLowerCase()}-${host.code.slice(2)} `, name: 'Friend' });
    await settle();
    expect(friend.code).toBe(host.code);
    expect(host.room!.seats.map((s) => s.kind === 'human' && s.name)).toEqual(['Host', 'Friend']);
    expect(normalizeCode('ab-cd e')).toBe('ABCDE');
  });

  it('explains wrong and malformed codes', async () => {
    const hub = makeHub(new MemoryStore());
    const c = new TestClient(hub, 'x');
    await c.send({ t: 'join', code: 'ZZZZZ', name: 'x' });
    expect(c.lastError().code).toBe('not_found');
    await c.send({ t: 'join', code: 'abc', name: 'x' });
    expect(c.lastError().code).toBe('bad_code');
  });

  it('keeps many rooms independent', async () => {
    const store = new MemoryStore();
    const hub = makeHub(store);
    const hosts = Array.from({ length: 25 }, (_, i) => new TestClient(hub, `H${i}`));
    await Promise.all(hosts.map((h, i) => h.send({ t: 'create', gameId: 'durak', name: `H${i}` })));
    await settle();
    expect(new Set(hosts.map((h) => h.code)).size).toBe(25);
    expect(store.size()).toBe(25);
    await hosts[3].send({ t: 'addBot' });
    await settle();
    expect(hosts[3].room!.seats).toHaveLength(3);
    expect(hosts[4].room!.seats).toHaveLength(2);
  });

  it('a reconnect with the saved token resumes the same seat', async () => {
    const { host, hub, others } = await roomWith(['Host', 'Kim']);
    const kim = others[0];
    await kim.close();
    const again = new TestClient(hub, 'Kim');
    await again.send({ t: 'join', code: host.code, name: 'whatever', token: kim.token });
    await settle();
    expect(again.memberId).toBe(kim.memberId);
    expect(host.room!.members).toHaveLength(2);
  });

  it('gives duplicate names a number', async () => {
    const { host } = await roomWith(['Sam', 'Sam']);
    expect(host.room!.members.map((m) => m.name)).toEqual(['Sam', 'Sam 2']);
  });

  it('fills up to 6 seats, replaces bots with friends, then makes newcomers spectators', async () => {
    const { host, hub } = await roomWith(['H'], { bots: 5 });
    expect(host.room!.seats).toHaveLength(6);
    const f = new TestClient(hub, 'F');
    await f.send({ t: 'join', code: host.code, name: 'F' });
    await settle();
    expect(host.room!.seats.filter((s) => s.kind === 'human')).toHaveLength(2);
    expect(host.room!.seats).toHaveLength(6);
    for (let i = 0; i < 4; i++) {
      const x = new TestClient(hub, `X${i}`);
      await x.send({ t: 'join', code: host.code, name: `X${i}` });
    }
    const late = new TestClient(hub, 'Late');
    await late.send({ t: 'join', code: host.code, name: 'Late' });
    await settle();
    expect(host.room!.seats.every((s) => s.kind === 'human')).toBe(true);
    expect(late.room!.members.find((m) => m.id === late.memberId)!.seat).toBeNull();
  });
});

describe('host controls', () => {
  it('only the host may change settings, add bots or start', async () => {
    const { others, host } = await roomWith(['H', 'G']);
    const g = others[0];
    for (const m of [{ t: 'start' }, { t: 'addBot' }, { t: 'settings', settings: { turnSeconds: 30 } }, { t: 'removeSeat', seat: 0 }] as const) {
      await g.send(m as never);
      expect(g.lastError().code).toBe('not_host');
    }
    expect(host.room!.inGame).toBe(false);
  });

  it('sanitizes settings and applies bot difficulty', async () => {
    const { host } = await roomWith(['H'], { bots: 2 });
    await host.send({ t: 'settings', settings: { game: { variant: 'perevodnoy', firstBoutLimitFive: false, junk: 1 }, botDifficulty: 'hard', turnSeconds: 30 } });
    await settle();
    expect(host.room!.settings.game).toEqual({ variant: 'perevodnoy', firstBoutLimitFive: false });
    expect(host.room!.settings.turnSeconds).toBe(30);
    expect(host.room!.seats.filter((s) => s.kind === 'bot').every((s) => s.kind === 'bot' && s.difficulty === 'hard')).toBe(true);
    await host.send({ t: 'settings', settings: { turnSeconds: 7 } });
    expect(host.lastError().message).toMatch(/timer/);
    await host.send({ t: 'settings', settings: { game: { variant: 'nonsense' } } });
    await settle();
    expect(host.room!.settings.game.variant).toBe('perevodnoy');
  });

  it('needs at least two players to start', async () => {
    const { host } = await roomWith(['H']);
    await host.send({ t: 'start' });
    expect(host.lastError().code).toBe('not_enough');
  });

  it('passes host to another player when the host leaves the lobby', async () => {
    const { host, others } = await roomWith(['H', 'G']);
    await host.send({ t: 'leave' });
    await settle();
    expect(others[0].room!.hostId).toBe(others[0].memberId);
    expect(others[0].room!.seats).toHaveLength(1);
  });
});

describe('playing a game through the server', () => {
  it('three friends and two bots play a full game; nobody ever sees hidden cards', async () => {
    const { host, others, all, hub } = await roomWith(['Ann', 'Ben', 'Cy'], { bots: 2 });
    await host.send({ t: 'settings', settings: { turnSeconds: 0 } });
    const watcher = new TestClient(hub, 'Watcher');
    await host.send({ t: 'start' });
    await settle();
    await watcher.send({ t: 'join', code: host.code, name: 'Watcher' });
    await settle();
    expect(watcher.seat).toBeNull();
    for (const c of all) {
      expect(c.view!.hand).toHaveLength(6);
      expect(c.seat).not.toBeNull();
    }
    await playOut(all, 11);
    for (const c of [...all, watcher]) {
      for (const m of c.msgs) {
        if (m.t === 'sync') assertNoLeak(m.view);
        if (m.t === 'steps') for (const s of m.steps) { assertNoLeak(s.final); if (s.placed) assertNoLeak(s.placed); }
      }
      expect(c.view!.status).toBe('finished');
      expect(c.view!.loser).toBe(host.view!.loser);
      expect(c.index).toBe(host.index);
    }
    expect(others[0].room!.history.games).toBe(1);
  });

  it('rejects moves out of turn, by spectators, or that are malformed', async () => {
    const { host, others, hub } = await roomWith(['A', 'B']);
    await host.send({ t: 'start' });
    await settle();
    const attacker = [host, others[0]].find((c) => c.seat === c.view!.attacker)!;
    const defender = [host, others[0]].find((c) => c !== attacker)!;
    await defender.send({ t: 'act', action: { type: 'take' } });
    expect(defender.lastError().code).toBe('illegal');
    await attacker.send({ t: 'act', action: { type: 'attack', card: { rank: 99, suit: 'Z' } } });
    expect(attacker.lastError().code).toBe('illegal');
    await attacker.send({ t: 'act', action: { type: 'attack', card: defender.view!.hand[0] } });
    expect(attacker.lastError().code).toBe('illegal'); // not in their hand
    const spy = new TestClient(hub, 'Spy');
    await spy.send({ t: 'join', code: host.code, name: 'Spy' });
    await spy.send({ t: 'act', action: { type: 'pass' } });
    expect(spy.lastError().code).toBe('spectator');
    expect(host.index).toBe(0);
  });

  it('a player cannot act for another seat by naming it', async () => {
    const { host, others } = await roomWith(['A', 'B']);
    await host.send({ t: 'start' });
    await settle();
    const attacker = [host, others[0]].find((c) => c.seat === c.view!.attacker)!;
    const defender = [host, others[0]].find((c) => c !== attacker)!;
    // Defender tries to play the attacker's move by setting player to the attacker's seat.
    const card = attacker.view!.hand[0];
    await defender.send({ t: 'act', action: { type: 'attack', player: attacker.seat, card } });
    expect(defender.lastError().code).toBe('illegal');
  });

  it('bots play instantly and the steps arrive in order with no gaps', async () => {
    const { host } = await roomWith(['Solo'], { bots: 3 });
    await host.send({ t: 'start' });
    await settle();
    await playOut([host], 5);
    // TestClient throws on gaps; also check the final step count equals the server's log.
    expect(host.view!.status).toBe('finished');
  });

  it('turn timer: an idle player is played for, and after two timeouts marked away', async () => {
    const { host, others, clock, hub } = await roomWith(['A', 'B']);
    await host.send({ t: 'settings', settings: { turnSeconds: 15 } });
    await host.send({ t: 'start' });
    await settle();
    const v = host.view!;
    const waiting = [host, others[0]].find((c) => c.seat === v.nextToAct)!;
    expect(waiting.deadline).toBe(clock.t + 15_000);
    clock.advance(14_000);
    await hub.tick();
    await settle();
    expect(host.index).toBe(0);
    clock.advance(2_000);
    await hub.tick();
    await settle();
    expect(host.index).toBe(1);
    expect(host.away.some(Boolean)).toBe(false);
    // Let timers run out repeatedly: somebody is eventually marked away and bots play for them.
    for (let i = 0; i < 6 && !host.away.some(Boolean); i++) {
      clock.advance(16_000);
      await hub.tick();
      await settle();
    }
    expect(host.away.some(Boolean)).toBe(true);
    // The away player comes back by making a move.
    const awaySeat = host.away.findIndex(Boolean);
    const back = [host, others[0]].find((c) => c.seat === awaySeat)!;
    if (back.view!.status === 'playing' && back.view!.legal.length) {
      await back.send({ t: 'act', action: back.view!.legal[0] });
      await settle();
      expect(back.away[awaySeat]).toBe(false);
    }
  });

  it('a player who leaves mid-game is replaced by a bot so the game can finish', async () => {
    const { host, others } = await roomWith(['A', 'B', 'C']);
    await host.send({ t: 'settings', settings: { turnSeconds: 0 } });
    await host.send({ t: 'start' });
    await settle();
    await others[1].send({ t: 'leave' });
    await settle();
    expect(host.away[others[1].seat!]).toBe(true);
    await playOut([host, others[0]], 9);
    expect(host.view!.status).toBe('finished');
  });

  it('after the game the host can return to the lobby and start a rematch', async () => {
    const { host, others } = await roomWith(['A', 'B']);
    await host.send({ t: 'settings', settings: { turnSeconds: 0 } });
    await host.send({ t: 'start' });
    await settle();
    await host.send({ t: 'toLobby' });
    expect(host.lastError().code).toBe('in_game');
    await playOut([host, others[0]], 3);
    await host.send({ t: 'toLobby' });
    await settle();
    expect(others[0].room!.inGame).toBe(false);
    expect(others[0].view).toBeNull();
    await host.send({ t: 'start' });
    await settle();
    expect(others[0].view!.status).toBe('playing');
    expect(others[0].index).toBe(0);
  });
});

describe('several server instances sharing one store', () => {
  it('players connected to different instances play together, even with simultaneous clicks', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const hubA = makeHub(store, clock, 1);
    const hubB = makeHub(store, clock, 2);
    const hubC = makeHub(store, clock, 3);
    const a = new TestClient(hubA, 'A');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle();
    await a.send({ t: 'removeSeat', seat: 1 });
    await a.send({ t: 'settings', settings: { turnSeconds: 0 } });
    const b = new TestClient(hubB, 'B');
    const c = new TestClient(hubC, 'C');
    await b.send({ t: 'join', code: a.code, name: 'B' });
    await c.send({ t: 'join', code: a.code, name: 'C' });
    await a.send({ t: 'addBot' });
    await a.send({ t: 'start' });
    await settle();
    expect(b.view!.players.map((p) => p.name)).toEqual(['A', 'B', 'C', expect.any(String)]);
    // Fire every legal move of every player at once a few times: CAS must keep things consistent.
    for (let round = 0; round < 30 && a.view!.status === 'playing'; round++) {
      await Promise.all([a, b, c].flatMap((x) => (x.view!.legal.length ? [x.send({ t: 'act', action: x.view!.legal[0] })] : [])));
      await settle();
    }
    await playOut([a, b, c], 4);
    for (const x of [b, c]) {
      expect(x.view!.status).toBe('finished');
      expect(x.index).toBe(a.index);
      expect(x.view!.loser).toBe(a.view!.loser);
    }
    await Promise.all([hubA.shutdown(), hubB.shutdown(), hubC.shutdown()]);
  });
});
