import { createClient } from 'redis';
import type { Store } from '../platform/store.js';
import { ROOM_TTL_SECONDS } from '../platform/store.js';
import type { Room } from '../platform/types.js';

// Compare-and-set in one round trip: only write if the stored rev is what we read.
const CAS = `
local cur = redis.call('HGET', KEYS[1], 'rev')
if (cur == false and ARGV[1] == '') or cur == ARGV[1] then
  redis.call('HSET', KEYS[1], 'rev', ARGV[2], 'data', ARGV[3])
  redis.call('EXPIRE', KEYS[1], ARGV[4])
  return 1
end
return 0`;

const key = (code: string) => `durakhub:room:${code}`;
const channel = (code: string) => `durakhub:changed:${code}`;

/**
 * Redis-backed store. Works with any Redis reachable by URL, including the Redis integrations
 * in the Vercel Marketplace (they set REDIS_URL or KV_URL).
 */
export class RedisStore implements Store {
  private client;
  private sub;
  private ready: Promise<void>;
  private handlers = new Map<string, Set<() => void>>();

  constructor(url: string) {
    this.client = createClient({ url });
    this.sub = this.client.duplicate();
    this.client.on('error', (e) => console.error('redis', e.message));
    this.sub.on('error', (e) => console.error('redis sub', e.message));
    this.ready = Promise.all([this.client.connect(), this.sub.connect()]).then(() => undefined);
  }

  async load(code: string) {
    await this.ready;
    const raw = await this.client.hGet(key(code), 'data');
    return raw ? (JSON.parse(raw) as Room) : null;
  }

  async save(room: Room, prevRev: number | null) {
    await this.ready;
    const res = await this.client.eval(CAS, {
      keys: [key(room.code)],
      arguments: [prevRev === null ? '' : String(prevRev), String(room.rev), JSON.stringify(room), String(ROOM_TTL_SECONDS)],
    });
    return Number(res) === 1;
  }

  async publish(code: string) {
    await this.ready;
    await this.client.publish(channel(code), '1');
  }

  async subscribe(code: string, onChange: () => void) {
    await this.ready;
    let set = this.handlers.get(code);
    if (!set) {
      set = new Set();
      this.handlers.set(code, set);
      const s = set;
      await this.sub.subscribe(channel(code), () => s.forEach((h) => h()));
    }
    set.add(onChange);
    return async () => {
      set!.delete(onChange);
      if (set!.size === 0) {
        this.handlers.delete(code);
        await this.sub.unsubscribe(channel(code));
      }
    };
  }

  async close() {
    await this.ready.catch(() => undefined);
    await Promise.allSettled([this.client.quit(), this.sub.quit()]);
  }
}

export function storeUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.REDIS_URL || env.KV_URL || env.UPSTASH_REDIS_URL || undefined;
}
