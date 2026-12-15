import { createServer, IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { Hub } from '../platform/hub.js';
import { MemoryStore, Store } from '../platform/store.js';
import { RedisStore, storeUrlFromEnv } from './redisStore.js';

export function storeFromEnv(): Store {
  const url = storeUrlFromEnv();
  if (url) return new RedisStore(url);
  if (process.env.VERCEL) {
    console.warn('No REDIS_URL set: rooms are kept in memory and only work while players share one server instance.');
  }
  return new MemoryStore();
}

/** HTTP server that upgrades every request to a game WebSocket. */
export function createGameServer(store: Store = storeFromEnv()): { server: Server; hub: Hub } {
  const hub = new Hub(store);
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, service: 'games-hub', store: store instanceof MemoryStore ? 'memory' : 'redis' }));
  });
  const wss = new WebSocketServer({ server, maxPayload: 8 * 1024 });
  wss.on('connection', (ws: WebSocket, _req: IncomingMessage) => {
    const conn = hub.connect((msg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    });
    let alive = true;
    ws.on('pong', () => (alive = true));
    const beat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 25_000);
    ws.on('message', (data) => void conn.receive(String(data)));
    ws.on('close', () => {
      clearInterval(beat);
      void conn.close();
    });
    ws.on('error', () => ws.close());
  });
  server.on('close', () => {
    void hub.shutdown();
    void store.close?.();
  });
  return { server, hub };
}
