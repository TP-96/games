import type { Room } from './types.js';

/**
 * Where rooms live. Rooms are saved with compare-and-set on `rev` so that two server instances
 * (or two players clicking at once) can never overwrite each other. `publish` tells every server
 * instance that a room changed so it can push updates to its own sockets.
 */
export interface Store {
  load(code: string): Promise<Room | null>;
  /** Save if the stored rev still equals `prevRev` (null = room must not exist yet). */
  save(room: Room, prevRev: number | null): Promise<boolean>;
  publish(code: string): Promise<void>;
  subscribe(code: string, onChange: () => void): Promise<() => Promise<void> | void>;
  close?(): Promise<void>;
}

export const ROOM_TTL_SECONDS = 60 * 60 * 12;

/** In-process store: used for solo play in the browser, local development and tests. */
export class MemoryStore implements Store {
  private data = new Map<string, string>();
  private listeners = new Map<string, Set<() => void>>();

  async load(code: string) {
    const raw = this.data.get(code);
    return raw ? (JSON.parse(raw) as Room) : null;
  }
  async save(room: Room, prevRev: number | null) {
    const raw = this.data.get(room.code);
    const cur = raw ? (JSON.parse(raw) as Room).rev : null;
    if (cur !== prevRev) return false;
    this.data.set(room.code, JSON.stringify(room));
    return true;
  }
  async publish(code: string) {
    // Deliver asynchronously, like a real pub/sub would.
    const ls = [...(this.listeners.get(code) ?? [])];
    queueMicrotask(() => ls.forEach((l) => l()));
  }
  async subscribe(code: string, onChange: () => void) {
    if (!this.listeners.has(code)) this.listeners.set(code, new Set());
    this.listeners.get(code)!.add(onChange);
    return () => {
      this.listeners.get(code)?.delete(onChange);
    };
  }
  /** Test helper. */
  size() {
    return this.data.size;
  }
}
