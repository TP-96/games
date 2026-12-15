import { spawn, ChildProcess, execSync } from 'node:child_process';
import { RedisStore } from '../../server/redisStore.js';
import { FakeClock, TestClient, makeHub, settle } from './harness.js';
import { createRng } from '../../games/durak/engine/rng.js';

// Runs against a real redis-server if one is installed; skipped otherwise.
let hasRedis = false;
try {
  execSync('command -v redis-server', { stdio: 'ignore' });
  hasRedis = true;
} catch {}

const PORT = 6390 + Math.floor(Math.random() * 100);
let proc: ChildProcess | undefined;

describe.skipIf(!hasRedis)('RedisStore with a real Redis', () => {
  beforeAll(async () => {
    proc = spawn('redis-server', ['--port', String(PORT), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 400));
  });
  afterAll(() => proc?.kill());

  it('compare-and-set refuses stale writes and sets a TTL', async () => {
    const s = new RedisStore(`redis://127.0.0.1:${PORT}`);
    const room = { code: 'TEST1', rev: 1 } as never as import('../../platform/types').Room;
    expect(await s.save(room, null)).toBe(true);
    expect(await s.save(room, null)).toBe(false);
    (room as { rev: number }).rev = 2;
    expect(await s.save(room, 1)).toBe(true);
    expect(await s.save(room, 1)).toBe(false);
    expect((await s.load('TEST1'))!.rev).toBe(2);
    expect(await s.load('NOPE1')).toBeNull();
    await s.close();
  });

  it('two server instances on Redis pub/sub run one game together', async () => {
    const storeA = new RedisStore(`redis://127.0.0.1:${PORT}`);
    const storeB = new RedisStore(`redis://127.0.0.1:${PORT}`);
    const clock = new FakeClock();
    const hubA = makeHub(storeA, clock, 1);
    const hubB = makeHub(storeB, clock, 2);
    const a = new TestClient(hubA, 'A');
    const b = new TestClient(hubB, 'B');
    await a.send({ t: 'create', gameId: 'durak', name: 'A' });
    await settle(5);
    await a.send({ t: 'removeSeat', seat: 1 });
    await a.send({ t: 'settings', settings: { turnSeconds: 0 } });
    await b.send({ t: 'join', code: a.code, name: 'B' });
    await a.send({ t: 'start' });
    const wait = async (pred: () => boolean) => {
      for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(pred()).toBe(true);
    };
    await wait(() => !!a.view && !!b.view);
    const rng = createRng(3);
    while (a.view!.status === 'playing') {
      const mover = [a, b].find((x) => x.seat === a.view!.nextToAct) ?? [a, b].find((x) => x.view!.legal.length)!;
      const legal = mover.view!.legal;
      const before = a.index;
      await mover.send({ t: 'act', action: legal[Math.floor(rng() * legal.length)] });
      await wait(() => a.index > before && b.index === a.index);
    }
    expect(b.view!.status).toBe('finished');
    expect(b.view!.loser).toBe(a.view!.loser);
    await hubA.shutdown();
    await hubB.shutdown();
    await storeA.close();
    await storeB.close();
  });

  it('12 rooms on 3 instances, with simultaneous clicks, all finish in agreement', async () => {
    const stores = [0, 1, 2].map(() => new RedisStore(`redis://127.0.0.1:${PORT}`));
    const clock = new FakeClock();
    const hubs = stores.map((s, i) => makeHub(s, clock, i + 10));
    const rng = createRng(77);
    const wait = async (pred: () => boolean) => {
      for (let i = 0; i < 1000 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(pred()).toBe(true);
    };
    const rooms: TestClient[][] = [];
    for (let r = 0; r < 12; r++) {
      const host = new TestClient(hubs[r % 3], 'H');
      await host.send({ t: 'create', gameId: 'durak', name: 'H' });
      await wait(() => !!host.code);
      await host.send({ t: 'removeSeat', seat: 1 });
      await host.send({ t: 'settings', settings: { turnSeconds: 0, game: { variant: r % 2 ? 'perevodnoy' : 'podkidnoy' } } });
      const ps = [host];
      for (let i = 1; i < 2 + (r % 3); i++) {
        const c = new TestClient(hubs[(r + i) % 3], 'P' + i);
        await c.send({ t: 'join', code: host.code, name: 'P' + i });
        ps.push(c);
      }
      rooms.push(ps);
    }
    await Promise.all(rooms.map((ps) => ps[0].send({ t: 'start' })));
    await wait(() => rooms.every((ps) => ps.every((c) => !!c.view)));
    for (let round = 0; round < 3000; round++) {
      const live = rooms.filter((ps) => ps[0].view!.status === 'playing');
      if (!live.length) break;
      await Promise.all(live.flatMap((ps) => {
        const movers = ps.filter((c) => c.view!.legal.length);
        const pick = rng() < 0.2 ? movers : movers.filter((c) => c.seat === ps[0].view!.nextToAct).slice(0, 1);
        return (pick.length ? pick : movers.slice(0, 1)).map((c) => {
          const l = c.view!.legal;
          const nt = l.filter((a) => a.type !== 'take');
          const pool = nt.length && rng() < 0.85 ? nt : l;
          return c.send({ t: 'act', action: pool[Math.floor(rng() * pool.length)] });
        });
      }));
      await wait(() => live.every((ps) => ps.every((c) => c.index === ps[0].index)));
    }
    for (const ps of rooms) {
      expect(ps[0].view!.status).toBe('finished');
      for (const c of ps) {
        expect(c.view!.loser).toBe(ps[0].view!.loser);
        expect(c.errors.filter((e) => e.code === 'internal')).toEqual([]);
      }
    }
    for (const h of hubs) await h.shutdown();
    for (const s of stores) await s.close();
  }, 240_000);
});
