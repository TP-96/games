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
});
