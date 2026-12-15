import { Hub } from '../platform/hub.js';
import { MemoryStore } from '../platform/store.js';
import type { ClientMsg, ServerMsg } from '../platform/types.js';

export type ConnStatus = 'connecting' | 'open' | 'reconnecting' | 'offline';

export interface Transport {
  send(msg: ClientMsg): void;
  onMessage(fn: (m: ServerMsg) => void): void;
  onStatus(fn: (s: ConnStatus) => void): void;
  /** Called after an automatic reconnect so the session can re-join its room. */
  onReconnect(fn: () => void): void;
  close(): void;
  readonly local: boolean;
}

/** Talks to the game server over a WebSocket, reconnecting with backoff when the link drops. */
export class RemoteTransport implements Transport {
  readonly local = false;
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private msgFns: ((m: ServerMsg) => void)[] = [];
  private statusFns: ((s: ConnStatus) => void)[] = [];
  private reconnectFns: (() => void)[] = [];
  private delay = 500;
  private closed = false;
  private everOpened = false;
  private pingTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private url: string) {
    this.open();
    window.addEventListener('online', () => this.ws?.readyState !== WebSocket.OPEN && this.open());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.ws?.readyState !== WebSocket.OPEN && !this.closed) this.open();
    });
  }

  private status(s: ConnStatus) {
    this.statusFns.forEach((f) => f(s));
  }

  private open() {
    if (this.closed) return;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.status(this.everOpened ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      const again = this.everOpened;
      this.everOpened = true;
      this.delay = 500;
      this.status('open');
      if (again) this.reconnectFns.forEach((f) => f());
      for (const m of this.queue.splice(0)) ws.send(m);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.send({ t: 'ping' }), 20_000);
    };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data)) as ServerMsg;
        this.msgFns.forEach((f) => f(m));
      } catch { /* ignore junk */ }
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws || this.closed) return;
      this.status(navigator.onLine === false ? 'offline' : 'reconnecting');
      setTimeout(() => this.ws === ws && this.open(), this.delay);
      this.delay = Math.min(this.delay * 2, 8000);
    };
  }

  send(msg: ClientMsg) {
    const s = JSON.stringify(msg);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(s);
    else if (msg.t !== 'ping') this.queue.push(s);
  }
  onMessage(fn: (m: ServerMsg) => void) { this.msgFns.push(fn); }
  onStatus(fn: (s: ConnStatus) => void) { this.statusFns.push(fn); }
  onReconnect(fn: () => void) { this.reconnectFns.push(fn); }
  close() {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }
}

/** Solo play: the same room server, running inside the page. No network needed. */
export class LocalTransport implements Transport {
  readonly local = true;
  private hub = new Hub(new MemoryStore(), { tickMs: 1000 });
  private msgFns: ((m: ServerMsg) => void)[] = [];
  private conn = this.hub.connect((m) => queueMicrotask(() => this.msgFns.forEach((f) => f(m))));
  send(msg: ClientMsg) { void this.conn.receive(msg); }
  onMessage(fn: (m: ServerMsg) => void) { this.msgFns.push(fn); }
  onStatus(fn: (s: ConnStatus) => void) { fn('open'); }
  onReconnect() {}
  close() { void this.conn.close(); void this.hub.shutdown(); }
}

export function serverUrl(): string {
  const override = new URLSearchParams(location.search).get('server');
  if (override) return override;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/server`;
}
